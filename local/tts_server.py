"""Local text-to-speech service for voice calls. See README.md for the contract."""

import argparse
import gc
import hashlib
import hmac
import json
import math
import os
import queue
import re
import select
import signal
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

SAMPLE_RATE = 24000
LANGUAGES = {"zh": "chinese", "en": "english", "auto": "auto"}
MAX_BODY = 64 * 1024
# Texts that may wait behind the one being spoken. More are refused, so that no one piles them up.
WAITING = 4
# Seconds of audio decoded per streamed chunk inside a sentence.
STREAM_INTERVAL = 0.5
# Audio the client must still have queued before a later piece is held back for a possible retry.
RUNWAY = 2.0
# 20 ms frames; quieter than this RMS (-50 dBFS) is silence.
FRAME, QUIET = 480, 0.0032
# Seconds of quiet kept after the last sound of a piece.
TAIL = 0.25


def log(message):
    print(f"tts: {message}", file=sys.stderr, flush=True)


def cached_by_sound(extract):
    """One embedding per reference, known by what is in it: several voices share one model."""
    cache = {}

    def cached(audio, sr=SAMPLE_RATE):
        key = (hashlib.sha256(np.array(audio).tobytes()).digest(), sr)
        if key not in cache:
            cache[key] = extract(audio, sr)
        return cache[key]

    return cached


class Tail:
    """Holds back the quiet at the end of a stream; what is still held when it ends is dropped."""

    def __init__(self):
        self.held = np.zeros(0, dtype=np.float32)
        self.allowed = None  # quiet samples that may still pass; None until the first sound

    def push(self, chunk):
        audio = np.concatenate([self.held, chunk])
        frames = np.pad(audio, (0, -len(audio) % FRAME)).reshape(-1, FRAME)
        # The last frame may be a part of one: its loudness is that of what is in it.
        sizes = np.minimum(len(audio) - FRAME * np.arange(len(frames)), FRAME)
        loud = np.flatnonzero(np.sqrt(np.sum(frames**2, axis=1) / sizes) > QUIET)
        if loud.size:
            sound, self.allowed = min(len(audio), (int(loud[-1]) + 1) * FRAME), int(TAIL * SAMPLE_RATE)
        elif self.allowed is None:
            return audio
        else:
            sound = 0
        cut = min(len(audio), sound + self.allowed)
        self.allowed -= cut - sound
        self.held = audio[cut:]
        return audio[:cut]


class VoiceError(Exception):
    """One voice's reference cannot be used; the others are not touched."""


class Resampler:
    """Another rate made into SAMPLE_RATE piece by piece, by a windowed sinc that keeps its place."""

    def __init__(self, rate):
        common = math.gcd(rate, SAMPLE_RATE)
        self.up, self.down = SAMPLE_RATE // common, rate // common
        cutoff = 0.95 * min(1.0, SAMPLE_RATE / rate)
        self.half = math.ceil(16 / cutoff)
        offsets = np.arange(1 - self.half, self.half + 1) - np.arange(self.up)[:, None] / self.up
        taps = np.sinc(cutoff * offsets) * (0.5 + 0.5 * np.cos(np.pi * offsets / self.half))
        self.taps = (taps / taps.sum(axis=1, keepdims=True)).astype(np.float32)
        # Silence before the first sample, and where the next one out is, in 1/up of a sample in.
        self.held = np.zeros(self.half - 1, dtype=np.float32)
        self.at = 0

    def push(self, chunk):
        audio = np.concatenate([self.held, chunk])
        count = max(0, -(-((len(audio) - 2 * self.half + 1) * self.up - self.at) // self.down))
        positions = self.at + self.down * np.arange(count)
        windows = audio[(positions // self.up)[:, None] + np.arange(2 * self.half)]
        out = np.einsum("ij,ij->i", windows, self.taps[positions % self.up])
        self.at += self.down * count
        used = self.at // self.up
        self.held, self.at = audio[used:], self.at - used * self.up
        return out

    def end(self):
        return self.push(np.zeros(self.half, dtype=np.float32))


# What is particular to a family of models: how a voice is made ready, how it is asked for, and
# how many tokens a second of its sound takes. What it yields is at SAMPLE_RATE.


class Qwen:
    """Qwen3-TTS: cloning from a recording, or a trained speaker."""

    frames_per_second = 12.5

    def __init__(self, model):
        if model.sample_rate != SAMPLE_RATE:
            raise ValueError(f"model sample rate is {model.sample_rate}")
        self.model = model
        # mlx-audio caches the reference codes but recomputes the speaker embedding each time.
        model.extract_speaker_embedding = cached_by_sound(model.extract_speaker_embedding)

    def speakers(self, names):
        """What each trained speaker is asked of the model with."""
        if names and not {n.lower() for n in names} <= {s.lower() for s in self.model.get_supported_speakers()}:
            raise ValueError("the model has no speaker of that name")
        return [{"voice": name} for name in names]

    def reference(self, load_audio, recording, said):
        return {"ref_audio": load_audio(recording, sample_rate=SAMPLE_RATE), "ref_text": said}

    def generate(self, text, language, max_tokens, voice):
        for result in self.model.generate(
            text=text,
            **voice,
            lang_code=language,
            max_tokens=max_tokens,
            stream=True,
            streaming_interval=STREAM_INTERVAL,
        ):
            yield np.array(result.audio, dtype=np.float32)


class Drama:
    """Fish Audio Drama 3: cloning from a recording only. It tells the language from the text."""

    def __init__(self, model):
        self.model = model
        self.frames_per_second = model.sample_rate / model.codec.frame_length

    def speakers(self, names):
        if names:
            raise ValueError("Drama 3 has no trained speakers")
        return []

    def reference(self, load_audio, recording, said):
        audio = load_audio(
            recording, sample_rate=self.model.sample_rate, resampling_method=self.model.ref_audio_resampling_method
        )
        return {"ref_audio": audio, "ref_text": said}

    def generate(self, text, language, max_tokens, voice):
        resampler = Resampler(self.model.sample_rate)
        results = self.model.generate(
            text=text, **voice, max_tokens=max_tokens, stream=True, streaming_interval=STREAM_INTERVAL
        )
        try:
            for result in results:
                yield resampler.push(np.array(result.audio, dtype=np.float32))
            yield resampler.end()
        finally:
            results.close()


class Engine:
    """The model and its voices. Every method runs on the model thread."""

    def __init__(self, model_dir, voices):
        import mlx.core as mx
        from mlx_audio.tts.utils import load_model
        from mlx_audio.utils import load_audio

        self.mx = mx
        self.model = load_model(Path(model_dir))
        self.family = (Drama if getattr(self.model, "model_type", None) == "fish_drama3" else Qwen)(self.model)
        self.frames_per_second = self.family.frames_per_second
        self.load_audio = load_audio
        # A recording and its words, or a speaker the model has.
        self.files = {name: source for name, *source in voices}
        trained = {name: source[0] for name, source in self.files.items() if len(source) == 1}
        # What each voice is asked of the model with.
        self.voices = dict(zip(trained, self.family.speakers(list(trained.values()))))

    def prepare(self, voice):
        """Read the reference of a voice, when it is first needed."""
        if voice not in self.voices:
            audio, said = self.files[voice]
            self.voices[voice] = self.family.reference(
                self.load_audio, str(audio), Path(said).read_text(encoding="utf-8").strip()
            )

    def generate(self, text, language, max_tokens, seed, voice):
        self.mx.random.seed(seed)
        yield from self.family.generate(text, language, max_tokens, self.voices[voice])

    def interlude(self, run):
        """Run something else in the middle of a generation, and leave its random draws as they were."""
        # MLX lets the key be read but not put back; seeding with its two words gives the same key.
        high, low = self.mx.random.state[0].tolist()
        try:
            run()
        finally:
            self.mx.random.seed(high << 32 | low)

    def release(self):
        # Buffers of work still finishing are only free after this, and only then can they be given back.
        gc.collect()
        self.mx.synchronize()
        self.mx.clear_cache()


SENTENCE = re.compile(r".+?(?:[。！？!?；;…\n]+[”’\"')）」』]*|\.+[\"')]*(?=\s|$)|$)", re.S)
CLAUSE = re.compile(r".+?(?:[，、：:,]+(?!\d)|$)", re.S)
CJK = re.compile(r"[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff]")


def speech_seconds(text):
    """Rough spoken duration, used to bound generation."""
    seconds = 0.27 * len(CJK.findall(text))
    for word in re.findall(r"[A-Za-z]+", text):
        seconds += 0.3 * len(word) if word.isupper() else max(0.3, 0.08 * len(word))
    seconds += 0.35 * len(re.findall(r"\d", text))
    seconds += 0.3 * len(re.findall(r"[，。！？；、,.!?;:：%]", text))
    return seconds


def split_text(text, limit=15.0):
    """Sentences, with over-long ones cut at clause marks and tiny ones joined to a neighbour."""
    parts = []
    for sentence in SENTENCE.findall(text):
        if speech_seconds(sentence) <= limit:
            parts.append(sentence)
            continue
        current = ""
        for clause in CLAUSE.findall(sentence):
            if current and speech_seconds(current + clause) > limit:
                parts.append(current)
                current = ""
            current += clause
        parts.append(current)

    pieces, pending = [], ""
    for part in parts:
        pending += part
        if speech_seconds(pending) >= 1.2:
            pieces.append(pending.strip())
            pending = ""
    if pending.strip():
        if pieces:
            pieces[-1] = f"{pieces[-1]}{pending}".strip()
        else:
            pieces.append(pending.strip())
    return [p for p in pieces if any(c.isalnum() for c in p)]


def token_limit(text, frames_per_second):
    return int((speech_seconds(text) * 2 + 3) * frames_per_second)


class PieceError(Exception):
    pass


class Call:
    """Something else that needs the model. It waits for the texts, which someone is listening for."""

    def __init__(self, run):
        self.run = run
        self.done = threading.Event()
        self.result = self.error = None


class Job:
    def __init__(self, text, language, voice):
        self.text = text
        self.language = language
        self.voice = voice
        self.output = queue.Queue(maxsize=256)
        self.cancelled = threading.Event()
        self.sent = 0
        self.started = None

    def put(self, item):
        while not self.cancelled.is_set():
            try:
                return self.output.put(item, timeout=0.1)
            except queue.Full:
                pass

    def emit(self, chunks):
        for chunk in chunks:
            if self.started is None:
                self.started = time.monotonic()
            self.sent += len(chunk)
            self.put(("audio", (np.clip(chunk, -1.0, 1.0) * 32767).astype("<i2").tobytes()))

    def runway(self):
        if self.started is None:
            return 0.0
        return self.sent / SAMPLE_RATE - (time.monotonic() - self.started)


class Worker(threading.Thread):
    """Owns the model: MLX streams are per thread, and jobs run one at a time."""

    def __init__(self, load, voices, piece_timeout=None):
        super().__init__(daemon=True)
        self.load = load
        self.voices = voices
        # Why each voice that cannot be used cannot.
        self.broken = {}
        self.piece_timeout = piece_timeout
        self.jobs = queue.Queue(maxsize=WAITING)
        self.calls = queue.Queue()
        # One for each text or call put in a queue.
        self.waiting = threading.Semaphore(0)
        self.calling = False
        self.ready = False
        self.error = None
        self.engine = None

    def run(self):
        try:
            start = time.monotonic()
            self.engine = self.load()
            log(f"model loaded in {time.monotonic() - start:.1f}s")
            start = time.monotonic()
            self.warm_first()
            log(f"warmed in {time.monotonic() - start:.1f}s")
            self.ready = True
        except Exception as error:
            self.error = f"{type(error).__name__}: {error}"
            log(f"load failed: {self.error}")
            return
        while True:
            self.waiting.acquire()
            self.speak_waiting()
            if not self.calls.empty():
                self.run_call(self.calls.get())

    def warm_first(self):
        """Say something in the first voice that gives sound. The others are read when first asked for:
        preparing a reference cannot be interrupted, so it would hold up whatever is to be said."""
        for voice in self.voices:
            try:
                return self.warm(voice)
            except Exception as error:
                unusable = error
                if voice not in self.broken:
                    self.broken[voice] = f"{type(error).__name__}: {error}"
                    log(f"a voice cannot be used: {self.broken[voice]}")
        raise unusable

    def prepare(self, voice):
        """Raises VoiceError, and goes on raising it for a voice that has failed once."""
        if voice not in self.broken:
            try:
                return self.engine.prepare(voice)
            except Exception as error:
                self.broken[voice] = f"{type(error).__name__}: {error}"
                log(f"a voice cannot be used: {self.broken[voice]}")
        raise VoiceError(f"this voice cannot be used: {self.broken[voice]}")

    def warm(self, voice):
        """Say something in a voice, which prepares its reference."""
        try:
            self.prepare(voice)
            if not sum(len(c) for c in self.engine.generate("你好。", "chinese", 60, 0, voice)):
                raise RuntimeError("warm-up produced no audio")
        finally:
            self.engine.release()

    def submit(self, job):
        """Raises queue.Full."""
        self.jobs.put_nowait(job)
        self.waiting.release()

    def speak_waiting(self):
        while not self.jobs.empty():
            job = self.jobs.get()
            if not job.cancelled.is_set():
                self.speak(job)

    def interlude(self):
        """For a call to make wherever it can pause, on this thread: the texts that wait are spoken now."""
        if self.calling and not self.jobs.empty():
            self.calling = False
            try:
                self.engine.interlude(self.speak_waiting)
            finally:
                self.calling = True

    def call(self, run):
        """Run `run` on the model thread when no text waits, and return what it returns."""
        call = Call(run)
        self.calls.put(call)
        self.waiting.release()
        call.done.wait()
        if call.error:
            raise call.error
        return call.result

    def run_call(self, call):
        self.calling = True
        try:
            call.result = call.run()
        except Exception as error:
            call.error = error
        finally:
            self.calling = False
            self.engine.release()
            call.done.set()

    def speak(self, job):
        start = time.monotonic()
        try:
            self.prepare(job.voice)
            pieces = split_text(job.text)
            for index, piece in enumerate(pieces):
                self.piece(job, index, piece)
                if job.cancelled.is_set():
                    break
            job.put(("end", None))
            outcome = "cancelled" if job.cancelled.is_set() else "done"
        except Exception as error:
            # Only the type: library messages may quote the text.
            reason = str(error) if isinstance(error, (PieceError, VoiceError)) else type(error).__name__
            job.put(("error", f"generation failed: {reason}"))
            outcome = f"failed ({reason})"
        finally:
            self.engine.release()
        log(f"speak {outcome}: {job.sent / SAMPLE_RATE:.1f}s audio in {time.monotonic() - start:.1f}s")

    def piece(self, job, index, text):
        rate = self.engine.frames_per_second
        limit = token_limit(text, rate)
        timeout = self.piece_timeout or 10 + 2 * limit / rate
        for attempt in range(2):
            held, live, samples, tail = [], False, 0, Tail()
            deadline = time.monotonic() + timeout
            seed = int.from_bytes(os.urandom(4), "little")
            chunks = self.engine.generate(text, LANGUAGES[job.language], limit, seed, job.voice)
            try:
                for chunk in chunks:
                    if job.cancelled.is_set():
                        return
                    samples += len(chunk)
                    if time.monotonic() > deadline:
                        raise PieceError("timeout")
                    if samples >= (limit - 1) * SAMPLE_RATE / rate:
                        raise PieceError("runaway")
                    chunk = tail.push(chunk)
                    if len(chunk):
                        held.append(chunk)
                    # Also when all of a chunk was quiet and held back: what waits is still due.
                    live = live or bool(held) and job.runway() < RUNWAY
                    if live:
                        job.emit(held)
                        held = []
                if not samples:
                    raise PieceError("no audio")
                job.emit(held)
                return
            except Exception as error:
                reason = str(error) if isinstance(error, PieceError) else type(error).__name__
                log(f"piece {index} attempt {attempt + 1}: {reason}")
                if live:
                    # Part of the piece is already playing; a retry would repeat words.
                    if reason == "runaway":
                        return
                    raise
                if attempt:
                    raise
            finally:
                chunks.close()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30

    def log_message(self, *args):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/health":
            return self.reply(404, {"error": "not found"})
        worker = self.server.worker
        body = {"ready": worker.ready, "sample_rate": SAMPLE_RATE, "voices": worker.voices}
        if worker.broken:
            body["unusable"] = dict(worker.broken)
        if worker.error:
            body["error"] = worker.error
        self.reply(200, body)

    def do_POST(self):
        self.close_connection = True
        if self.path not in ("/speak", "/prepare"):
            return self.reply(404, {"error": "not found"})
        token = self.server.token
        given = self.headers.get("Authorization", "").encode("utf-8", "replace")
        if token and not hmac.compare_digest(given, f"Bearer {token}".encode()):
            return self.reply(401, {"error": "a token is required"})
        try:
            length = int(self.headers.get("Content-Length", ""))
            if not 0 < length <= MAX_BODY:
                return self.reply(413 if length > MAX_BODY else 400, {"error": "bad body length"})
            body = json.loads(self.rfile.read(length))
            if self.path == "/prepare":
                return self.prepare(body["voice"])
            text, language = body["text"], body.get("language", "auto")
            voice = body.get("voice")
            if not isinstance(text, str) or language not in LANGUAGES or not split_text(text):
                raise ValueError
        except (ValueError, KeyError, TypeError, AttributeError):
            return self.reply(400, {"error": 'expected {"text": non-empty string, "language": "zh"|"en"|"auto"}'})
        worker = self.server.worker
        if voice is None:
            voice = worker.voices[0]
        if voice not in worker.voices:
            return self.reply(400, {"error": "unknown voice"})
        if not worker.ready:
            return self.reply(503, {"error": worker.error or "model is not ready"})
        job = Job(text, language, voice)
        try:
            worker.submit(job)
        except queue.Full:
            return self.reply(503, {"error": "busy: too many texts are waiting"})
        try:
            self.stream(job)
        except OSError:
            pass
        finally:
            job.cancelled.set()

    def prepare(self, voice):
        """Read a voice's reference ahead, once no text waits, so that its first text does not."""
        worker = self.server.worker
        if voice not in worker.voices:
            return self.reply(400, {"error": "unknown voice"})
        if not worker.ready:
            return self.reply(503, {"error": worker.error or "model is not ready"})
        try:
            worker.call(lambda: worker.prepare(voice))
        except Exception as error:
            reason = str(error) if isinstance(error, VoiceError) else type(error).__name__
            return self.reply(500, {"error": reason})
        self.reply(200, {"prepared": voice})

    def client_gone(self):
        if not select.select([self.connection], [], [], 0)[0]:
            return False
        return not self.connection.recv(1, socket.MSG_PEEK)

    def stream(self, job):
        started = False
        while not self.client_gone():
            try:
                kind, value = job.output.get(timeout=0.05)
            except queue.Empty:
                continue
            if kind == "error" and not started:
                return self.reply(500, {"error": value})
            if kind == "error":
                # No terminating chunk: the client sees a truncated response.
                return
            if not started:
                self.send_response(200)
                self.send_header("Content-Type", f"audio/L16;rate={SAMPLE_RATE};channels=1")
                self.send_header("Transfer-Encoding", "chunked")
                self.send_header("Connection", "close")
                self.end_headers()
                started = True
            if kind == "end":
                self.wfile.write(b"0\r\n\r\n")
                return
            self.wfile.write(b"%x\r\n%s\r\n" % (len(value), value))


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True)
    parser.add_argument("--ref-audio", help='with --ref-text-file, a voice named "default"')
    parser.add_argument("--ref-text-file")
    parser.add_argument(
        "--voice", nargs=3, action="append", default=[], metavar=("NAME", "REF_AUDIO", "REF_TEXT_FILE"),
        help="another voice on the same model; the first one given speaks when none is asked for",
    )
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--host", default="127.0.0.1", help="address to listen on; see OPENCODE_SAYSO_TTS_TOKEN")
    parser.add_argument("--standalone", action="store_true", help="go on when stdin ends, for a service run by itself")
    parser.add_argument(
        "--speaker", nargs=2, action="append", default=[], metavar=("NAME", "SPEAKER"),
        help="a voice that is a speaker of a trained (CustomVoice) model, which needs no recording",
    )
    args = parser.parse_args(argv)
    if bool(args.ref_audio) != bool(args.ref_text_file):
        parser.error("--ref-audio and --ref-text-file go together")
    if args.ref_audio:
        args.voice.insert(0, ["default", args.ref_audio, args.ref_text_file])
    # "default" speaks when none is asked for, whichever of the two it is.
    args.voice = sorted(args.voice + args.speaker, key=lambda voice: voice[0] != "default")
    names = [voice[0] for voice in args.voice]
    if not names or len(set(names)) != len(names):
        parser.error("give at least one voice, and no name twice")
    return args


def start(argv=None, load=None, piece_timeout=None):
    """Listen, and load the model on its own thread."""
    args = parse_args(argv)
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    os.environ["HF_HUB_OFFLINE"] = "1"
    # stdout carries the port line only; libraries that print go to stderr.
    stdout, sys.stdout = sys.stdout, sys.stderr

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    server.token = os.environ.get("OPENCODE_SAYSO_TTS_TOKEN") or None
    if not server.token and args.host not in ("127.0.0.1", "localhost", "::1"):
        log(f"warning: anyone who can reach {args.host} can use this service; set OPENCODE_SAYSO_TTS_TOKEN")
    names = [voice[0] for voice in args.voice]
    server.worker = Worker(load or (lambda: Engine(args.model, args.voice)), names, piece_timeout)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(json.dumps({"port": server.server_address[1]}), file=stdout, flush=True)
    server.worker.start()
    return server, args


def main(argv=None, load=None, piece_timeout=None):
    _, args = start(argv, load, piece_timeout)
    if args.standalone:
        threading.Event().wait()
    # The parent holds our stdin pipe: EOF means it is gone.
    while os.read(0, 4096):
        pass
    log("stdin closed, exiting")
    os._exit(0)


if __name__ == "__main__":
    main()

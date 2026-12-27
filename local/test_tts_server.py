"""Contract tests against a fake model: python -m unittest discover -s local"""

import http.client
import json
import os
import signal
import subprocess
import sys
import textwrap
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).parent

# Behaviour is chosen by a marker in the text; "Warm" up text has none.
FAKE = textwrap.dedent(
    """
    import sys, time
    sys.path.insert(0, sys.argv.pop(1))
    import numpy as np
    import tts_server

    class Fake:
        calls = 0
        frames_per_second = 12.5

        def generate(self, text, language, max_tokens, seed, voice):
            Fake.calls += 1
            chunk = np.full(2400, 0.25 if voice == "other" else 0.5, dtype=np.float32)
            if "early" in text:
                raise RuntimeError("secret " + text)
            if "flaky" in text:
                Fake.flaky = getattr(Fake, "flaky", 0) + 1
                if Fake.flaky == 1:
                    raise RuntimeError("once")
            if "late" in text:
                yield chunk
                raise RuntimeError("secret " + text)
            if "forever" in text:
                while True:
                    time.sleep(0.05)
                    yield np.zeros(10, dtype=np.float32)
            for _ in range(3):
                yield chunk
                time.sleep(0.05)

        def prepare(self, voice):
            pass

        def release(self):
            pass

    def load():
        time.sleep(0.3)
        return Fake()

    tts_server.main(load=load, piece_timeout=float(sys.argv.pop(1)))
    """
)


class Server:
    def __init__(self, piece_timeout=30, env=None, host=None, more=()):
        self.process = subprocess.Popen(
            [sys.executable, "-c", FAKE, str(HERE), str(piece_timeout),
             "--model", "x", "--ref-audio", "x", "--ref-text-file", "x", "--port", "0",
             *(["--host", host] if host else []), *more],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env={**os.environ, **(env or {})},
        )
        self.port = json.loads(self.process.stdout.readline())["port"]

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        data = body if body is None or isinstance(body, bytes) else json.dumps(body)
        connection.request(method, path, data, headers or {})
        return connection, connection.getresponse()

    def health(self):
        return json.loads(self.request("GET", "/health")[1].read())

    def wait_ready(self):
        end = time.time() + 10
        while not self.health()["ready"]:
            if time.time() > end:
                raise TimeoutError
            time.sleep(0.05)

    def speak(self, text, language="en"):
        return self.request("POST", "/speak", {"text": text, "language": language})

    def stop(self):
        self.process.stdin.close()
        self.process.wait(5)
        out, err = self.process.stdout.read(), self.process.stderr.read()
        self.process.stdout.close()
        self.process.stderr.close()
        return out, err.decode()


class Contract(unittest.TestCase):
    def setUp(self):
        self.server = Server()
        self.addCleanup(lambda: self.server.process.poll() is None and self.server.stop())

    def test_health_and_not_ready(self):
        self.assertEqual(self.server.health(), {"ready": False, "sample_rate": 24000, "voices": ["default"]})
        response = self.server.speak("hello there my friend")[1]
        self.assertEqual(response.status, 503)
        self.assertIn("error", json.loads(response.read()))
        self.server.wait_ready()

    def test_streams_pcm(self):
        self.server.wait_ready()
        response = self.server.speak("The first sentence is here. And the second one follows.")[1]
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers["Transfer-Encoding"], "chunked")
        data = response.read()
        self.assertEqual(len(data), 2 * 3 * 2400 * 2)
        self.assertEqual(data[:2], (16383).to_bytes(2, "little"))

    def test_bad_requests(self):
        self.server.wait_ready()
        for body in (b"nonsense", [1], {}, {"text": "  "}, {"text": "hi", "language": "fr"}):
            response = self.server.request("POST", "/speak", body)[1]
            self.assertEqual(response.status, 400, body)
            self.assertIn("error", json.loads(response.read()))

    def test_error_before_first_byte(self):
        self.server.wait_ready()
        response = self.server.speak("please fail early now")[1]
        self.assertEqual(response.status, 500)
        self.assertNotIn("secret", response.read().decode())
        _, log = self.server.stop()
        self.assertNotIn("fail early", log)

    def test_retry_once(self):
        self.server.wait_ready()
        response = self.server.speak("a flaky piece of text")[1]
        self.assertEqual(response.status, 200)
        self.assertEqual(len(response.read()), 3 * 2400 * 2)

    def test_error_after_first_byte_truncates(self):
        self.server.wait_ready()
        response = self.server.speak("please fail late now")[1]
        self.assertEqual(response.status, 200)
        with self.assertRaises(http.client.IncompleteRead):
            response.read()

    def test_disconnect_cancels(self):
        self.server.wait_ready()
        connection, response = self.server.speak("run forever and ever")
        self.assertTrue(response.read1(10))
        start = time.time()
        response.close()
        connection.close()
        self.assertEqual(len(self.server.speak("a normal piece of text")[1].read()), 3 * 2400 * 2)
        self.assertLess(time.time() - start, 2)

    def test_disconnect_while_queued(self):
        self.server.wait_ready()
        first, response = self.server.speak("run forever and ever")
        response.read1(10)
        queued = http.client.HTTPConnection("127.0.0.1", self.server.port)
        queued.request("POST", "/speak", json.dumps({"text": "run forever and ever"}))
        queued.close()
        response.close()
        first.close()
        self.assertEqual(len(self.server.speak("a normal piece of text")[1].read()), 3 * 2400 * 2)

    def test_stdin_eof_exits_during_generation(self):
        self.server.wait_ready()
        _, response = self.server.speak("run forever and ever")
        response.read1(10)
        out, _ = self.server.stop()
        self.assertEqual(self.server.process.returncode, 0)
        self.assertEqual(out, b"")

    def test_sigterm_exits(self):
        self.server.process.send_signal(signal.SIGTERM)
        self.assertEqual(self.server.process.wait(5), -signal.SIGTERM)
        self.server.stop()


class Timeout(unittest.TestCase):
    def test_piece_timeout(self):
        server = Server(piece_timeout=0.5)
        self.addCleanup(server.stop)
        server.wait_ready()
        response = server.speak("run forever and ever")[1]
        with self.assertRaises(http.client.IncompleteRead):
            response.read()


class Splitting(unittest.TestCase):
    def test_split(self):
        sys.path.insert(0, str(HERE))
        from tts_server import split_text

        self.assertEqual(
            split_text("早上好，昨晚的任务都跑完了。有两个地方需要你看一眼！"),
            ["早上好，昨晚的任务都跑完了。", "有两个地方需要你看一眼！"],
        )
        self.assertEqual(split_text("Version 3.5 is out now. It works well enough!"),
                         ["Version 3.5 is out now.", "It works well enough!"])
        self.assertEqual(split_text("好。"), ["好。"])
        self.assertEqual(split_text("……"), [])


class Voices(unittest.TestCase):
    def test_each_voice_has_a_name_and_an_unknown_one_is_refused(self):
        server = Server(more=("--voice", "other", "y", "y"))
        self.addCleanup(server.stop)
        server.wait_ready()
        self.assertEqual(server.health()["voices"], ["default", "other"])
        for voice, sample in ((None, 16383), ("default", 16383), ("other", 8191)):
            body = {"text": "Hello there my friend.", **({"voice": voice} if voice else {})}
            data = server.request("POST", "/speak", body)[1].read()
            self.assertEqual(data[:2], sample.to_bytes(2, "little"))
        response = server.request("POST", "/speak", {"text": "Hello.", "voice": "nobody"})[1]
        self.assertEqual(response.status, 400)
        self.assertEqual(json.loads(response.read()), {"error": "unknown voice"})

    def test_a_voice_is_prepared_ahead_without_anything_being_said(self):
        server = Server(more=("--voice", "v1", "y", "y"))
        self.addCleanup(server.stop)
        server.wait_ready()
        response = server.request("POST", "/prepare", {"voice": "v1"})[1]
        self.assertEqual((response.status, json.loads(response.read())), (200, {"prepared": "v1"}))
        self.assertEqual(server.request("POST", "/prepare", {"voice": "v9"})[1].status, 400)

    def test_a_reference_is_prepared_once_for_each_voice(self):
        sys.path.insert(0, str(HERE))
        import numpy as np
        import tts_server

        made = []
        cached = tts_server.cached_by_sound(lambda audio, sr: made.append(audio) or len(made))
        one, two = np.zeros(8, dtype=np.float32), np.ones(8, dtype=np.float32)
        self.assertEqual([cached(one), cached(two), cached(one.copy()), cached(two)], [1, 2, 1, 2])


class Loading(unittest.TestCase):
    """The real engine and worker, on a model that is not there."""

    def worker(self, voices, broken=(), silent=(), trained=()):
        sys.path.insert(0, str(HERE))
        from types import SimpleNamespace
        from unittest import mock

        import numpy as np
        import tts_server

        self.loaded, self.said = [], []

        def load_audio(path, sample_rate):
            self.loaded.append(path)
            if path in broken:
                raise ValueError("not a sound file")
            return np.full(8, voices.index(path), dtype=np.float32)

        def generate(text, ref_audio=None, voice=None, **_):
            if ref_audio is not None and voices[int(ref_audio[0])] in silent:
                return
            self.asked = (voice, ref_audio is not None)
            self.said.append(text)
            yield SimpleNamespace(audio=np.zeros(2400, dtype=np.float32))

        model = SimpleNamespace(sample_rate=24000, generate=generate, extract_speaker_embedding=lambda *a: 0,
                                get_supported_speakers=lambda: ["aria"])
        core = SimpleNamespace(random=SimpleNamespace(seed=lambda _: None),
                               synchronize=lambda: None, clear_cache=lambda: None)
        modules = {
            "mlx": SimpleNamespace(core=core),
            "mlx.core": core,
            "mlx_audio": SimpleNamespace(),
            "mlx_audio.tts": SimpleNamespace(),
            "mlx_audio.tts.utils": SimpleNamespace(load_model=lambda _: model),
            "mlx_audio.utils": SimpleNamespace(load_audio=load_audio),
        }
        patched = mock.patch.dict(sys.modules, modules)
        patched.start()
        self.addCleanup(patched.stop)
        given = [(name, name) if name in trained else (name, name, __file__) for name in voices]
        worker = tts_server.Worker(lambda: tts_server.Engine("x", given), voices)
        worker.start()
        end = time.time() + 5
        while not (worker.ready or worker.error) and time.time() < end:
            time.sleep(0.01)
        return worker

    def speak(self, worker, voice):
        import tts_server

        job = tts_server.Job("Hello there my friend.", "en", voice)
        worker.submit(job)
        items = []
        while not items or items[-1][0] == "audio":
            items.append(job.output.get(timeout=5))
        return items[-1]

    def test_only_the_first_voice_is_loaded_until_another_is_asked_for(self):
        worker = self.worker(["first", "second", "third"])
        self.assertTrue(worker.ready)
        time.sleep(0.2)
        self.assertEqual((self.loaded, len(self.said)), (["first"], 1))
        self.assertEqual(self.speak(worker, "third"), ("end", None))
        self.assertEqual(self.speak(worker, "third"), ("end", None))
        self.assertEqual(self.loaded, ["first", "third"])

    def test_a_broken_voice_is_unusable_by_itself_with_its_reason(self):
        worker = self.worker(["first", "second"], broken=("second",))
        self.assertTrue(worker.ready, worker.error)
        self.assertEqual(self.speak(worker, "first"), ("end", None))
        for _ in range(2):
            kind, reason = self.speak(worker, "second")
            self.assertEqual(kind, "error")
            self.assertIn("not a sound file", reason)
        self.assertEqual(self.loaded, ["first", "second"])
        self.assertEqual(list(worker.broken), ["second"])
        self.assertEqual(self.speak(worker, "first"), ("end", None))

    def test_a_broken_first_voice_does_not_disable_the_others(self):
        worker = self.worker(["first", "second"], broken=("first",))
        self.assertTrue(worker.ready, worker.error)
        self.assertEqual(self.speak(worker, "second"), ("end", None))
        self.assertEqual(list(worker.broken), ["first"])

    def test_a_first_voice_that_gives_no_sound_does_not_disable_the_others(self):
        worker = self.worker(["first", "second"], silent=("first",))
        self.assertTrue(worker.ready, worker.error)
        self.assertEqual(self.speak(worker, "second"), ("end", None))
        self.assertEqual(list(worker.broken), ["first"])
        kind, reason = self.speak(worker, "first")
        self.assertEqual(kind, "error")
        self.assertIn("no audio", reason)

    def test_no_voice_that_can_be_loaded_is_an_error(self):
        worker = self.worker(["first"], broken=("first",))
        self.assertFalse(worker.ready)
        self.assertIn("not a sound file", worker.error)


class Calls(unittest.TestCase):
    def test_the_random_draws_go_on_as_they_would_have(self):
        sys.path.insert(0, str(HERE))
        from types import SimpleNamespace

        import numpy as np
        import tts_server

        seeded = []
        engine = tts_server.Engine.__new__(tts_server.Engine)
        # As in MLX: the key can be read from the state and not put into it.
        engine.mx = SimpleNamespace(
            random=SimpleNamespace(state=(np.array([3, 5], dtype=np.uint32),), seed=seeded.append))
        engine.interlude(lambda: None)
        self.assertEqual(seeded, [3 << 32 | 5])

    def test_a_text_that_waits_is_spoken_inside_a_call_that_pauses(self):
        sys.path.insert(0, str(HERE))
        import numpy as np
        import tts_server

        happened = []

        class Fake:
            frames_per_second = 12.5

            def generate(self, text, language, max_tokens, seed, voice):
                happened.append(text)
                yield np.zeros(2400, dtype=np.float32)

            def prepare(self, voice):
                pass

            def interlude(self, run):
                run()

            def release(self):
                pass

        worker = tts_server.Worker(Fake, ["default"])
        worker.start()
        started, submitted = threading.Event(), threading.Event()

        def long_call():
            started.set()
            submitted.wait(5)
            worker.interlude()
            happened.append("the call goes on")
            return 7

        results = []
        first = threading.Thread(target=lambda: results.append(worker.call(long_call)))
        second = threading.Thread(target=lambda: results.append(worker.call(lambda: happened.append("next call"))))
        first.start()
        started.wait(5)
        second.start()
        time.sleep(0.05)
        worker.submit(tts_server.Job("live words", "en", "default"))
        submitted.set()
        first.join(5)
        second.join(5)
        self.assertEqual(happened[1:], ["live words", "the call goes on", "next call"])
        self.assertIn(7, results)


class Access(unittest.TestCase):
    def server(self, **options):
        server = Server(**options)
        self.addCleanup(lambda: (server.process.kill(), server.process.wait(),
                                 server.process.stdin.close(), server.process.stdout.close(),
                                 server.process.stderr.close()))
        server.wait_ready()
        return server

    def speak(self, server, text="好的。", token=None):
        headers = {"Authorization": f"Bearer {token}"} if token else None
        return server.request("POST", "/speak", {"text": text}, headers)

    def test_a_token_is_required_where_one_is_set(self):
        server = self.server(env={"OPENCODE_SAYSO_TTS_TOKEN": "letmein"})
        self.assertEqual(self.speak(server)[1].status, 401)
        self.assertEqual(self.speak(server, token="wrong")[1].status, 401)
        self.assertEqual(self.speak(server, token="letmein")[1].status, 200)

    def test_only_so_many_texts_may_wait(self):
        server = self.server()
        waiting = []
        for _ in range(5):
            connection = http.client.HTTPConnection("127.0.0.1", server.port, timeout=10)
            connection.request("POST", "/speak", json.dumps({"text": "forever and a day."}))
            waiting.append(connection)
            time.sleep(0.1)
        self.assertEqual(self.speak(server)[1].status, 503)
        for connection in waiting:
            connection.close()

    def test_an_open_address_without_a_token_is_warned_of(self):
        server = self.server(host="0.0.0.0")
        server.process.kill()
        self.assertIn(b"warning: anyone who can reach", server.process.stderr.read())


class Speakers(unittest.TestCase):
    worker, speak = Loading.worker, Loading.speak

    def test_a_trained_speaker_is_asked_by_name_and_reads_no_recording(self):
        worker = self.worker(["aria"], trained=["aria"])
        self.assertTrue(worker.ready, worker.error)
        self.assertEqual(self.speak(worker, "aria")[0], "end")
        self.assertEqual(self.asked, ("aria", False))
        self.assertEqual(self.loaded, [])

    def test_a_speaker_the_model_does_not_have_is_an_error(self):
        worker = self.worker(["nobody"], trained=["nobody"])
        self.assertIn("no speaker of that name", worker.error)


class DramaFamily(unittest.TestCase):
    """The real engine on a model that is made like Drama 3: 44.1 kHz, cloning only."""

    def engine(self, voices, pieces=(4410, 1, 0, 8819)):
        sys.path.insert(0, str(HERE))
        from types import SimpleNamespace
        from unittest import mock

        import numpy as np
        import tts_server

        self.asked, self.loaded = [], []

        def generate(**asked):
            self.asked.append(asked)
            at = 0
            for size in pieces:
                time_of = np.arange(at, at + size) / 44100
                at += size
                yield SimpleNamespace(audio=(0.5 * np.sin(2 * np.pi * 440 * time_of)).astype(np.float32))

        def load_audio(path, **options):
            self.loaded.append((path, options))
            return np.zeros(8, dtype=np.float32)

        model = SimpleNamespace(model_type="fish_drama3", sample_rate=44100, codec=SimpleNamespace(frame_length=2048),
                                ref_audio_resampling_method="sinc_interp_hann", generate=generate)
        core = SimpleNamespace(random=SimpleNamespace(seed=lambda _: None),
                               synchronize=lambda: None, clear_cache=lambda: None)
        modules = {
            "mlx": SimpleNamespace(core=core),
            "mlx.core": core,
            "mlx_audio": SimpleNamespace(),
            "mlx_audio.tts": SimpleNamespace(),
            "mlx_audio.tts.utils": SimpleNamespace(load_model=lambda _: model),
            "mlx_audio.utils": SimpleNamespace(load_audio=load_audio),
        }
        patched = mock.patch.dict(sys.modules, modules)
        patched.start()
        self.addCleanup(patched.stop)
        return tts_server.Engine("x", voices)

    def test_a_reference_is_read_at_the_models_rate_and_the_sound_comes_at_the_wire_rate(self):
        import numpy as np

        engine = self.engine([("default", "a.wav", __file__)])
        engine.prepare("default")
        self.assertEqual(self.loaded, [("a.wav", {"sample_rate": 44100, "resampling_method": "sinc_interp_hann"})])
        audio = np.concatenate(list(engine.generate("Hello.", "english", 90, 0, "default")))
        # 13230 samples at 44.1 kHz are 0.3 s, which are 7200 at 24 kHz, of the same tone and in one piece.
        self.assertEqual(len(audio), 7200)
        expected = 0.5 * np.sin(2 * np.pi * 440 * np.arange(7200) / 24000)
        self.assertLess(np.abs(audio - expected)[50:-50].max(), 0.005)
        # Neither a language nor a speaker is something it takes.
        self.assertEqual(sorted(self.asked[0]),
                         ["max_tokens", "ref_audio", "ref_text", "stream", "streaming_interval", "text"])

    def test_it_has_no_trained_speakers(self):
        with self.assertRaisesRegex(ValueError, "no trained speakers"):
            self.engine([("aria", "aria")])

    def test_its_token_limit_counts_its_own_frames(self):
        import tts_server

        engine = self.engine([("default", "a.wav", __file__)], pieces=(44100,))
        engine.prepare("default")
        worker = tts_server.Worker(lambda: engine, ["default"])
        worker.engine = engine
        job = tts_server.Job("Hello there my friend.", "en", "default")
        worker.piece(job, 0, job.text)
        self.assertAlmostEqual(job.sent, 24000, delta=1)
        self.assertEqual(self.asked[0]["max_tokens"], tts_server.token_limit(job.text, 44100 / 2048))


class Trimming(unittest.TestCase):
    """What the quiet at the end of a stream is cut to; everything that passes is the stream itself."""

    def run_tail(self, *parts, size=12000):
        sys.path.insert(0, str(HERE))
        import numpy as np
        import tts_server

        audio = np.concatenate([np.full(int(seconds * 24000), level, dtype=np.float32) for seconds, level in parts])
        tail = tts_server.Tail()
        sent = [tail.push(audio[at:at + size]) for at in range(0, len(audio), size)]
        kept = np.concatenate(sent)
        self.assertTrue(np.array_equal(kept, audio[: len(kept)]))
        return len(kept) / 24000, [len(chunk) / 24000 for chunk in sent]

    def test_a_long_trailing_silence_is_cut_to_a_quarter_of_a_second(self):
        kept, _ = self.run_tail((1.0, 0.2), (3.0, 0.0))
        self.assertAlmostEqual(kept, 1.25, delta=0.02)

    def test_a_soft_ending_above_the_floor_is_heard_out(self):
        kept, _ = self.run_tail((1.0, 0.2), (0.6, 0.006), (2.0, 0.0))
        self.assertAlmostEqual(kept, 1.85, delta=0.02)

    def test_a_pause_between_words_is_kept_whole_also_across_chunks(self):
        kept, _ = self.run_tail((0.4, 0.2), (1.3, 0.0), (0.5, 0.2))
        self.assertAlmostEqual(kept, 2.2, delta=0.02)

    def test_what_comes_before_the_first_sound_is_not_held_back(self):
        _, sent = self.run_tail((1.0, 0.0), (0.5, 0.2))
        self.assertEqual(sent, [0.5, 0.5, 0.5])

    def test_a_short_soft_sound_in_a_partial_last_frame_is_heard(self):
        # 5 ms just above the floor after a pause: 120 samples of the last 20 ms frame.
        kept, _ = self.run_tail((0.5, 0.2), (1.0, 0.0), (0.005, 0.006), size=48000)
        self.assertEqual(kept, (12000 + 24000 + 120) / 24000)


class HeldBackAudio(unittest.TestCase):
    worker = Loading.worker

    def test_held_audio_is_sent_when_it_is_due_also_while_quiet_is_being_cut(self):
        worker = self.worker(["aria"], trained=["aria"])
        import numpy as np
        import tts_server

        job = tts_server.Job("Hello there.", "en", "aria")
        # Enough queued for the first two chunks, not for the third.
        runway = iter([5.0, 5.0])
        job.runway = lambda: next(runway, 0.0)
        sent = []

        def generate(*_):
            yield np.full(12000, 0.2, dtype=np.float32)
            yield np.zeros(12000, dtype=np.float32)
            yield np.zeros(12000, dtype=np.float32)
            sent.append(job.sent)

        worker.engine.generate = generate
        worker.piece(job, 0, job.text)
        self.assertEqual(sent, [18000])


class SpeakerArguments(unittest.TestCase):
    """A trained model's speaker is a voice with no recording."""

    def test_a_speaker_can_be_the_only_voice_or_the_default(self):
        sys.path.insert(0, str(HERE))
        import tts_server

        args = tts_server.parse_args(["--model", "x", "--speaker", "default", "aria"])
        self.assertEqual(args.voice, [["default", "aria"]])
        args = tts_server.parse_args(
            ["--model", "x", "--voice", "v1", "a", "b", "--speaker", "default", "aria"]
        )
        self.assertEqual([voice[0] for voice in args.voice], ["default", "v1"])


if __name__ == "__main__":
    unittest.main()

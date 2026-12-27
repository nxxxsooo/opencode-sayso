# Local TTS service

Zero-shot voice cloning with a Qwen3-TTS or a Fish Audio Drama 3 model through mlx-audio, on Apple silicon. The voice plugin starts it for a call and stops it when the call ends (speech entries of kind `qwen` and `voice`; those with the same model share one process), or calls one that is already running at an address (kind `remote`).

## Setup

The plugin does this from its settings page. By hand:

```sh
uv sync --project local --frozen
```

The model is a local snapshot of `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit`; the service runs offline. It peaks at about 9 GB of memory.

A Drama 3 folder (`model_type` `fish_drama3`) is told apart by its `config.json`. It reads by reference only, so `--speaker` is refused; `language` is ignored; a voice reads well in the language of its recording. Its 44.1 kHz sound is brought to 24 kHz here, so the contract below is the same for both. The 8-bit conversion peaks at about 45 GB. See its licence before use.

## Start

```sh
local/.venv/bin/python local/tts_server.py \
  --model <snapshot dir> --ref-audio <reference.wav> --ref-text-file <transcript.txt> [--port 0]
```

For another computer to use it, run it by itself and name its address in that computer's plugin, as `{ "kind": "remote", "url": "http://<this computer>:8765" }`:

```sh
local/.venv/bin/python local/tts_server.py --host 0.0.0.0 --port 8765 --standalone \
  --model <snapshot dir> --ref-audio <reference.wav> --ref-text-file <transcript.txt>
```

Set `OPENCODE_SAYSO_TTS_TOKEN` in the service's environment to have `/speak` ask for that token, and name it in the entry on the other computer, by `keyEnv` or a connection's label. Without one, anyone who can reach the port can have it read text, and the service warns of that as it starts. It speaks plain HTTP either way, so keep it on a network of your own.

One model can speak in several voices: give each as `--voice <name> <reference.wav> <transcript.txt>`, instead of or besides `--ref-audio` and `--ref-text-file` (the voice named `default`). The first one speaks when a request names none. The entry of kind `remote` takes the name as `voice`.

A trained (CustomVoice) model needs no recording: give each of its speakers as `--speaker <name> <speaker>`.

## Contract

- Binds 127.0.0.1 unless `--host` names another address. Port 0 (the default) picks a free port. Once listening it prints one line on stdout, `{"port": N}`. Logs go to stderr and contain no spoken text.
- `GET /health` returns `{"ready": bool, "sample_rate": 24000, "voices": [string], "unusable"?: {name: reason}, "error"?: string}`. `ready` turns true after the model is loaded and the first voice warmed. The reference of another voice is read when it is first asked for. A voice whose reference cannot be read, or that gives no sound when warmed, is listed in `unusable` and refused with its reason; the others go on. If the first is such a voice, the next one is warmed instead.
- `POST /prepare` with `{"voice": string}` reads that voice's reference once no text waits, without saying anything, so that the first text in it does not wait for it.
- `POST /speak` with `{"text": string, "language": "zh"|"en"|"auto", "voice"?: string}` (with `Content-Length`, at most 64 KiB) returns chunked raw PCM16 LE mono 24 kHz, streamed as it is generated.
  - Errors before the first byte are a JSON `{"error"}` body: 400 bad request or unknown voice, 413 too large, 500 generation failed, 503 not ready, or four texts already waiting; 401 when a token is set and not given.
  - An error after the first byte closes the connection without the terminating chunk.
  - Closing the connection cancels generation. One request generates at a time. A program that shares the model through `Worker.call` waits for the texts, and lets those that arrive meanwhile go first wherever it calls `Worker.interlude`.
- Exits on SIGTERM, and on stdin EOF (the parent keeps a pipe open on stdin) unless `--standalone` is given.

## Generation limits

Text is split into sentences. Each piece has a token cap and a time limit derived from its length, checked between audio chunks. A failed piece is retried once with another seed if none of its audio has been sent. Later pieces are held back while the client has more than 2 s of audio queued, so they can still be retried. If a piece that is already playing hits the cap it is cut there; any other failure at that point aborts the response.

## Tests

```sh
local/.venv/bin/python -m unittest discover -s local
```

They use a fake model.

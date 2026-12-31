# Working on the plugin

How to build it, run it from a checkout, check a change and look into a call.

## What you need

- [Bun](https://bun.sh) 1.3 or later, for everything in TypeScript.
- [Rust](https://rustup.rs) 1.91 or later, for the audio helper. On Linux it also needs ALSA's headers:
  `libasound2-dev` and `pkg-config`.
- [OpenCode](https://opencode.ai) 2.6 or later, to run the plugin.
- An xAI key connected in OpenCode, for calls to Grok only: the tests and the interface do without.

## Setup

```sh
bun install
bun run build:native
```

`bun run build:native` writes `native/target/release/opencode-sayso-host`. The plugin takes
`OPENCODE_SAYSO_HOST` first, then this build, then the prebuilt package npm installed beside it.

## Running the plugin from your checkout

List the checkout's absolute path in a test project's `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{ "package": "/absolute/path/to/opencode-sayso", "options": {} }]
}
```

Start OpenCode in that project and run `/voice`.

- **Server plugin changes** (`src/server`, `src/shared`) need a server restart. Restarting ends an active call.
- **Terminal plugin changes** (`src/tui`, `tui.ts`) need an OpenCode restart.
- **Desktop plugin changes** (`gui/`) need the desktop app to load the plugin again. `OpenCode --plugin-dir
<checkout>/gui` loads the folder directly, without the question about enabling it.
- **Helper changes** need `bun run build:native`, then a new call.

## Before a change goes in

The plugin's side is one command; it checks and changes nothing:

```sh
bun run check
```

Among its tests, `test/play-button.test.ts` fails when the installed desktop app, or the OpenCode the plugin is built
against, is of a version whose spacing under an answer is not in `GAPS` (`gui/replay.ts`), which the play button is
drawn by. With the new version running, see how far the speaker's centre is below the copy icon's, in points at 100%
zoom (negative where above), add that to the last gap and enter the sum; do so under the latest answer and under an
earlier one.

Its two writing forms are `bun run format` and `bun run lint:fix`. The helper has cargo's three:

```sh
cd native
cargo fmt
cargo clippy --all-targets -- -D warnings
cargo test
```

Two records say what the audio helper did before its audio path was redesigned, and a change to that path is held
against both:

- `native/tests/golden/replay-debug.json` and `replay-release.json`: the path replayed on a virtual clock, with
  synthetic speech and a speaker that echoes into the microphone, echo cancellation on. `cargo test` compares hashes
  of every sample sent and played. The samples are compared only on macOS arm64, where they were taken; a debug and
  a release build differ in the last bit, so each has its file. After an intended change,
  `SAYSO_GOLDEN=write cargo test --manifest-path native/Cargo.toml replay`, and again with `--release`.
- `native/tests/golden/measured-darwin-arm64.json`: latency, CPU, memory and size from outside, with files for
  devices. `bun scripts/measure-helper.ts <helper>` measures another build the same way. CPU time varies by a
  factor of two between runs.

The call log has `linked` (from the call's audio link being offered to the helper taking it) and `first-audio` (from
there to the first of the microphone).

### What the tests cover

| File                       | Covers                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `test/direct.test.ts`      | A message from speech to session, phrases, permission and reading, on a fake clock.               |
| `test/realtime.test.ts`    | Parsing Grok's events, the session configuration, voice fallback, connection failures, redaction. |
| `test/relay.test.ts`       | The audio relay: token checks, single client, split samples, clearing.                            |
| `test/stall.test.ts`       | A helper or a Grok connection that stops reading: buffers stay bounded and the call ends.         |
| `test/local.test.ts`       | The local voice with stand-ins: turn boundaries, events, interruption, every failure.             |
| `test/recognize.test.ts`   | Recognizers in order: fallback, a hang, all failing, the second round.                            |
| `test/detector.test.ts`    | The Silero detector on silence, noise, a tone and (on macOS) a voice, loud and quiet.             |
| `test/hex.test.ts`         | Hex's command line as a recognizer, with a shell script in its place.                             |
| `test/ears.test.ts`        | "Only my voice": the bar, a reading through the relay, keeping and removing it.                   |
| `test/voice.test.ts`       | The filter banks and the speaker vector.                                                          |
| `test/directcall.test.ts`  | A call's wiring: reconnecting, changing engine, hanging up.                                       |
| `test/server.test.ts`      | The whole server plugin against a mock Grok server: a call from start to end and every failure.   |
| `test/controller.test.ts`  | The terminal side: helper lifecycle, a helper crash, a failed start, the transcript.              |
| `test/call.test.ts`        | The shared call logic: a silent microphone, microphone access, every way a call ends.             |
| `test/helper-link.test.ts` | The helper's protocol over a transport: partial lines, errors, a helper that never answers.       |
| `test/host.test.ts`        | The desktop side against a stand-in app: start, each failure before and during a call, toasts.    |
| `scripts/gui-preview/`     | The desktop views as data, and that all four locales have every string.                           |
| `native/tests/helper.rs`   | The built helper against a mock relay: audio both ways, interruption, a relay that goes away.     |

`test/support/grok.ts` is the mock Grok server. It speaks the event shapes recorded from the real service.

## Variables for testing

Read from the environment. None of them is a setting for users.

| Variable                    | Effect                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `OPENCODE_SAYSO_INPUT_FILE` | Use a WAV file as the microphone. It plays once, then silence.                                            |
| `OPENCODE_SAYSO_OUTPUT`     | `none` discards Grok's audio; a path writes it to a WAV file.                                             |
| `OPENCODE_SAYSO_AUTOSTART`  | Start a call as soon as a session is open.                                                                |
| `OPENCODE_SAYSO_DEBUG`      | Path to a JSONL file for UI diagnostics: which drawing surface was picked, terminal capabilities, errors. |
| `OPENCODE_SAYSO_VISUAL`     | Force the character's surface: `kitty`, `herdr` or `blocks`.                                              |
| `OPENCODE_SAYSO_HOST`       | Path to a `opencode-sayso-host` binary to use instead of the local build.                                 |
| `OPENCODE_SAYSO_TRACE`      | Set on the server: the call log also records every event from Grok, without the audio.                    |

The desktop app takes the same overrides as arguments: `--opencode-sayso-input <wav>`, `--opencode-sayso-output <wav|none>`,
and `--opencode-sayso-demo <state>` to show a canned call (`connecting`, `asking`, `listening`, `thinking`, `speaking`,
`muted`, `silent`, `reconnecting`, `error`, `direct`, `hearing`, `holding`,
`parked`, `reading`) without making one.

### A call, end to end

`scripts/e2e-direct.ts` runs a call against a real OpenCode server and a real coding model, on a scratch
configuration, state and data directory and two throwaway projects.

```sh
bun run e2e                                   # Grok is a stand-in inside the script: no voice quota is used
bun run e2e --rehearse                        # the live call's script and report, with the stand-in hearing it
bun run e2e --live --connection "<label>"     # one real call, with synthesized speech as the microphone
```

The stand-in run covers a sentence with a pause and its passage, a typed message, a session in another directory,
a withdrawn sentence, no session on screen, a permission request left to the screen, and hanging up by voice. The
live call says a sentence with pauses, one that is withdrawn and said again, one followed by "发送", and "挂断", and
reports side by side what was said, the message in the session, the passage written and the passage spoken, with the
time from the last word to the message and from the passage being written to its first sound. It also checks that
no sound reached the speaker outside a reading. `--hold <ms>` sets the hold.

`--lost`, with `--rehearse` or `--live`, is a 35 second call that only says six unrelated sentences, begun 1.6, 1.9,
2.2, 2.6 and 3.0 seconds after the last word of the one before (`--gaps`), and reports each as heard, doubled or
lost: the check of speech that Grok does not report (see the architecture notes). In a rehearsal the stand-in
listens to the audio itself and reports it in the order a real call did; `--deaf` makes it never
report such speech, and the run passes only if the user is told aloud.

`--local` runs a call on the local voice with the real helper, detector, Hex and text-to-speech service, a WAV
file as the microphone and another as the speaker: six sentences begun 1.6 to 3.0 s after one another, a question, a
sentence sent with "发送", a long answer that is spoken over, a permission request answered with "允许", and "挂断".
It reports each stretch as taken down, the six sentences as heard, doubled or lost, the time from the last word to
the message, for each reading the time to its first sound and whether the sound kept up, the memory of the
text-to-speech service, and that no process or recording is left afterwards. It takes four minutes.

```sh
bun run e2e --local --local-model <snapshot> --ref-audio <voice.wav> --ref-text <voice.txt>
```

With `--connection <label>` as well, the engines are Grok then Local, with that connection's real key and the
real gateway: the call is refused there and has to change to the local voice. Use it only while the gateway has no
Grok account free; a call that Grok takes after all is ended before a word is said. The test server's home is a
scratch folder, so `hex` is run through a wrapper with your own home, where its models are.

The tests of the service itself are Python: `local/.venv/bin/python -m unittest discover -s local`.

### The desktop app

```sh
OpenCode --plugin-dir "$PWD/gui" --plugin-index   # what the plugin contributes, and any load error
bun scripts/desktop-shots.ts                      # pictures of every canned state, dark and light, in e2e-output/desktop-shots
```

The runs that use a real model need credentials in OpenCode for it (`--model`, `--provider-url`). A gateway for Grok is
named with `--grok-url` on a live call, or with `OPENCODE_SAYSO_BASE_URL` for both.

When you run the desktop app or a server by hand for a test, give it its own `HOME`, `XDG_DATA_HOME`,
`XDG_STATE_HOME` and `OPENCODE_CONFIG_DIR`, and never start `opencode serve --service` with your real data directory:
a second service on the same database picks up your unfinished sessions and tries to run them.

### Call logs

With logging on, each call writes `~/.local/state/opencode-sayso/calls/<time>-<callID>.jsonl`: transcripts, tool
calls, what was sent to Grok, and errors. It is the first place to look when a call misbehaves. A reading with no call
writes `<time>-read-<id>.jsonl` in the same folder.

For each piece read, `read-end` has `silence`: how long nothing sounded before it, in milliseconds.

## Packages

The plugin goes to npm with one package per platform that brings the prebuilt helper, as optional dependencies:
`<name>-darwin-arm64` and so on, named after `name` in `package.json`.

```sh
bun run build:native
bun run check:package   # lays both packages out under npm/, installs them into an empty project, runs the helper
```

The plugin on npm does not depend on `onnxruntime-web`. `scripts/package.ts` copies the three files of it that are
used into the package's `vendor/onnxruntime`, with Microsoft's license (`scripts/onnxruntime-license.txt`), and
points the laid-out `src/server/onnx-runtime.ts` at them; in a checkout that file names the dev dependency. Raising its
version means checking that those three files are still all that is loaded, which `check:package` does for the
speech detector.

`package.json` stays `private`: only what `scripts/package.ts` lays out can be published. The Release workflow is
started by hand with a tag, builds all five helpers and keeps the packages as an artifact; it publishes only with
`publish` ticked. Trusted publishing has to be set up on npm for each of the six packages first. The five platforms,
with their runners, are listed in `scripts/targets.ts`, which the build takes its matrix from.

Where GitHub has no Mac to give, lay the packages out on your own, attach `packages.tgz` to the tag's draft release
and start the workflow with its SHA-256 as `packages`. With all five helpers in one folder, named as the build's
artifacts are (`opencode-sayso-host-darwin-arm64` and so on):

```sh
bun scripts/package.ts all <folder>
shasum -a 256 packages.tgz
```

With fewer, run `helper` for each one there is, then `plugin` and `archive`.

`version` in `package.json`, `gui/plugin.toml` and `native/Cargo.toml` (and its lock file) is raised together.

## Working on the terminal character

The states are in `src/tui/character.ts` and the two drawings in `src/tui/paint.ts`; `test/character.test.ts` holds
what both drawings have to keep. Look at a change in both: the half-block one is drawn by hand and does not follow the
image.

In the terminal, `OPENCODE_SAYSO_VISUAL=blocks` shows the half-block fallback in any terminal, and `OPENCODE_SAYSO_DEBUG`
records which surface was chosen and why.

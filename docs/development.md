# Development guide

Everything you need to change the plugin, run it from a checkout and test calls.

## Prerequisites

| Tool                                       | Why                                            |
| ------------------------------------------ | ---------------------------------------------- |
| [Bun](https://bun.sh) 1.3+                 | Installs dependencies, runs tests and scripts. |
| [OpenCode](https://opencode.ai) 2.6+       | Runs the plugin.                               |
| [Rust](https://rustup.rs) 1.91+            | Builds the audio helper.                       |
| Linux only: `libasound2-dev`, `pkg-config` | ALSA headers for audio.                        |
| An xAI key in OpenCode                     | Real calls. Tests and the UI work without one. |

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

## Checks

```sh
bun run check      # oxfmt --check, oxlint, tsc, bun test
bun run format     # format with oxfmt
bun run lint:fix   # apply oxlint's automatic fixes

cargo fmt --manifest-path native/Cargo.toml
cargo clippy --manifest-path native/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path native/Cargo.toml
```

oxfmt leaves the prompt sections (`src/server/prompts/voice`) alone: reformatting them would change the text the
model reads.

### What the tests cover

| File                       | Covers                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `test/line.test.ts`        | Turn-taking and its races, with a fake clock: nothing spoken twice, lost, or left unsaid.         |
| `test/realtime.test.ts`    | Parsing Grok's events, the session configuration, voice fallback, connection failures, redaction. |
| `test/relay.test.ts`       | The audio relay: token checks, single client, split samples, clearing.                            |
| `test/stall.test.ts`       | A helper or a Grok connection that stops reading: buffers stay bounded and the call ends.         |
| `test/local.test.ts`       | The local voice with stand-ins: turn boundaries, events, interruption, every failure.             |
| `test/recognize.test.ts`   | Recognizers in order: fallback, a hang, all failing, the second round.                            |
| `test/detector.test.ts`    | The Silero detector on silence, noise, a tone and (on macOS) a voice, loud and quiet.             |
| `test/hex.test.ts`         | Hex's command line as a recognizer, with a shell script in its place.                             |
| `test/ears.test.ts`        | "Only my voice": the bar, a reading through the relay, keeping and removing it.                   |
| `test/voice.test.ts`       | The filter banks and the speaker vector.                                                          |
| `test/tools.test.ts`       | Each function tool's mapping onto the bridge, and bad arguments.                                  |
| `test/bridge.test.ts`      | Tasks, outcomes, permission requests, a lost event stream.                                        |
| `test/server.test.ts`      | The whole server plugin against a mock Grok server: a call from start to end and every failure.   |
| `test/controller.test.ts`  | The terminal side: helper lifecycle, a helper crash, a failed start, the transcript.              |
| `test/call.test.ts`        | The shared call logic: a silent microphone, microphone access, every way a call ends.             |
| `test/helper-link.test.ts` | The helper's protocol over a transport: partial lines, errors, a helper that never answers.       |
| `test/host.test.ts`        | The desktop side against a stand-in app: start, each failure before and during a call, toasts.    |
| `scripts/gui-preview/`     | The desktop views as data, and that all four locales have every string.                           |
| `native/tests/helper.rs`   | The built helper against a mock relay: audio both ways, interruption, a relay that goes away.     |

`test/support/grok.ts` is the mock Grok server. It speaks the event shapes recorded from the real service.

## Developer switches

Environment variables for testing. They are not user settings.

| Variable                    | Effect                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| `OPENCODE_SAYSO_INPUT_FILE` | Use a WAV file as the microphone. It plays once, then silence.                                         |
| `OPENCODE_SAYSO_OUTPUT`     | `none` discards Grok's audio; a path writes it to a WAV file.                                          |
| `OPENCODE_SAYSO_AUTOSTART`  | Start a call as soon as a session is open.                                                             |
| `OPENCODE_SAYSO_DEBUG`      | Path to a JSONL file for UI diagnostics: which aura surface was picked, terminal capabilities, errors. |
| `OPENCODE_SAYSO_VISUAL`     | Force the aura surface: `kitty`, `herdr` or `blocks`.                                                  |
| `OPENCODE_SAYSO_HOST`       | Path to a `opencode-sayso-host` binary to use instead of the local build.                              |
| `OPENCODE_SAYSO_TRACE`      | Set on the server: the call log also records every event from Grok, without the audio.                 |

The desktop app takes the same overrides as arguments: `--opencode-sayso-input <wav>`, `--opencode-sayso-output <wav|none>`,
and `--opencode-sayso-demo <state>` to show a canned call (`connecting`, `asking`, `listening`, `thinking`, `speaking`,
`muted`, `silent`, `reconnecting`, `error`, `elsewhere`, and for a direct call `direct`, `hearing`, `holding`,
`parked`, `reading`) without making one.

### Direct mode, end to end

`scripts/e2e-direct.ts` runs direct mode against a real OpenCode server and a real coding model, on a scratch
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

`--local` runs a direct call on the local voice with the real helper, detector, Hex and text-to-speech service, a WAV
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

### Conversation mode, end to end

`scripts/e2e-call.ts` places real calls without the terminal UI, a microphone or a speaker. It starts its own OpenCode
server on a free port with an empty configuration and a data directory of its own, in a throwaway project that loads
this checkout, so your running OpenCode and your sessions are not involved. The keys a call needs (the xAI
connections, or the one `--connection` names, and the coding model's provider) are copied from your OpenCode
database into the test server's, inside the script: they are not printed, logged or sent anywhere, and they go with
the scratch directory when the run ends. The recording starts to play once the call is connected, as a person
starts to speak. The microphone is a WAV file of synthesized speech (macOS `say`, converted
with ffmpeg); the speaker is another WAV file.

```sh
bun run e2e:conversation              # task and interrupt
bun run e2e:conversation task         # a spoken request is done by the coding session and its result spoken back
bun run e2e:conversation interrupt    # the user talks over a long reply, which must stop
bun run e2e:conversation permission   # the coding session asks before writing a file; a spoken yes allows nothing
```

`--connection <label>` pins the xAI connection, as the plugin option does; the run then checks that no other key was
tried.

`--desktop` makes the same call from the desktop app. The app runs without a window (`scripts/desktop-app.ts`), with
a scratch home, configuration, state and data, pointed at the test server through `OPENCODE_SERVER_URL`; the script
presses the call button over the app's inspect socket and records what the strip shows, with pictures.

```sh
bun run e2e:conversation task --desktop
OpenCode --plugin-dir "$PWD/gui" --plugin-index   # what the plugin contributes, and any load error
bun scripts/desktop-shots.ts                      # pictures of every canned state, dark and light, in e2e-output/desktop-shots
```

When you run the desktop app or a server by hand for a test, give it its own `HOME`, `XDG_DATA_HOME`,
`XDG_STATE_HOME` and `OPENCODE_CONFIG_DIR`, and never start `opencode serve --service` with your real data directory:
a second service on the same database picks up your unfinished sessions and tries to run them.

Each run prints its checks and the time from the end of each utterance to the first sound of the reply, measured in
the two recordings. The recordings, the call log and the server log are kept under `e2e-output/<time>/`. Afterwards
the script deletes its sessions, stops its server and verifies that no helper process or relay port is left.

It needs the helper build, ffmpeg, and credentials in OpenCode for xAI and for the coding model (`--model`,
`--provider-url`). A gateway is named with `--provider-url`, and `--grok-url` for a live call of `e2e-direct.ts`, or for
both with `OPENCODE_SAYSO_BASE_URL`.

### Call logs

With logging on, each call writes `~/.local/state/opencode-sayso/calls/<time>-<callID>.jsonl`: transcripts, tool
calls, what was sent to Grok, and errors. It is the first place to look when a call misbehaves.

## Packages

The plugin goes to npm with one package per platform that brings the prebuilt helper, as optional dependencies:
`<name>-darwin-arm64` and so on, named after `name` in `package.json`.

```sh
bun run build:native
bun run check:package   # lays both packages out under npm/, installs them into an empty project, runs the helper
```

`package.json` stays `private`: only what `scripts/package.ts` lays out can be published. The Release workflow is
started by hand with a tag, builds all five helpers and keeps the packages as an artifact; it publishes only with
`publish` ticked. Trusted publishing has to be set up on npm for each of the six packages first.

`version` in `package.json`, `gui/plugin.toml` and `native/Cargo.toml` (and its lock file) is raised together.

## Working on the aura

`scripts/render-aura.ts` renders `assets/aura.webp` for the README with the real renderer. Run it after changing
`src/tui/aura.ts` (requires ImageMagick):

```sh
bun scripts/render-aura.ts
```

In the terminal, `OPENCODE_SAYSO_VISUAL=blocks` shows the half-block fallback in any terminal, and `OPENCODE_SAYSO_DEBUG`
records which surface was chosen and why.

# Architecture

Say So has three parts: a server plugin, a terminal plugin, and a native audio helper. This guide explains
what each part owns, how a call flows through them, and the constraints that shaped the design.

A call runs in one of two modes, chosen by the plugin option `mode`. In **direct mode**, the default, the voice is
only the user's input and the reading of the session's output: what they say goes to the session on screen as they
said it, and a passage of the session's answer is read back. In **conversation mode** the user talks with Grok's
model, which passes work to the session through function tools. The two share the helper, the relay, the key
handling, the RPC and both interfaces; they differ in what sits between the Grok connection and the session.

```mermaid
flowchart LR
  subgraph Terminal["OpenCode terminal (per window)"]
    tui["Terminal plugin<br/>src/tui"]
    host["opencode-sayso-host<br/>native/"]
  end
  subgraph Server["OpenCode server (shared)"]
    server["Server plugin<br/>src/server"]
    main["Coding session"]
  end
  grok["Grok voice<br/>realtime API"]

  tui <-->|"stdio NDJSON"| host
  tui <-->|"RPC sayso"| server
  host <-->|"loopback WebSocket: PCM16, 24 kHz"| server
  server <-->|"realtime WebSocket (holds the key)"| grok
  server -->|"direct: the user's words<br/>conversation: main_* tools"| main
  main -.->|"events"| server
```

## Repository map

| Path                            | What lives there                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| `index.ts`                      | Server plugin entry.                                                                       |
| `tui.ts`                        | Terminal plugin entry. The only file that imports `@opentui/core` at runtime (see below).  |
| `src/shared/rpc.ts`             | The `SaySo` RPC contract between the two plugins: methods, events and their schemas.       |
| `src/server/index.ts`           | Server plugin: the call lifecycle, key selection, continuity between calls.                |
| `src/server/realtime.ts`        | The Grok wire contract: connecting, the session configuration, parsing events.             |
| `src/server/direct.ts`          | Direct mode: the message and its hold, its session, fixed phrases, permission, reading.    |
| `src/server/wire.ts`            | Direct mode: ears and mouth on the Grok connection, with Grok's own answers kept out.      |
| `src/server/directcall.ts`      | Direct mode: a call's wiring (relay, connection, reconnects, events to the interface).     |
| `src/server/phrases.ts`         | Direct mode: the fixed phrases, the sounds that are no message, the call's own lines.      |
| `src/shared/entries.ts`         | The three lists (engines, recognition, speech): their schema, names and first values.      |
| `src/server/lists.ts`           | The lists as stored, and the keys their entries name.                                      |
| `src/server/kinds.ts`           | What each kind of entry is made into.                                                      |
| `src/server/voices.ts`          | The folder of voices: what is in it, its model, and moving `qwen` entries into it.         |
| `src/server/trial.ts`           | Trying one entry, and playing a sentence with a speech output.                             |
| `src/server/local.ts`           | Direct mode: the local engine, which stands in for the Grok connection.                    |
| `src/server/ears.ts`            | "Only my voice": the enrolled voice, and what each stretch is taken for.                   |
| `src/server/voice.ts`           | The speaker vector of a stretch of speech.                                                 |
| `src/server/speak.ts`           | Local engine: the speech outputs, tried in order.                                          |
| `src/server/vad.ts`             | Local voice: where speech begins and ends in the microphone stream.                        |
| `src/server/detector.ts`        | Local voice: whether a piece of audio is speech (Silero, or loudness).                     |
| `src/server/recognize.ts`       | Local voice: the speech recognizers, tried in order.                                       |
| `local/`                        | Local voice: the text-to-speech service ([its contract](../local/README.md)).              |
| `src/server/speech.ts`          | The two small interfaces direct mode is written against: `Hearing` and `Mouth`.            |
| `src/server/handoff.ts`         | What the session's model is told beside a spoken message, and the passage it marks.        |
| `src/server/line.ts`            | Conversation mode: who may speak, what is still owed to the user, interruptions.           |
| `src/server/relay.ts`           | The per-call loopback audio link to the helper.                                            |
| `src/server/tools.ts`           | Conversation mode: the function tools Grok can call and how each maps onto the bridge.     |
| `src/server/bridge.ts`          | Conversation mode: acts on the coding session: tasks, status, permissions, its events.     |
| `src/server/prompt.ts`          | Conversation mode: loads the voice prompt: built-in sections, user override, placeholders. |
| `src/server/prompts/`           | Conversation mode: the voice prompt, one Markdown file per section.                        |
| `src/server/context.ts`         | Conversation history quoted as data, and agent text made speakable.                        |
| `src/server/auth.ts`            | Reads the keys of OpenCode's xAI integration.                                              |
| `src/server/log.ts`             | The per-call JSONL log.                                                                    |
| `gui/call/core.ts`              | The call as both interfaces run it: state, helper lifecycle, RPC events, heartbeats.       |
| `gui/call/helper.ts`            | The helper's protocol over any transport.                                                  |
| `gui/call/messages.ts`          | Everything the call logic says, by key, with the English text.                             |
| `gui/plugin.toml`               | Desktop plugin manifest: the `process` and `server-rpc` capabilities.                      |
| `gui/init.ts`                   | Desktop plugin entry: services, slots, panel, commands, which session may call.            |
| `gui/host.ts`                   | How the desktop side reaches the server plugin and the helper process.                     |
| `gui/ui/`                       | The desktop call button, strip and transcript panel.                                       |
| `gui/page.ts`, `gui/ui/page.ts` | The settings page: what it holds and does, and its drawing.                                |
| `gui/locales/`                  | Desktop strings: en, zh, zht, de.                                                          |
| `gui/demo.ts`                   | Canned calls for looking at the desktop views (`--opencode-sayso-demo`).                   |
| `src/tui/index.ts`              | Terminal plugin: commands, keys, slots, starting calls.                                    |
| `src/tui/controller.ts`         | The terminal's adapter around the shared call logic.                                       |
| `src/tui/helper.ts`             | Finds the locally built helper and runs it as a child process.                             |
| `src/tui/ui.ts`                 | The status strip, transcript panel, aura view, footer badge and the frame clock.           |
| `src/tui/aura.ts`               | The aura renderer: RGBA frames from voice level and speaker.                               |
| `src/tui/surface.ts`            | Where frames are shown: kitty graphics, herdr's graphics API, or half-block text.          |
| `src/tui/herdr.ts`              | herdr's `pane.graphics.stream` client.                                                     |
| `native/src/main.rs`            | Helper entry and command loop.                                                             |
| `native/src/link.rs`            | The helper's end of the loopback audio link.                                               |
| `native/src/audio/`             | Devices (CPAL), resampling, echo cancellation and noise suppression (sonora).              |
| `native/src/duck.rs`            | Turning other apps' audio down during calls, per operating system.                         |
| `scripts/`                      | The headless end-to-end calls, the desktop app driver, and the README aura renderer.       |

## Life of a call

1. **Start.** `/voice` (or the key) runs `start()` in `src/tui/index.ts`. With no session open, it creates one and
   waits for its prompt to mount.
2. **Helper and call setup, together.** The controller spawns `opencode-sayso-host` and sends `start`, which opens the
   microphone and speaker. At the same time it calls the server plugin's `start` RPC.
   The server picks an xAI key, opens the realtime WebSocket to Grok, sends the session configuration and waits for
   Grok to confirm it. Then it opens the call's audio relay and returns the relay's URL and one-time token, and the
   call's `mode`.
3. **Connect.** The controller passes URL and token to the helper on stdin (`connect`). Audio flows: microphone frames
   go helper → relay → Grok, speech comes back the same way. With `duck` on, other apps' audio is turned down from here on.
4. **Talking and work.** See [Direct mode](#direct-mode) and [Conversation mode](#conversation-mode).
5. **End.** The user says so, runs `/voice`, or presses the key. The server closes the Grok connection and the relay
   and emits `state`; the controller closes the helper, which restores other apps' audio.

## Direct mode

```mermaid
flowchart LR
  relay["relay<br/>microphone, speaker"] <--> wire["Wire<br/>ears and mouth"]
  wire <-->|"speech, commits, transcripts<br/>force_message"| grok["Grok connection"]
  wire -->|"Hearing: began, partial, paused, heard"| direct["Direct"]
  direct -->|"Mouth: say, hush"| wire
  direct -->|"prompt, interrupt, permission reply"| sessions["Sessions"]
  sessions -.->|"events"| direct
  direct -->|"draft, task, transcript, control"| ui["Interface"]
  ui -->|"screen, draft"| direct
```

`Direct` (`src/server/direct.ts`) holds every rule and knows nothing of Grok: it is written against `Hearing` and
`Mouth` (`src/server/speech.ts`). `Wire` (`src/server/wire.ts`) is the one implementation of both, on the realtime
connection. Separate speech-to-text and text-to-speech endpoints could take its place without touching `Direct`.

Grok is configured with no turn detection, no tools, and an instruction to stay out of it, and is never sent
`response.create`. `gated` (`src/server/gate.ts`) runs the local engine's detector on the microphone and sends Grok
the user's speech alone: what `Vad` kept from just before it, then the speech as it comes, then, after `silence` and
`GATE.judged` of quiet, `input_audio_buffer.commit`. It reports the stretches to `Wire` as Grok would, so that
interruption needs no round trip. xAI bills a `server_vad` session for its duration and one with manual turns for the
audio sent and received. Without the detector (`detector: "loudness"`, or onnxruntime that does not load) Grok is
configured with `server_vad` and hears everything; what follows about Grok's own answers and about speech Grok does
not report is about such a call.

### The message

A stretch of speech runs from Grok's `speech_started` to its transcript. `Direct` joins stretches into one draft:

- Letting the held key go, the message waits while something said under it is still to be reported. The local engine
  has its open stretch ended at once (`Vad.end`, `LOCAL.cut` = 100 ms after the release, for sound still on the
  way), so only recognition is waited for, to its words, its failure or its time limit, and all of it is one message; words
  that cannot be had are said to be lost. With Grok it is told by loudness, at most 1 s. Recognition later than that can split a message.
- The service reports a stretch as over after `silence` (1 s) of quiet. From then the draft is held for `hold`
  (1.5 s). Speech in that time continues the same draft and the hold starts again when it stops. With the time the
  service takes to report, a pause of up to about 2.5 seconds stays inside one message. Both are plugin options.
  On the calls of 25 December the longest pauses inside one turn were 2.4 seconds: a hold of one second would have
  split two of twenty, this one none.
- The message goes when the hold is over and the words of every stretch are in. They are joined with a space, and
  stretches that are only sounds of thinking are left out. A transcript that ends in an ellipsis, which is how the
  service marks speech that broke off, is held for 6 seconds instead (`DIRECT.trailing`), then sent as it is.
- The words of a stretch come within two seconds. If they do not come within 8 (`DIRECT.words`), what had been made
  out of the stretch while it was said stands for it, so one stretch cannot hold back all that follows.
- Nothing is sent for silence or for fillers alone (`filler()` in `src/server/phrases.ts`).
- The interface is told every step as a `draft` event (`speaking`, `holding`, `parked`, `sent`, `dropped` with a
  reason), and can end the hold either way with the `draft` RPC: send now, or discard.

The message is sent with `ctx.session.prompt` and delivery `steer`, so it joins work under way. Its text is the
user's words alone. That it was spoken, that a word may be misheard, and that one paragraph beginning with 🔊 will be
read aloud rides in the message's metadata (`saySo.call.direct`) and is added for the model only, by the plugin's
`context` hook (`expand()` in `src/server/handoff.ts`). A typed message has no such metadata and is left alone.

### The session it goes to

The interface that started the call reports what it has on screen (`screen` RPC: a session, none, or a session on
another server). A draft goes to the session that was on screen when its first stretch began, dated by the position
Grok gives in the microphone stream, since Grok reports speech late.

- No session on screen: the draft is parked for 30 seconds (`DIRECT.parked`), the call says so, and the draft goes
  to the session that is opened. After that it is dropped, with a `draft` event that says why.
- A session on another server: not sent; said aloud and shown.
- A session in another directory of the same server is reached like any other: the plugin's session API and event
  stream are not bound to the directory the call started in (checked by `scripts/e2e-direct.ts`).
- A prompt the server refuses is said aloud and shown as dropped. Nothing is ever sent to another session instead.

### Fixed phrases

`command()` and `decision()` match a stretch's whole transcript, without punctuation and case, against short lists:
hang up, stop the session's work, mute, send now, withdraw; and for a permission question (local engine), once or
reject. Send now
by voice is in the code and is not advertised in the README or the interface, where the button and `/voice-send` do
it. Inside a longer stretch the same words are words. The Chinese phrases are given to the transcription as key terms. Hang up
sends what is waiting first. Withdraw with nothing waiting says so, or says that the last message has gone if one
went in the last 30 seconds.

### Permissions

Only the local engine takes a decision by voice: there this side asks the question and judges the words, and both
are the same engine. With Grok (`Mouth.local` unset) a `permission.asked` event is only said to be waiting on screen:
no question is open, nothing said answers it, and no code path replies. A call that changes to the local engine leaves
what was announced on screen.

On the local engine a `permission.asked` event of a session with an open voice task is put as a question that names
its session and what is asked for, bound to its request ID, one at a time. An answer counts only if its stretch began after the question
had been heard to the end. "Allow once" or "reject" is replied and confirmed in two words; anything else is not sent
to the session and the question is asked once more; after a second such answer the request is left to the screen.
Hang up, stop and mute still work while a question is open. The buttons stay.
The screen has to stay as it was from the start of the question to the start of the answer (`consent.ts`). Another
session, a new session's page or none disarms the question for good: it is not asked again, the screen decides it,
and what is said goes to the session on screen (a bare answer to the session that waits is dropped, as below). A question of another session, put while the user stays where he is,
is answered by voice as usual.

Where only the screen can decide (`screenOnly`, or Grok), a message for a session, begun while a request of that session waited, that is nothing but
a fixed answer (`decision`) is dropped (`draft` with reason `screen`); anything longer is sent.

### What is read aloud

One queue, one text at a time, never over the user's speech and not while a draft is waiting.

- The session's passage: every paragraph of a reply that begins with 🔊, and all of a marked quotation
  (`spokenPassage()`), read when that text part ends. If a run ends and none of its replies marked one, the first
  sentences of the last reply are read with their markdown removed: as many as fit in 200 characters, and at least one
  whole (`opening()`).
- A text over 400 characters is given to the voice piece by piece (`readable()`). What he says or presses ends the
  whole of it; a stretch that turns out to be a noise or someone else's lets it go on from the sentence it was at,
  twice at most.
- What he typed during the call: a `session.inbox.enqueued` item of type `user` without `saySo` metadata, once it is
  delivered (plugins and background results send `synthetic` items; a plugin that calls `session.prompt` cannot be told
  from him). When that run succeeds, its last reply is read, if no tool was called after it, the session is on screen or
  the one last spoken to, and it is no subagent's. A passage already read for a spoken message of the same run stands for
  both. Conversation mode does not do this.
- A permission question, a failed run, and the call's own few lines (`LINES` in `src/server/phrases.ts`).
- An answer from a session that is not on screen has its title in front. A question always has.
- When the user speaks, the reading stops and the rest is not said again.

### Ears and mouth on Grok's connection

Grok's model cannot be switched off. `create_response: false` is ignored: for every stretch of speech it takes in
(`input_audio_buffer.committed`), Grok creates a response of its own, at that moment or up to half a second later.
`Wire` deals with it by three rules.

- Sound is played only for a response that carries a text this side asked for, told by its response ID.
- The first response after a commit is Grok's own. It is sent `response.cancel` and nothing of it is played. A text
  is not asked for (`force_message`) while such a response is still due, for at most 2 seconds (`WIRE.answer`).
- Any other response is taken for the text only once its first words are how the text begins; its sound is held
  until then.

`response.cancel` with a `response_id` is accepted without an error, and mostly comes too late: on the test call
four of five of Grok's answers ran to their end, unheard. Their reported usage is zero.

A text is said with `conversation.item.create` and an item of type `force_message`; Grok speaks it word for word,
starting about 0.6 seconds later, and its transcript is the text. A text that does not start within 5 seconds is
asked for once more. A text stopped before any of it was heard is reported `lost` and queued again by `Direct`; one
stopped later is `cut` and is not repeated.

### Speech Grok does not report

Speech that Grok notices between taking a stretch in (`committed`) and starting its own answer to it is not reported
as it begins. On the test calls that moment was 2.1 to 3.5 seconds after the user's last word, which is when someone
who paused to think goes on. What was seen:

- A sentence begun 0.1 seconds before the commit and two seconds long: nothing while it was said. Its
  `speech_started`, from where it really began, came together with its `speech_stopped`, and its words were whole.
  Audio sent a second time 0.2 seconds after it had ended was taken for more of the same speech, and the words came
  twice.
- A lone "发送" in the same place, with a passage given to Grok to say a second and a half later: never reported.
- Speech noticed while the answer is in progress is reported when the answer ends, a fraction of a second late.

`rewind.ts` therefore listens to the microphone itself for that moment only, on the last 30 seconds of audio that
`tape.ts` keeps. Sound at speech level (`LEVEL`, for 160 ms or more, not while the call itself is speaking) that
begins between the end of the stretch Grok took in and the start of Grok's answer is reported to `Direct` at once as
a stretch that has begun, so the hold starts again and nothing is read over it. Then one of these happens:

| Grok                                                                                                                      | The plugin                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| reports the speech from where it began, at once or when it is over                                                        | Those are its words. Nothing is sent again.                                                                                                                     |
| reports it from more than 100 ms later than it began, allowing 250 ms of usual lateness                                   | The start was lost. Once the user has stopped, the whole of it is sent again; the words of the first hearing are withheld and those of the second stand for it. |
| reports nothing while the microphone has been quiet for 2 seconds, which is longer than it takes to report speech as over | The audio is sent again in one piece, with quiet of more than 600 ms cut down.                                                                                  |

Whatever happens, it is one stretch for `Direct`, begun when the microphone heard it begin: `tape.at()` places
audio that was sent again at the time it was captured, so the rules on when the user began to speak hold. If Grok
reports audio that was sent again as more of the speech before it, a text that is the same words twice is passed on
once. A stretch that is in no transcript 2.5 seconds after it was sent again is reported with `Hearing.gone`:
`Direct` leaves it out of the message, the strip shows it as not heard (`dropped`, reason `unheard`), and the call
says "刚才有一小段没听清，请再说一遍。" Sound at speech level never goes without a word, which also means that a
cough in that moment is answered with that line.

Not covered: speech begun while a passage is being read is not looked for here, since the microphone then also
carries the call's own voice; Grok reports such speech itself, and the reading stops. Whether Grok reports the first
kind of sentence without anything being sent again has been seen only with audio sent again, which is why the 2
seconds of quiet are waited for; the stand-in in `scripts/e2e-direct.ts --rehearse --lost` plays the live call's
order of events on that assumption, and `--deaf` plays the worst case, in which the user must be told.

### Read again

On a direct call the desktop app puts a speaker button under each answer of a local session that marks a passage, and
the same item in the message's menu (`gui/replay.ts`). The `replay` RPC carries only the message's ID: the server
takes the passage from the session (`replay.ts`), so it can read only what is still in the session's context, not
answers from before a compaction. The interface names an answer by its first message, so the passage is looked for up
to the next thing the user said. A replay stops what is being read and goes first; what was waiting still waits, a
permission question it cut short is asked again, and an answer it cut short is read after it unless it is part of what
was asked for. `replaying` events tell which answer is being read.

### A dropped connection

The call, its relay and its queue stay, and the connection is made again as in conversation mode. Stretches whose
words had arrived are sent at once. A stretch in flight is discarded, and the call says that it missed the last
sentence if anything of it had been made out or the user spoke while nobody listened. A passage that had not all
arrived is read again on the new connection; one that had goes on playing.

## Local engine

`connectLocal` (`src/server/local.ts`) is a second `Upstream`: it takes the messages `Wire` sends and reports the
events a Grok connection reports, so `Wire` and `Direct` are the same for both.

- **Turns.** `Vad` (`src/server/vad.ts`) makes stretches of what a detector says of each 32 ms of microphone audio
  (`src/server/detector.ts`). The detector is the Silero voice activity detector, a 2 MB network (`local/silero_vad.onnx`)
  run in the server by `onnxruntime-web` (WebAssembly) in under 0.5 ms a piece: it tells a voice from a noise of the same loudness
  and hears a quiet one. If it cannot be loaded, or fails, loudness against the noise floor stands in and a notice
  says so. 160 ms of speech begins a stretch, `silence` of quiet ends it, and 300 ms from before it go with it. A
  stretch longer than 20 s ends at the first pause of 250 ms, and at 28 s whatever goes on; no audio is left out
  between the two parts.
- **Its own voice.** The audio helper cancels the call's own voice, and what is left of it is still speech to any
  detector. `Upstream.audio(pcm, own)` says when the speaker sounds (and for 250 ms after). Speech that begins then
  is taken for the user only when 250 ms of it within 600 ms is louder than 0.01 of full scale and than 0.3 of how
  loud the user's own stretches have been, and it is taken from where it became that loud. The words of such a
  stretch are compared with the last two texts the call was given to say: when 0.6 of their pairs of words are in
  one of them (`echoes` in `local.ts`), they are reported as no words and a notice says what was left out. One word
  alone is never left out.
- **A short stop.** Under the call's own voice "停" or "stop" can be too short to be speech by that rule. A sound
  there that never became speech is written in the call log by its length and loudness. When 120 ms or more of it
  was loud, within 600 ms, it is taken down once it has been quiet for 300 ms, without stopping the reading, and acts
  only if all of it is a phrase that stops or hangs up and that phrase is not in the last texts the call was given to
  say. One is taken down at a time, others meanwhile are dropped, and it is given up when speech begins. Muted,
  nothing is taken; with only the user's voice, one too short to be judged is not acted on, and the call says so.
- **Words.** Each stretch goes to the recognizers as a WAV file (`Recognizer` in `src/server/recognize.ts`), the next
  of the `recognition` list standing in for one that fails or does not answer in its share
  of 7 seconds, which is less than `DIRECT.words`. When all have failed each is asked once more in the time left.
  A stretch that still cannot be taken down is reported as `user-unheard`: `Direct.gone` leaves it out, shows it as
  dropped and says "say it again", and the call goes on. As the call starts each recognizer is checked (Hex with half
  a second of silence, which also loads its model), while the text-to-speech service loads; one that cannot be used
  is left out for the call, and a notice names it. Transcripts are reported in the order the stretches were said.
  Credits and thanks that whisper writes for silence, and bracketed notes, count as no words from whisper only.
- **Reading.** `force_message` becomes one `POST /speak`; `response.cancel` aborts it, which stops the generation.
  The words are reported along with the sound at an assumed speaking rate, so what was heard of an interrupted text
  is an estimate.
- **No `committed`, no rewind.** No model here starts an answer to what was said, so `Wire` asks for a text at once
  and `rewind.ts` is not used.
- **Speakers.** A `Speaker` (`src/server/speak.ts`) is one entry of the `speech` list. `speakWith` asks them in order
  and gives each its share of 12 seconds for the first sound, which is less than `WIRE.stall`. One that fails before
  any sound is followed by the next and goes to the back of the line; one that fails after sound has gone out ends
  that passage (`CutShort`), so that nothing is read twice. Sound at another rate than 24 kHz is converted
  (`src/server/pcm.ts`).
- **The process.** `qwen` and `voice` entries of one model share one `local/tts_server.py` (`src/server/qwen.ts`), killed when the call
  closes; it also exits when its stdin closes, so it does not outlive the server.

**When it is used.** The engines are tried in the order of the `engines` list. `ConnectError.exhausted` marks a refusal
for want of an account or quota: the gateway's 503 "No available Grok accounts", a 402 or 429, or words about quota
or credits. 401 and 403 never do. After such a refusal, or with no key connected, the next engine takes the call, at
its start or when a dropped connection is made again. A speech output never ends the call: a text that
nothing can sound is `unread`, and is left on screen. When Grok has no quota or account and the local engine cannot take the
call either, the refusal is `unavailable` with `quota` (and `until`, from `Retry-After` or a reset time in the
refusal), or the running call ends with the code `noQuota` or `noQuotaUntil`. `quota` needs a refusal that says so (402, or
words of a used-up quota); any other, such as a gateway with no account free or a rate limit, is `unreachable`
(`noGrok`).

`type: "tts"` in the call log gives, for each text, how long its first sound took, how much sound there was and how
long it took to make; `type: "asr"` names the recognizer and its time for each stretch.

### Only my voice

`Ears` (`src/server/ears.ts`) keeps one vector of the user's voice and compares each stretch's with it. The vector is
made by `voice.ts` (filter banks in `fbank.ts`, CAM++ through ONNX). `connectLocal` asks it beside the recognizer, and
`gated` as it commits a turn to Grok (`type: "voice"` in the call log has each score), so it usually costs no time, and hands the judgement on with the words; a check still running `LOCAL.voice` (300 ms) after
the transcript is given up on and the words go through. The model is loaded as the call starts. `Direct` leaves a
stretch out when it is clearly another voice (`EARS`, by seconds of speech) and keeps its words to be sent on request
(`draft` with `keep`), to the screen on which the speech began. A stretch that cannot be judged is let through.

A stretch is another voice below 0.25 with 1 to 1.5 s of speech, and below 0.3 with more. Measured with a voice read
from the passage that mixes Chinese and English: of seven other speakers from real recordings 8 % of stretches passed
in the short band and 3-5 % above it, of 302 men in a public Mandarin corpus 4 % and 1-2 %. The enrolled user was held
back in 2 % of short stretches and no longer ones on the microphone read in with, in 0-16 % on other recordings, and
in none of 52 stretches of real calls (the lowest scored 0.55). A voice read in one language and then used in another
scores lower, so one read before the mixed passage is held back far more often and should be read in again; nothing
stored says which passage a voice was read from. Comparing each voice with a set of strangers' did not make one limit
equally safe across such voices.

With a voice enrolled, or one being saved (`Ears.guarded`, asked at each decision, so a running call follows
enrolment and removal), no permission is asked or answered by voice. A score over a whole stretch does not
show who said the yes: with another voice mixed over the user's, and every half-second window required to match as
well as the whole, "allow" from another voice still passed in 3-18 % of trials at equal loudness and 30-38 % when it was
10 dB quieter than the user's, while the user's own short answers were refused about 40 % of the time.

A reading to enrol from goes the way a call's audio does: the helper opens the microphone with the same echo
cancellation and noise suppression and connects to a relay (`mine` in the RPC, `gui/call/enrol.ts`). The sound is
dropped once the vector is made. The server takes the reading on before the microphone is opened, and refuses while a call is on in
any project (`callsIn`). Until the helper is connected, which may wait for the system's microphone prompt, the
interface asks whether the reading is still held and ends the helper when it is not. Only the user's "I have read it" saves one. At 25 seconds the microphone is closed and
the reading waits for that, for two minutes at most. Leaving the settings page, a call starting anywhere, a reload or an
error closes the microphone and discards it (`guard`, `stopReadings`), and a removal wins over a save still running.

Interrupting a reading is not checked: the check would make it slower.

## Conversation mode

1. **Talking.** Grok detects the end of the user's turn itself and answers. Transcripts reach the panel as RPC
   `transcript` events, each carrying the whole turn so far.
2. **Work.** Grok calls function tools, which `src/server/tools.ts` maps onto the bridge: `main_send` (queue or
   steer), `main_status`, `main_read`, `main_stop`, `main_permissions` and `end_call`. They
   exist only inside the call; nothing is registered in OpenCode. Task outcomes and permission requests in the coding
   session are passed to Grok as messages and spoken when the line is free.

The rest of this chapter, down to [Robustness](#robustness), describes conversation mode.

### Turn-taking

`Line` in `src/server/line.ts` decides when Grok is asked to speak. Grok answers the user's speech by itself; every
other reply (after a tool result, a task outcome, a permission request) has to be requested, and a request made at the
wrong moment is silently dropped or talks over the user.

The state is two small machines plus counters:

- `user`: `quiet` or `speaking`.
- `reply`: `idle`, `awaited` (the user's turn ended and Grok should answer by itself), `requested` (we asked) or
  `active` (Grok is producing one).
- Tools still running, and the time at which the speech already sent finishes playing.

The line is free when the user is quiet, no reply is in flight, no tool is running and at most a second of speech is
left to play. After every event one function, `settle()`, checks whether something is owed and the line is free, and
only then requests a reply.

What is owed is counted, not flagged. Each tool result and announcement gets a sequence number. A reply covers
everything Grok had received when the reply started. If that reply fails, or is interrupted before any of it was
heard, its coverage is withdrawn and the content is owed again. This is what keeps a result from being spoken twice
or lost when events collide.

Interruption: on Grok's `speech_started` the relay drops what the helper has not played, the active reply is marked
cut (its later audio and text are discarded) and Grok is told how much was heard (`conversation.item.truncate`), so
its memory matches the user's. A tool call that arrives on a cut reply is not carried out; Grok is told so and listens
to the user instead. A tool already running is stopped too if it has not acted yet: each acting tool calls `commit()`
immediately before the step that cannot be taken back (the prompt, the interrupt, the hang-up),
and `commit()` throws once the user has started speaking. Past that point the tool finishes and its result is reported
as what it is: done. A tool that runs out of time is stopped the same way, or reported as sent but unconfirmed.

One tool result is not answered: the confirmation `main_send` returns, when Grok has already said in the same reply
that it is passing the work on. A second acknowledgement would only delay the result.

A reply that does not start in time or fails is requested again, twice at most; after that the user is told to repeat
or call back. The wait for a requested reply (10 seconds) runs only while the user is quiet. A reply that has started
but produces no audio, text or tool call for 15 seconds is given up on: what was heard of it stands and is not
repeated, a reply that said nothing is requested again, and whatever still arrives from it is ignored. Silent context
(a note that the user answered a permission on screen, for example) never requests a reply.

#### Who may act

Everything the coding session writes ends up in Grok's context, so its text must not be able to make Grok act. Two
things keep it from that.

Replies carry where they come from. A reply descends from the user when it answers a turn in which they said words
(or a typed message), or when it follows the result of a tool called by such a reply. Only those replies may call a
tool that acts: `main_send`, `main_stop`, `end_call`. A reply requested only to pass on a
task outcome, a permission request or a note gets a refusal instead, and so does the reply to that refusal. The tools
that look (`main_status`, `main_read`, `main_permissions`) are always allowed. When the user speaks around the same
moment as a result arrives, the reply is theirs: Grok answers both, and may act. A sound that Grok transcribes to
nothing lends no authority; a tool call that arrives before the turn's transcript waits up to two seconds for it.

Session text is passed on as data. Task names, results, errors, permission details and everything `main_read` returns
are wrapped by `quote()` in `src/server/context.ts`: one line of JSON between `<data>` tags, with `<` escaped so the
quote cannot be closed from inside, and with our own markers (`[coding session]`, `[background]`, `[typed by the
user]`) rewritten so quoted text cannot pose as one. The prompt tells Grok what `<data>` means; the provenance check
holds if the model is talked round anyway.

#### Permissions

Nothing in conversation mode decides a permission request. The judging would be left to Grok's model, and what it
takes for a yes cannot be checked here. `main_permissions` only lists what is waiting, without request IDs, there is
no tool that replies, and the bridge never calls `permission.reply`. The voice says that a request is waiting on
screen, and it is allowed or rejected there.

### Known limits

From the review of the spoken-match work. They concern the conversation with Grok only; direct mode has no part of
`line.ts`.

- A request to look (`main_status`, `main_read`) made on a sentence whose transcript takes longer than two seconds
  leaves the reply that follows without the user's authority, so a `main_send` in it is refused as not asked for.
  The user has to say it again.
- A result whose reply had been made but not begun to play when the connection dropped is not owed again if the
  user speaks before a sound of it is heard on the new connection. It stays on screen.
- After a drop, what had arrived of a reply plays on and cannot be stopped by speaking until the new connection is
  up; and Grok is then told that all of it was played, also when the user cut it short. Direct mode stops such a
  passage at the first sound.
- A transcript for an item ID that already has one is dropped; turns that `wordsOf()` gathered from before the
  reply are not marked as taken, so a second `main_send` on the same chain may carry them again; and a reply that
  covers both a cancelled look and a result can be cut short by a later announcement.

## Robustness

- **Heartbeats.** The OpenCode server is shared by every window. The controller sends `alive` every 5 seconds; the
  server ends any call whose window has been quiet for 20 seconds, so a crashed or killed window never leaves a call
  running. The other way round, three heartbeats in a row that fail or go unanswered end the call in the window: the
  helper is closed, which releases the microphone and restores other apps' audio, and the user is told.
- **Takeover.** Starting a call while another is active ends the old one instead of refusing. The old window is told
  its call moved (`state` with the code `moved`), the new one that it replaced a call (`moved` in `start`'s answer).
- **A silent microphone.** The helper measures the microphone before noise suppression. When it stays at digital
  silence (a swing under about −76 dBFS) for five seconds while unmuted, the call says that no sound is arriving from
  the device and what to check; the notice goes away when sound arrives. Silence itself is still sent to Grok: it
  neither stalls the link nor ends a call.
- **Microphone access (macOS).** Before the microphone is opened the helper reports whether the system allows it for
  the responsible app. A refusal ends the start with a message that names the app, before Grok is called. When the
  system has to ask, the call waits for the answer and the device is opened again afterwards, because a device opened
  before the grant keeps delivering silence.
- **A dropped connection to Grok.** The service the call goes through closes connections now and then (1006, 1011).
  The server then keeps the call, with its ID, its relay, its helper and its watch on the coding session, and makes
  the connection again: the same key and voice, one attempt, at most three times in a call (`LIMITS.reconnects`). The
  new connection gets the call so far in its instructions, as quoted records, and is told first that the line
  dropped, so Grok says so. Nothing else is carried over. It has turn-taking of its own, so no reply on it descends
  from anything said before; the user is told again of the permission requests still waiting on screen; a tool call that was under way is not answered. Work already
  sent to the coding session goes on, and what the session has to say meanwhile is held (`HeldVoice`) and said on
  the new connection. Both interfaces get `link` events, show the call as connecting, and say why. An attempt that
  fails, or a drop after the last one, ends the call with the reason. A call that was hanging up just ends. That
  is conversation mode; a direct call is kept the same way and carries over what [its own section](#a-dropped-connection)
  says.
- **Settings.** `start` takes a speed (0.7 to 1.5) and a language (`auto` or a BCP-47 code), which is what the user
  speaks and only guides recognition: what is read is told from its text. The `settings` RPC
  changes them during a call (`Tuning`): the whole `session.update` is sent again with the new values, as
  `audio.output.speed` and `audio.input.transcription.language_hint`. The hint is left out for `auto`; nothing shows
  that leaving it out clears an earlier one, so that change answers `applied: false`. A connection made again is made
  with the values as they are then.
- **Polishing** (direct mode, off by default). When a message is ready, one model is asked
  once for a tidied version (`polish.ts`, `ctx.experimental.generate.text`): the `anthropic` provider's Claude Haiku
  with thinking off, or without it a Grok model of `xai` that does not reason; `polishModel` overrides. It waits at
  most 2 seconds, and goes under the user's words marked with the
  model's family. A reply that lost a negation the words had is dropped. Speaking on or withdrawing during the wait wins;
  Send now and hanging up send the words as they are. Without a usable model the `settings` RPC answers
  `applied: false` and a notice says why.
- **Other lost connections.** If the helper drops off the relay, the call ends with a message and both the connection
  and the relay are closed. If the helper process dies, the controller ends the call.
- **Stalls.** The connection to Grok is pinged every 10 seconds and given up on after 30 seconds without a pong or a
  message, which also bounds the microphone audio that can be waiting to leave. Speech for a helper that stopped
  reading is dropped past 8 MB; the helper itself keeps at most five minutes of speech and drops the oldest.
- **Lost event stream.** Task outcomes arrive on OpenCode's event stream. If it ends or fails, open tasks are reported
  once as lost, new tasks are refused, and the call hangs up once Grok has said so.
- **Continuity.** Plugin storage keeps `calls/<sessionID>` (the call count) and `turns/<sessionID>` (the last turns,
  given to Grok as background at the next call). `/voice-new` starts without them.

## The key

The server plugin reads the keys of OpenCode's `xai` integration and tries the active one first. A key the endpoint
turns away (401, 403, 404) is skipped for the next; the `connection` option pins one by label. The key is sent only in
the `Authorization` header of the realtime WebSocket. It is not in RPC payloads, the helper's arguments or stdin, the
call log, or error text. Every event from Grok is scrubbed as it is parsed: all candidate keys are removed from every
string in it before anything is read, so no transcript, tool argument, failure detail or trace line can carry one
further.

## The native helper

`opencode-sayso-host` exists because echo cancellation needs real-time audio threads, which a TypeScript plugin cannot
provide. It holds no credentials and reaches nothing but the relay on `127.0.0.1`.

### Protocol

Newline-delimited JSON on stdin and stdout (`native/src/protocol.rs`), protocol version 2.

| Commands (plugin → helper)                          | Events (helper → plugin)                                   |
| --------------------------------------------------- | ---------------------------------------------------------- |
| `start { input?, output?, duckOthers?, autoGain? }` | `ready { version, protocol }`                              |
| `connect { url, token }`                            | `audio { input, output }` (device names and formats)       |
| `mute { muted }`                                    | `connected`, `disconnected`                                |
| `devices`                                           | `levels` (speaker, microphone, raw `input`, and `silent`)  |
| `access`                                            | `access { microphone, app }` (allowed, denied, asking…)    |
| `close`                                             | `muted`, `devices`, `warning`, `error { fatal }`, `closed` |

`input` and `output` accept `{ "file": "path.wav" }` for headless testing, and `output` also accepts `"none"`.

The relay link carries PCM16 mono at 24 kHz as binary frames in both directions, and JSON text frames for control
(`{"type":"clear"}` drops queued speaker audio).

### Audio pipeline

```text
Capture:  device rate -> 48 kHz -> echo cancellation, noise suppression, high-pass filter (10 ms) -> 24 kHz PCM16 (20 ms) -> relay
Playback: relay (24 kHz PCM16) -> queue -> device rate -> speaker ring (kept about 100 ms full)
```

Automatic gain is added to the capture only for `autoGain`, the switch on the General page. It raises talk across the
room to the user's own level, so with it the server's levels for what counts as sound are higher (`levels` in
`unheard.ts`): 0.02 of full scale for speech the service does not report, 0.03 under the call's own voice, against
0.01 without.

The rendered speaker signal feeds back as the echo-cancellation reference, which is what makes speakers usable
without headphones. Echo cancellation runs only when microphone and speaker are both devices: a WAV file cannot hear
the speaker, and cancelling an echo that is not there thins out the user's speech while a reply plays.

Grok sends speech much faster than it plays, so a whole reply usually waits in the helper's queue. Only about 100 ms
of it sits in the speaker ring at any time, which is all an interruption has to throw away. A sample split across two
frames is carried over to the next frame on both sides of the link.

### Ducking

Off unless the terminal client's `duck` option is on; the desktop app never does it. With it on, other apps' audio is
lowered only while the call's audio runs: from `connect`, not while the system still asks for
the microphone and never for a call that is refused or fails to connect. It is restored when the helper is closed
and as soon as the audio link goes away.

| OS      | Method                                                                                                                                 |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | A voice-processing I/O unit with maximum "other audio" ducking, the mechanism FaceTime uses. It ducks audio from other processes only. |
| Windows | Every other app's audio session volume drops to 20%, like the Volume Mixer sliders.                                                    |
| Linux   | Every other PipeWire/PulseAudio playback stream drops to 20%, via `pactl`.                                                             |

On Windows and Linux, streams that start during the call are lowered too, and a stream is restored only if its volume
is still what the helper set.

## The terminal UI

The UI is built imperatively from OpenTUI renderables and redrawn by a frame clock (`Frames` in `src/tui/ui.ts`). Two
constraints drive this:

- **One runtime copy of OpenTUI.** OpenCode maps runtime packages such as `@opentui/core` to its own copies only for
  imports in the plugin's entry file. `tui.ts` imports the module and passes it in through `createTuiPlugin(core)`;
  every other file uses type-only imports and `core()` from `src/tui/core.ts`. Importing `@opentui/core` anywhere else
  would create renderables from a second copy that the host cannot draw.
- **No JSX.** For the same reason the UI does not use Solid; views are plain objects with `update(now)`,
  `animating(now)` and optional `interval()`, `suspend()` and `dispose()`.

The frame clock runs only while something animates, at the fastest interval any animating view asks for (33 ms for
the aura).

## The desktop app

The desktop app loads `gui/` (the package's `./gui-experimental` export) into its own plugin runtime, which reads
only that folder: TypeScript up to ES2021, no packages, files at most three folders deep. So the call logic both
interfaces need lives in `gui/call/` as plain TypeScript, and the terminal imports it from there. Nothing is bundled.
`CallCore` knows a call and nothing about either interface; it is given a `CallHost` (RPC, a helper, words, toasts,
timers). `src/tui/controller.ts` and `gui/host.ts` are the two hosts.

- **The helper is the app's child.** The window half starts `opencode-sayso-host` through the app's Process service, so
  macOS holds OpenCode responsible for the microphone, and the app ends the process when the window, the plugin or
  the app goes. The app cannot look for the helper, so the server plugin names its path in `status`; the desktop side
  refuses any other program name. The server never starts the helper.
- **The server plugin is unchanged in role.** The desktop side calls the same `sayso` RPC on the app's own server
  (`local`) and follows the same events. The key never leaves the server; the helper still gets only the relay's URL
  and one-time token.
- **Only local sessions.** The audio link is a loopback socket on the server's machine, so a session on another
  server cannot call. `callable()` in `gui/host.ts` decides, and says why.
- **One call per window, shown where it belongs.** The strip (`composer.before`) is the call's view and never covers
  the conversation; the transcript panel opens only on request. In a window narrower than 768 points, which has no side
  region, the transcript is a view of its own in the switcher. A direct call is not tied to the session it started
  in: the window reports the session on screen (`CallCore.screen`), and the strip shows the draft with Send now and
  Discard. In conversation mode the strip shrinks, in another session, to the call's session and a way back. What restarts a call, such as choosing another voice, restarts it in the call's own
  session (`CallCore.restart`), whichever session is on screen.
- **The toolbar button is re-added to change.** The app draws a composer's toolbar once; a signal redraws the strip
  but not the button. `init.ts` withdraws and re-adds the button's slot whenever it has to look different.
- **Endings.** `ctx.Disposing` (window closed, plugin disabled or reloaded, app quit) disposes the call. If the app
  goes faster than the stop request, the server still ends the call at once because the helper drops off the relay.

### The aura

`AuraCanvas` (`src/tui/aura.ts`) draws a ring woven from four translucent strands. Per frame it computes each strand's
radius, width and colour for 720 angle buckets, then shades only the pixels near the ring, so a 192 × 192 frame
takes about 2 ms. Your voice gives fine, quick ripples spinning one way in cyan; Grok gives broad, slow swells
spinning the other way in violet. The level driving it is smoothed with a 40 ms attack and 200 ms release.

`pickSurface` (`src/tui/surface.ts`) chooses how to show it:

| Surface  | When                                             | How                                                            |
| -------- | ------------------------------------------------ | -------------------------------------------------------------- |
| `herdr`  | `HERDR_ENV=1`, not inside tmux, screen or Zellij | RGBA frames over herdr's `pane.graphics.stream` socket, 30 fps |
| `kitty`  | The renderer reports kitty graphics              | Kitty graphics commands over an empty slot, 30 fps (see below) |
| `blocks` | Everywhere else                                  | Half-block characters, rendered at 3× and averaged down        |

The kitty surface (`src/tui/kitty.ts`) does not use OpenTUI's `ImageRenderable`, which clears the cells under an image
to the terminal's default background: with a translucent terminal, every late frame flashed a see-through square. It
reserves the cells with an empty box instead, so they keep the panel's background, and writes the kitty commands
through the renderer's output queue (`writeOut`, which OpenTUI uses for its own control sequences but does not type as
public).

Each frame is zlib-compressed RGBA, sent in chunks and placed at the slot's cell under the other of two alternating
image IDs; the previous image is deleted only after the new one is placed. (Retransmitting an ID would delete its
placements first, leaving the aura blank during a slow upload.) The cursor is saved and restored around each frame, all
inside one synchronized update, so it never visibly moves. Frames use the terminal's real cell size, capped at 65,000
pixels. The image is placed only once the slot's position has held for a frame, and deleted when the aura hides.
Without `writeOut`, the aura falls back to half-blocks.

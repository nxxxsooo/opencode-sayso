# Architecture

Say So has three parts: a server plugin, a terminal plugin, and a native audio helper. This guide explains
what each part owns, how a call flows through them, and the constraints that shaped the design.

The voice is only the user's input and the reading of the session's output: what they say goes to the session on
screen as they said it, and a passage of the session's answer is read back.

```mermaid
flowchart TB
  session["Coding session"]
  subgraph opencode["OpenCode server, one for all windows"]
    plugin["Server plugin (src/server)<br/>holds the keys, decides what is sent and read"]
  end
  subgraph window["One window"]
    ui["Interface (src/tui or gui)<br/>what is shown, what is asked"]
    helper["Audio helper (native)<br/>microphone, speaker"]
  end
  voice["Grok voice, or this computer's"]

  ui -- "rpc: sayso" --> plugin
  ui -- "stdio, a line of JSON at a time" --> helper
  helper -- "PCM16 at 24 kHz, loopback WebSocket" --- plugin
  plugin -- "speech in, speech out" --- voice
  plugin -- "your words" --> session
  session -. "what it does and answers" .-> plugin
```

## Where things are

| File                                           | What it holds                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `index.ts`                                     | What OpenCode loads into its server.                                                        |
| `tui.ts`                                       | What the terminal loads, and the one place OpenTUI is imported as code (see below).         |
| `src/shared/rpc.ts`                            | The `SaySo` RPC contract between the two plugins: methods, events and their schemas.        |
| `src/server/index.ts`                          | Server plugin: the call lifecycle, key selection, continuity between calls.                 |
| `src/server/realtime.ts`                       | The Grok wire contract: connecting, the session configuration, parsing events.              |
| `src/server/direct.ts`                         | The message and its hold, its session, fixed phrases, permission, reading.                  |
| `src/server/wire.ts`                           | Ears and mouth on the Grok connection, with Grok's own answers kept out.                    |
| `src/server/directcall.ts`                     | A call's wiring (relay, connection, reconnects, events to the interface).                   |
| `src/server/phrases.ts`                        | The fixed phrases, the sounds that are no message, the call's own lines.                    |
| `src/shared/entries.ts`                        | The three lists (engines, recognition, speech): their schema, names and first values.       |
| `src/server/lists.ts`                          | The lists as stored, and the keys their entries name.                                       |
| `src/server/kinds.ts`                          | What each kind of entry is made into.                                                       |
| `src/server/voices.ts`                         | The folder of voices: what is in it, its model, and moving `qwen` entries into it.          |
| `src/server/trial.ts`                          | Trying one entry, and playing a sentence with a speech output.                              |
| `src/server/local.ts`                          | The local engine, which stands in for the Grok connection.                                  |
| `src/server/ears.ts`                           | "Only my voice": the enrolled voice, and what each stretch is taken for.                    |
| `src/server/voice.ts`                          | The speaker vector of a stretch of speech.                                                  |
| `src/server/speak.ts`                          | Local engine: the speech outputs, tried in order.                                           |
| `src/server/vad.ts`                            | Local voice: where speech begins and ends in the microphone stream.                         |
| `src/server/detector.ts`                       | Local voice: whether a piece of audio is speech (Silero, or loudness).                      |
| `src/server/recognize.ts`                      | Local voice: the speech recognizers, tried in order.                                        |
| `local/`                                       | Local voice: the text-to-speech service ([its contract](../local/README.md)).               |
| `src/server/speech.ts`                         | The two small interfaces a call is written against: `Hearing` and `Mouth`.                  |
| `src/server/handoff.ts`                        | What the session's model is told beside a spoken message, and the passage it marks.         |
| `src/server/relay.ts`                          | The per-call loopback audio link to the helper.                                             |
| `src/server/activity.ts`                       | What a run is doing, by the tool it calls.                                                  |
| `src/server/clock.ts`                          | The clock and its timers, so tests can move time.                                           |
| `src/server/auth.ts`                           | Reads the keys of OpenCode's xAI integration.                                               |
| `src/server/log.ts`                            | What is kept on this machine of each call.                                                  |
| `gui/call/core.ts`                             | The call as both interfaces run it: how it starts, what arrives while it runs, how it ends. |
| `gui/call/types.ts`                            | A call's state, the server's methods and events, and what an interface provides.            |
| `gui/call/reports.ts`                          | What the server tells of a running call that only changes what is shown.                    |
| `gui/call/transcript.ts`                       | A call's entries: turns, messages and notices.                                              |
| `gui/call/watch.ts`                            | Heartbeats, a dead microphone, and what the strip says for a while.                         |
| `gui/call/stage.ts`                            | Whether the call is listening or speaking.                                                  |
| `gui/call/explain.ts`                          | Failures and refusals in words.                                                             |
| `gui/call/helper.ts`                           | The helper's protocol over any transport.                                                   |
| `gui/call/messages.ts`                         | Everything the call logic says, by key, with the English text.                              |
| `gui/plugin.toml`                              | Desktop plugin manifest: the `process`, `server-rpc` and `clipboard-read` capabilities.     |
| `gui/init.ts`                                  | Desktop plugin entry: services, slots, panel, commands, which session may call.             |
| `gui/host.ts`                                  | How the desktop side reaches the server plugin and the helper process.                      |
| `gui/ui/`                                      | The desktop call button, strip and transcript panel.                                        |
| `gui/page.ts`, `gui/ui/page.ts`                | The settings page: what it holds and does, and its drawing.                                 |
| `gui/locales/`                                 | Desktop strings: en, zh, zht, de.                                                           |
| `gui/demo.ts`                                  | Canned calls for looking at the desktop views (`--opencode-sayso-demo`).                    |
| `src/tui/plugin.ts`                            | Terminal plugin: puts the views in their places and ties the commands to the call.          |
| `src/tui/commands.ts`                          | The commands, their slash names and keys.                                                   |
| `src/tui/start.ts`                             | Starting a call from wherever the terminal is, and giving a start up.                       |
| `src/tui/controller.ts`                        | The terminal's adapter around the shared call logic.                                        |
| `src/tui/model.ts`                             | Carries the chosen model over to the session a call speaks to.                              |
| `src/tui/helper.ts`                            | Finds the audio helper and runs it as a child process.                                      |
| `src/tui/clock.ts`                             | The frame clock that redraws the views.                                                     |
| `src/tui/strip.ts`                             | The call strip and the footer badge.                                                        |
| `src/tui/panel.ts`                             | The transcript panel.                                                                       |
| `src/tui/words.ts`                             | The desktop's view of a call and its English words, for the terminal.                       |
| `src/tui/spans.ts`, `brand.ts`                 | Coloured text as plain data, and Say So's colours for dark and light themes.                |
| `src/tui/character.ts`                         | What the character is doing for a call, and its frames as plain data.                       |
| `src/tui/character-view.ts`                    | The character in the panel and the sidebar.                                                 |
| `src/tui/paint.ts`                             | Draws a frame: smooth shapes for images, pictures of their own for half-blocks.             |
| `src/tui/picture.ts`                           | Which way a picture reaches the screen: an image protocol, herdr, or half blocks.           |
| `src/tui/kitty-graphics.ts`, `herdr-stream.ts` | A picture over the kitty graphics protocol, and over herdr's `pane.graphics.stream`.        |
| `native/src/main.rs`                           | The helper as a program: its flags, and the loop that takes commands to the call.           |
| `native/src/call.rs`                           | The helper's call: its states and what each command does.                                   |
| `native/src/protocol.rs`                       | The lines on stdio: commands, events and their ids.                                         |
| `native/src/relay.rs`                          | The helper's end of the loopback audio link.                                                |
| `native/src/audio/pipeline/`                   | What is done to the sound: resampling, echo cancellation, noise suppression (sonora).       |
| `native/src/audio/pump.rs`                     | The thread that services the pipeline and reports levels.                                   |
| `native/src/audio/devices/`                    | The devices (CPAL), or WAV files in their place, and what their callbacks do.               |
| `scripts/`                                     | The headless end-to-end calls and the desktop app driver.                                   |

## Life of a call

1. **Start.** `/voice` (or the key) runs `start()` in `src/tui/start.ts`. With no session open, it creates one and
   waits for its prompt to mount.
2. **Helper and call setup, together.** The controller spawns `opencode-sayso-host` and sends `start`, which opens the
   microphone and speaker. At the same time it calls the server plugin's `start` RPC.
   The server picks an xAI key, opens the realtime WebSocket to Grok, sends the session configuration and waits for
   Grok to confirm it. Then it opens the call's audio relay and returns the relay's URL and one-time token.
3. **Connect.** The controller passes URL and token to the helper on stdin (`connect`). Audio flows: microphone frames
   go helper → relay → Grok, speech comes back the same way.
4. **Talking and work.** See [Words and reading](#words-and-reading).
5. **End.** The user says so, runs `/voice`, or presses the key. The server closes the Grok connection and the relay
   and emits `state`; the controller closes the helper.

## Words and reading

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

The message is sent with `ctx.session.prompt` and the delivery the interface reports with what is on screen
(`followUp`): `steer`, which joins work under way, or `queue`, which the session takes up once that work is over. An
idle session takes up either at once. Its text is the user's words alone. That it was spoken, that a word may be misheard, and that one paragraph beginning with 🔊 will be
read aloud rides in the message's metadata (`saySo.call.direct`) and is added for the model only, by the plugin's
`context` hook (`expand()` in `src/server/handoff.ts`). A typed message has no such metadata and is left alone.

The setting is the desktop app's "Follow-up behaviour". A plugin cannot read it: `Composer.Delivery()` shows it only
while the composer's session is working, and says `send` otherwise, and no signal tells of a change. `gui/init.ts`
looks on every change of the screen and twice a second during a call, keeps what it last saw in its `Store`, and
reports `steer` where it never saw any. After a change of the setting, a message that goes before a working session
has been on screen is delivered the old way. The terminal has no such setting and reports none, which is `steer`.

Each message of a call carries the call's mark and its own task ID in `saySo`, so it is known by the server's name for
it from `session.inbox.enqueued` on, which comes before anything else about it, however late `session.prompt` returns.

A queued message not yet taken up has joined nothing: the model is not told that it did, a permission request is not put
by voice for it, stopping the work leaves it queued, and so does a run that fails, unless that run began after the
message and had taken nothing in. Cancelling it or turning it to steer in the client is followed
(`session.inbox.cancelled`, `session.inbox.delivery.changed`). The server takes a queued message up within the same run,
so its delivery ends the turn before it: the messages of that turn are done and its answer is read then. A message queued
in an earlier call is unknown to the next one, which does not read its answer.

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
- The pieces of one text follow one another with no pause. Once all the sound of the piece being heard has arrived, the
  next is given to the voice (`Direct.prepare`); its sound goes to the speaker 0.3 s before the first ends
  (`WIRE.lead`). Only one is made ahead, and never a question, one of the call's own lines or a preview. It is what is
  heard, to the interface and to what is taken up again, only once the one before has ended. It is taken back
  (`Mouth.drop`) when he speaks or stops the reading, when something is to be said before it, and before the engine
  changes or the connection is made again. One already at the speaker then stays, unless all sound is stopped.
- What he typed during the call: a `session.inbox.enqueued` item of type `user` without `saySo` metadata, once it is
  delivered (plugins and background results send `synthetic` items; a plugin that calls `session.prompt` cannot be told
  from him). When that run succeeds, its last reply is read, if no tool was called after it, the session is on screen or
  the one last spoken to, and it is no subagent's. A passage already read for a spoken message of the same run stands for
  both.
- A permission question, a failed run, and the call's own few lines (`LINES` in `src/server/phrases.ts`).
- An answer from a session that is not on screen has its title in front. A question always has.
- When the user speaks, the reading stops and the rest is not said again, unless it is asked for
  ([Read again](#read-again)).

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
starting about 0.6 seconds later, and its transcript is the text. It speaks the texts it is given one after another,
also one it was told to stop, and the words of a response may come seconds after its sound. So every sign of any
response starts a text's wait over, and it is asked for once more only after 5 seconds of quiet (`WIRE.start`) with no
response that may be it; after 5 more it is given up. A response that may be it is waited for 25 seconds at most
(`WIRE.late`), a time that starts over while a response that was stopped is still being spoken. A text given up either
way is not tried again, so that the silence ends there. A text stopped before any of it was heard is reported `lost` and queued again by `Direct`; one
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

On a call the desktop app puts a speaker button under each answer of a local session that marks a passage, and
the same item in the message's menu (`gui/replay.ts`). The `replay` RPC carries only the message's ID: the server
takes the passage from the session (`replay.ts`), so it can read only what is still in the session's context, not
answers from before a compaction. The interface names an answer by its first message, so the passage is looked for up
to the next thing the user said. A replay stops what is being read and goes first; what was waiting still waits, a
permission question it cut short is asked again, and an answer it cut short is read after it unless it is part of what
was asked for. `replaying` events tell which answer is being read.

The play button and the copied text go through `read`, which carries places only: a passage and a stretch of it (a
sentence or a table row), with the revision of the answer they were taken from. `passages` tells the sections and,
asked with `copied`, the answers as written, so that the app matches the clipboard itself and never sends it.

The server owns the place a reading is at. `readingOf()` cuts an answer into pieces that do not go over from one
section (`sectionsOf()`) into the next, and names each piece's section; `position.ts` finds the sentence that was cut
and where previous and next lead. The interface sends `control` with an action and the reading's ID, nothing else of
the place. There is no pause in the audio helper: the speaker is cleared and the sound is asked for again.

- In a call (`Direct.control`) the pieces carry their track. A paused one is kept as a piece, the rest of its text and
  how long its section was heard, so that another voice can go on with it. While it holds, `pump` begins no other
  answer. A message of the user's or another replay releases the hold. `controls` events tell the interface which
  reading it can control. What the call read by itself has one section; next goes on with the answer it came from
  (`restOf()`).
- With no call (`Reader.control`) the helper is ended at a pause and a new link is made to go on. The speakers stay
  ready for 10 minutes (`LIMITS.readPaused`).

### A dropped connection

The call, its relay and its queue stay, and the connection is made again ([Robustness](#robustness)). Stretches whose
words had arrived are sent at once. A stretch in flight is discarded, and the call says that it missed the last
sentence if anything of it had been made out or the user spoke while nobody listened. A passage that had not all
arrived is read again on the new connection; one that had goes on playing. A piece made ahead whose sound is not at the
speaker yet is read again too.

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

### Reading with no call

`Reader` (`src/server/reader.ts`) reads over a link of its own, at most 30 seconds of sound ahead of what is heard. A
piece is made as soon as all the sound of the one before has arrived, one text at a time, as a local service takes them.
Grok's voice is asked for the next piece as the one before begins to sound.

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

On Grok calls the check has only been tested with stand-ins so far (2026-12-28). In the first real calls with it,
colleagues talking quietly never reached the speech detector, so nothing was judged; loud ones are still to be tried.
The `type: "voice"` scores of such a call, theirs and the user's, decide whether the limits hold there.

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

## Robustness

- **A window that is gone.** The server outlives every window, so a call needs a sign of its own that somebody still
  has it: `alive`, sent by the interface every 5 seconds. After 20 without one the server ends the call. The interface
  watches in turn: after three in a row that fail or get no answer it closes the helper, which frees the microphone,
  and says so.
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
  the connection again: the same key and voice, one attempt, at most three times in a call (`LIMITS.reconnects`).
  Nothing is carried over in Grok's context; [what the call keeps](#a-dropped-connection) is on this side. Both
  interfaces get `link` events, show the call as connecting, and say why. An attempt that fails, or a drop after the
  last one, ends the call with the reason. A call that was hanging up just ends.
- **Settings.** `start` takes a speed (0.7 to 1.5) and a language (`auto` or a BCP-47 code), which is what the user
  speaks and only guides recognition: what is read is told from its text. The `settings` RPC
  changes them during a call (`Tuning`): the whole `session.update` is sent again with the new values, as
  `audio.output.speed` and `audio.input.transcription.language_hint`. The hint is left out for `auto`; nothing shows
  that leaving it out clears an earlier one, so that change answers `applied: false`. A connection made again is made
  with the values as they are then.
- **Polishing** (off by default). When a message is ready, one model is asked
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
- **The count of calls.** Plugin storage keeps `calls/<sessionID>`, the number shown with a call.

## The key

The server plugin reads the keys of OpenCode's `xai` integration and tries the active one first. A key the endpoint
turns away (401, 403, 404) is skipped for the next; the `connection` option pins one by label. The key is sent only in
the `Authorization` header of the realtime WebSocket. It is not in RPC payloads, the helper's arguments or stdin, the
call log, or error text. Every event from Grok is scrubbed as it is parsed: all candidate keys are removed from every
string in it before anything is read, so no transcript, failure detail or trace line can carry one
further.

## The native helper

`opencode-sayso-host` exists because echo cancellation needs real-time audio threads, which a TypeScript plugin cannot
provide. It holds no credentials and reaches nothing but the relay on `127.0.0.1`.

### Protocol

Newline-delimited JSON on stdin and stdout (`native/src/protocol.rs`), protocol version 3. Every command carries an
`id`, and its answer, or the error in its place, carries the same one. What the helper reports by itself (`ready`,
`levels`, `released`, a device that failed, the link lost) has none. The plugin uses no helper that says another
version in `ready`: it says in the app's language to rebuild or reinstall, before the server is asked for a call.
The version goes up whenever either side would misread the other.

| Commands (plugin → helper)             | Answered by (helper → plugin)                                   |
| -------------------------------------- | --------------------------------------------------------------- |
| `start { input?, output?, autoGain? }` | `audio { input, output }`: device names and formats             |
| `connect { url, token }`               | `connected`                                                     |
| `mute { muted }`                       | `muted`                                                         |
| `deafen`                               | `deafened`                                                      |
| `hold`                                 | `released`, without an `id`, once the keys that are down are up |
| `devices`                              | `devices`                                                       |
| `access`                               | `access { microphone, app }` (allowed, denied, undetermined…)   |
| `close`                                | `closed`                                                        |

Besides these: `ready { version, protocol }`, `levels` (speaker, microphone, raw `input`, and `silent`),
`access { microphone: "asking" }` while the system asks, `disconnected`, `warning` and `error { message, fatal }`.
The helper's call (`native/src/call.rs`) goes idle → (asking →) open → connected → deafened.

For tests without devices either end can be a WAV file, `{ "file": "path.wav" }`; `output` can also be `"none"`.

The relay link carries PCM16 mono at 24 kHz as binary frames in both directions, and JSON text frames for control
(`{"type":"clear"}` drops queued speaker audio).

### Audio pipeline

```text
Microphone: device rate -> 48 kHz -> 10 ms blocks: echo, noise, high-pass (gain) -> 24 kHz -> 20 ms PCM16 -> relay
Speaker:    relay (24 kHz PCM16) -> backlog -> device rate -> speaker ring -> device
Reference:  what the device was given -> 48 kHz -> 10 ms blocks -> echo canceller
```

`audio/pipeline/` does all of this on whatever thread calls it and reads no clock: each service is handed the time,
so a test replays a call in a fraction of its length. `audio/pump.rs` is the thread that services it every 5 ms,
`relay.rs` the socket to the plugin, and `audio/devices/` the devices and the rings between.

A service does three things, in this order:

1. **Speaker** (`speaker.rs`). Speech waits at 24 kHz, at most five minutes of it; past that the oldest goes, and the
   user is told once. The speaker ring is topped up to 100 ms and speech is converted only as there is room. With
   nothing left waiting, nothing new for 40 ms and the ring down to 60 ms, the utterance is over: its end is pushed
   out of the resampler while it can still follow without a gap, and none of it is left for the next. At an
   interruption the backlog and what the resampler holds are dropped, the device is asked to empty the ring, and
   nothing is written until it has; a device that does not within a second ends the call. At most 64 messages from
   the plugin are taken at a time.
2. **Echo reference** (`canceller.rs`). What the device played goes to the canceller, which is what makes speakers
   usable without headphones. The speaker's level is measured here, where it is heard.
3. **Microphone** (`microphone.rs`). Each block is measured as the device gave it, and told silent when it swings by
   less than about -76 dBFS. It goes through the canceller with the delay of the speaker's side (what waits in the
   ring, and 20 ms, at most 500 ms). Muted, or not a number, it is sent as silence, so the stream goes on; a change
   of mute drops the frame half made. A relay that falls behind loses microphone audio rather than delaying it.

The reference and the microphone each go at most two blocks a service, so a backlog cannot hold up speech. Levels
are reported every 50 ms. A deafened call closes the microphone and goes on with the speaker.

Echo cancellation runs only when microphone and speaker are both devices: a WAV file cannot hear the speaker, and
cancelling an echo that is not there thins out the user's speech while a reply plays. Automatic gain is added only
for `autoGain`, the switch on the General page. It raises talk across the room to the user's own level, so with it
the server's levels for what counts as sound are higher (`levels` in `unheard.ts`): 0.02 of full scale for speech
the service does not report, 0.03 under the call's own voice, against 0.01 without.

Speech arrives much faster than it plays, so a whole reply usually waits in the backlog, and an interruption only has
the 100 ms in the ring to take back. A sample split across two frames is put together again on both sides of the
link.

`cargo test replay` compares every sample sent and played with what the helper did before this design
(`native/tests/golden/`), at speaker rates from 44.1 to 384 kHz.

### Audio devices

`audio/devices/` gives the pipeline its two ends: a microphone and a speaker, each with its name, rate and channel
count, and three rings of mono samples at those rates (two seconds of microphone, four of speech to play, one of what
was played).

- **What can be on either side.** The system's default device, at its own rate and channel count; a WAV file, mixed
  down to mono, for tests (a microphone file is followed by silence; a speaker file is 48 kHz mono); or nothing, which
  as a microphone is silence and as a speaker plays to nowhere. Files and nothing run at a device's pace, 10 ms at a
  time.
- **Opening.** The microphone first, then the speaker, each device on a thread of its own that holds its stream until
  it is closed. A device that is missing, has a sample format the helper does not take (32 and 64 bit float, 16 and 32
  bit signed, 8 and 16 bit unsigned are taken), or has not started within ten seconds fails the whole opening, and
  whatever had opened is closed again.
- **The callbacks** neither block nor, for any buffer up to a second long, allocate. The microphone's mixes its
  channels down to one and drops what the ring cannot take. The speaker's renders one channel and gives it to all.
- **Starting to play.** Nothing is played until 60 ms are waiting, or something has waited 100 ms: enough to ride out
  uneven delivery, without holding back a short reply. Running dry starts this over, with silence meanwhile. What the
  device was given, silence included, goes to the reference ring.
- **Interruption.** Asked to clear, the speaker's callback empties its ring before anything else and only then
  withdraws the request, which is the pipeline's sign that it may write again.
- **The speaker follows the system.** Where the platform moves a stream to a new default output, it does; the
  pipeline keeps its rate. A changed device is reported as a warning, any other stream error as an error that does not
  end the call; a ring running over or under is not reported.
- **So does the microphone** (`follow.rs`). On a thread of its own, twice a second, the default input is compared with
  the one that is open. One that differs is opened once it has stayed the default for a second, so that a burst of
  changes, as when headphones connect, ends on the last. A stream that is lost or has become invalid is opened again in
  the same way, without an error. The new one is opened before the old is closed: where it does not open, the old one
  stays, and it is tried again every three seconds. With no microphone delivering, the call's silent-microphone warning
  tells the user. The pipeline takes the new ring at its rate, the helper says `microphone` with its name, and the
  server is told on the audio link, so that it ends the stretch of speech under way and no voice is judged across two
  microphones. Muting, a held key, the echo canceller and the speaker go on. A WAV file, silence, and a call that has
  been deafened are not followed.
- **What that rests on.** macOS: CPAL reports a lost device or a changed rate, not a new default, so the comparison is
  what finds it. Windows: CPAL's default input is the system's virtual device, whose stream it reports invalid when the
  default changes, and the comparison finds it too. Linux: CPAL is used with ALSA, whose default is one name; a sound
  server (PipeWire, PulseAudio) moves the stream itself and the helper sees no change, and only a lost stream is opened
  again.
- **Closing.** A deafened call closes the microphone alone, and it is not opened again. Otherwise the microphone
  closes before the speaker.

## The terminal UI

The UI is built imperatively from OpenTUI renderables and redrawn by a frame clock (`Frames` in `src/tui/clock.ts`).
What it says of a call is the desktop app's: the strip is `stripView`, the transcript is `transcriptItems`, both from
`gui/ui/model.ts`, with the English strings of `gui/locales`. Two constraints shape the rest:

- **OpenTUI comes in through the entry file.** The host swaps its own `@opentui/core` in only where the plugin's
  entry file imports it; an import anywhere else loads a second copy, whose renderables the host cannot draw. So
  `tui.ts` imports it and hands it to `terminalPlugin`, and the rest of `src/tui` takes it from `core()`
  (`src/tui/core.ts`) and imports only its types.
- **No JSX.** For the same reason the UI does not use Solid; a view is a plain object with `update(now)`,
  `animating(now)` and optional `interval()` and `dispose()`.

With nothing moving there is no timer. While something is, it ticks as often as the most demanding of the moving
views asks, for most of them every 33 ms, and a picture that has not changed is not painted or sent again.

## The desktop app

The desktop app loads `gui/` (the package's `./gui-experimental` export) into its own plugin runtime, which reads
only that folder: TypeScript up to ES2021, no packages, files at most three folders deep. So the call logic both
interfaces need lives in `gui/call/` as plain TypeScript, and the terminal imports it from there. Nothing is bundled.
`CallCore` knows a call and nothing about either interface; it is given a `CallHost` (RPC, a helper, words, toasts,
timers). `src/tui/controller.ts` and `gui/host.ts` are the two hosts. The app's loader only takes the types off: a
class field declared without a value and named `set` or `get` becomes an accessor of the next one and the plugin does
not load, which `scripts/desktop-shots.ts` shows and `tsc` does not.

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
  region, the transcript is a view of its own in the switcher. A call is not tied to the session it started
  in: the window reports the session on screen (`CallCore.screen`), and the strip shows the draft with Send now and
  Discard. What restarts a call, such as choosing another voice, restarts it from the call's own session and place
  (`CallCore.restart`), whichever session is on screen.
- **The toolbar button is re-added to change.** The app draws a composer's toolbar once; a signal redraws the strip
  but not the button. `init.ts` withdraws and re-adds the button's slot whenever it has to look different,
  and leaves it out during a call or a meeting: the strip ends those.
- **Endings.** `ctx.Disposing` (window closed, plugin disabled or reloaded, app quit) disposes the call. If the app
  goes faster than the stop request, the server still ends the call at once because the helper drops off the relay.

### The character

`moodOf` (`src/tui/character.ts`) takes the call state to what the character does. It starts from the desktop strip's
`stripView` and `poseOf`, so both interfaces agree, and tells apart a few states more. A `Frame` is everything a
picture depends on: the mood, the loudness in six steps (40 ms attack, 200 ms release), the step of the mood's motion,
a blink and the theme's mode. A surface paints and sends a frame only when it or its place changed, so a picture
changes at most 12 times a second and hardly at all while nothing is said. A kitty or herdr image is also sent again
once a second, in case the terminal cleared it.

`paintImage` (`src/tui/paint.ts`) fills the brand's own shapes with soft edges; a 256 x 192 frame takes about 1 ms.
`paintPixels` draws on the half-block grid itself, 32 x 24, because the shapes scaled down that far lose the face.

A picture can reach the screen in three ways, and `chooseKind` (`src/tui/picture.ts`) takes the best the terminal
has:

| Surface  | Taken where                                       | The picture goes                                  |
| -------- | ------------------------------------------------- | ------------------------------------------------- |
| `herdr`  | inside herdr with no other multiplexer in between | to herdr's socket (`pane.graphics.stream`), as is |
| `kitty`  | the terminal says it takes kitty graphics         | into the renderer's output, compressed            |
| `blocks` | nothing else will do                              | into the cells as half blocks, two pixels each    |

For both image surfaces the layout holds an empty box of the picture's size, and the picture is laid over it once the
box has stayed where it is for a frame. OpenTUI's own `ImageRenderable` is not used for kitty: it clears the cells
under the image to the terminal's default background, which in a translucent terminal shows as a see-through square
whenever a frame is late. Instead `src/tui/kitty-graphics.ts` writes the protocol's commands through `writeOut`, the queue
OpenTUI sends its own control sequences through (not part of its public types; without it the half blocks are used).
OpenTUI 0.6 no longer has it, and with that OpenCode from 2.1 on: there a kitty terminal shows the half blocks.

Every picture is compressed RGBA sent in chunks, at the terminal's real cell size but no more than 65,000 pixels.
Sending under a number that is on screen would take that picture down first and leave a hole while the new one arrives,
so each layer alternates between two numbers and deletes the old one after the new one is placed. The move, the picture
and the removal are one synchronized update with the cursor saved around it.

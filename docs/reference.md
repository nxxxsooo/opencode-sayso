# Say So reference

Everything the [README](../README.md) leaves out: each option, engine and notice, and how it works.

## What you get

- **Your words, as you said them.** A pause to think does not split a sentence: a pause of up to about two
  seconds is part of it, and the message goes a little over two seconds after your last word. You see it on the
  strip until then.
- **Silence while it works.** You hear the passage the session writes for your ears, a permission question, or that
  something failed. Nothing else is spoken.
- **Interrupt.** Start talking and the reading stops. The rest is not repeated; it is on screen.
- **Approve by voice, on the local engine only.** A permission question names its session and is answered only by what
  you say after hearing it to the end: allow it this once, or reject it. Allowing something always stays on screen.
  With Grok the call only says who asks and for what kind of thing: you allow or reject it on screen.
- **Only your voice, if you like.** Read a few lines in once, and what is clearly someone else
  is not sent. Off until you do; see [Only my voice](#only-my-voice).
- **A few fixed phrases.** "Hang up", "stop", "mute" and "withdraw" act on the call when they are all you say.
- **Hands-free audio.** Echo cancellation and noise suppression run locally. Other apps keep playing at their own volume.
  Automatic gain, off unless switched on under **Settings → Say So → General**, makes a quiet voice louder, and voices
  near you with it; it applies from the next call.

## Connect Grok

There are three ways to Grok, and each needs a connection of your own in OpenCode's xAI integration. The key or sign-in
stays in OpenCode; the plugin stores only which connection to use, by its label, and a gateway's address.

In the desktop app, open the Grok engine under **Settings → Say So** (⋯, then Edit) and pick **How you connect**. The
page shows what that way needs, where the connection will be sent, and a **Connect xAI…** button that opens OpenCode's
dialog when nothing fitting is connected. Each connection is listed as a sign-in, an API key or an environment variable;
**Automatic** tries the one active in OpenCode first, then the others. The Grok recognizer of the local engine is set up
the same way. In the terminal, use `/connect` and the plugin options.

| Way                    | What you connect                                     | Address                     |
| ---------------------- | ---------------------------------------------------- | --------------------------- |
| Sign in with SuperGrok | xAI, then "SuperGrok Subscription"                   | none: xAI's own             |
| xAI API key            | xAI, then your key from console.x.ai                 | none: `https://api.x.ai/v1` |
| My own gateway         | xAI, then the gateway's key, with a label of its own | yours, ending in `/v1`      |

### A gateway and its key

The usual setup: a gateway holds your Grok subscription or key, and OpenCode has a key of the gateway. The gateway has
to pass on xAI's realtime WebSocket, `<baseURL>/realtime`. [Sub2API](https://github.com/Wei-Shaw/sub2api) does:

1. In Sub2API, add your Grok account, put it in a group of the Grok platform, and create an API key for that group.
2. In OpenCode, run `/connect`, choose xAI, and paste that key. Give it a label, such as `Gateway`.
3. Name the gateway in the plugin's options, with the address ending in `/v1`, and restart OpenCode:

```jsonc
{
  "plugins": [
    {
      "package": "opencode-sayso",
      "options": {
        "engines": [
          { "kind": "grok", "baseURL": "https://gateway.example.com/v1", "connection": "Gateway" },
          { "kind": "local" },
        ],
      },
    },
  ],
}
```

`connection` is the label from step 2. Without it every key of the xAI integration is tried, the active one first, and
each of them is sent to `baseURL`. In the desktop app the same is **My own gateway** under **Settings → Say So**; once
the lists are changed there, the options are no longer read.

If you also use OpenCode's own xAI models with that key, point them at the gateway too:

```jsonc
{ "providers": { "xai": { "settings": { "baseURL": "https://gateway.example.com/v1" } } } }
```

### An xAI key

Connect it with `/connect` and leave `baseURL` out: the plugin then calls `https://api.x.ai/v1`, and xAI charges by
use.

### A SuperGrok sign-in

Run `/connect`, choose xAI, then "SuperGrok Subscription", and leave `baseURL` out. OpenCode keeps the sign-in fresh. Its
token is sent to `https://api.x.ai` only, never to a `baseURL` elsewhere. Whether your plan includes realtime voice, and
how much, is for xAI to say. This way in is new and has not been through a real call yet.

ChatGPT sign-ins are not supported.

## Using it

1. Start a call with `/voice` or <kbd>ctrl</kbd>+<kbd>x</kbd> <kbd>v</kbd>. From a screen with no session, it makes
   one.
2. Talk. "Add a dark mode toggle to the settings page, then run the tests." The strip shows your words as they are
   taken down, then "Sending in a moment", then the message in the session.
3. Listen, or read. The session marks one short passage of its answer for your ears and that is read to you; if it
   marks none, the first sentences of the answer are.
4. Hang up by saying so, running `/voice` again, or pressing the key.
   The microphone closes at once. A passage being read is still read to its end (all of an answer you asked to hear
   with its play button), with a stop button on the strip; stop, hanging up again or a new call ends it there.

### What goes where

- A message goes to the session that was on screen when you began to speak. Switch sessions and the next thing you
  say goes to the new one; an answer from a session that is no longer on screen is read with its title in front.
- On a new session's page (desktop app), the first message makes the session, in that page's folder with the agent and
  model chosen there, and opens it; the call carries on in it. Opening the page or making a noise makes nothing. What
  you had typed there stays, unsent. If you send it while the session is being made, the app's session is the one:
  your words go there too. If no session can be made, your words wait on the strip with the reason. A page makes one
  session: speak on it again while it is still open and your words go to that session, and you are taken there.
- With no session on screen your words wait on the strip for 30 seconds, and the call says so. Open a session and
  they go to it; otherwise they are dropped, and the strip says that too.
- A session on another server cannot be reached by voice. The call says so and nothing is sent.
- While the session works, a spoken message follows the desktop app's **Follow-up behaviour** (Settings > General), as
  a typed one does: it steers the work, or waits its turn and shows as queued. The app shows a plugin this setting only
  while a session on screen is working, so after you change it, a message sent before then goes the old way. Until it
  has been seen once, and in the terminal, spoken messages steer.
- Not sent: silence, and speech that is only "嗯", "呃", "那个", "um", "uh" and the like. "好", "可以" and "继续" are
  messages.
- What you type during a call goes as typed, with nothing of the call. Its answer is read once, when the run is over:
  the passage marked 🔊 if the answer it ends with has one (nothing asks for one), else its opening. What is said between
  tool calls is not read. This is for the session on screen or the one you last spoke to, never a subagent's. A run that
  a background result or a plugin started is not read, nor is a message sent before the call began.

### Fixed phrases

A phrase counts only when it is everything you said in one breath. Inside a sentence the same words are just words.

| Say                                               | What happens                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| "挂断", "挂了", "结束通话", "hang up", "end call" | What is waiting is sent, then the call ends.                              |
| "停", "停下", "停止", "别做了", "stop"            | The session on screen stops its work.                                     |
| "静音", "mute"                                    | The microphone is muted. Only the button or the key unmutes it.           |
| "撤回", "算了", "不发了", "cancel", "never mind"  | What is waiting is dropped. A message that has gone cannot be taken back. |
| "允许", "允许一次", "可以", "yes", "allow"        | After a permission question (local engine): allow it this once.           |
| "拒绝", "不行", "不可以", "no", "reject"          | After a permission question (local engine): reject it.                    |

**Permission requests.** Only a call on the local engine can decide one by voice, because there this project's
own code asks the question and judges the words. Anything else said after such a question is no answer: it is not
sent, and the question is asked once more; after a second such answer the request is left to the screen. Words whose
beginning the call did not catch answer nothing. If the screen changes from the question's start to yours (another
session, a new session's page, none), the question is decided on screen only, even if you come back, and what you say
goes to the session you are looking at (a bare answer to the session that waits is not sent). With Grok, requests are decided
on screen only: the voice says that one is waiting, and nothing said allows or rejects it. Such words
are ordinary speech, sent to the session like any other.

A request is spoken of once it has waited a moment, so one the app approves by itself is not, and the reading stops
when the request is decided. Where only the screen decides, what is asked for is not read out: you hear which session
asks, and whether it wants to run a command, change a file, and so on.

The strip above the prompt says what the call is doing, in the desktop app's words: what you are saying, between
quotation marks, what the session is at, your level and the keys. The transcript panel opens with `/voice-panel`: every
message sent to your session and every passage read to you. It does not open by itself unless you set `panel`.

| Type             | Or press                                  | To                                      |
| ---------------- | ----------------------------------------- | --------------------------------------- |
| `/voice`         | <kbd>ctrl</kbd>+<kbd>x</kbd> <kbd>v</kbd> | call, or hang up                        |
| `/voice-mute`    | <kbd>ctrl</kbd>+<kbd>y</kbd>              | close your microphone, or open it again |
| `/voice-panel`   | <kbd>ctrl</kbd>+<kbd>s</kbd>              | open or close the list of what was said |
| `/voice-send`    |                                           | send your words without waiting         |
| `/voice-discard` |                                           | throw your words away unsent            |
| `/voice-stop`    |                                           | hang up (also `/hangup`)                |
| `/voice-pick`    |                                           | pick another voice                      |

### In the desktop app

Press the waveform button in the composer's toolbar, run `/voice`, or press <kbd>⌘</kbd><kbd>⌥</kbd><kbd>V</kbd>
(<kbd>ctrl</kbd>+<kbd>alt</kbd>+<kbd>V</kbd> elsewhere). The button is gone while the call is on: you hang up on the strip. A strip above the composer shows two characters talking to each
other: the assistant in orange and, facing it, you, in indigo (lime on a dark theme). Whoever speaks moves their mouth
with their own level, the assistant's looks about while the session works, and yours closes its eyes while you are
muted. Beside them is the text of the moment: what you are saying (the newest words stay in sight), the passage being read,
what the session is doing.
A state is written out only where the characters and buttons cannot tell it (connecting, a permission to answer, words held back, an
error and the like); otherwise it is the characters' tooltip. The buttons are icons: three dots, the microphone (mute)
and a red hang up, with previous, pause and next and a stop left of the microphone while something is being read. The three dots open a menu with
Read again, the voice panel, the transcript and the settings. While your words are on their way the strip has a raised
button that sends them now, with the seconds left on it where they are known, and one that discards them.
The transcript is a panel you open from that menu or with `/voice-panel`; it never opens by itself.

| Command           | Key                                              | What it does                             |
| ----------------- | ------------------------------------------------ | ---------------------------------------- |
| `/voice`          | <kbd>⌘</kbd><kbd>⌥</kbd><kbd>V</kbd>             | Start or end a call                      |
| `/voice-mute`     | <kbd>⌘</kbd><kbd>⌥</kbd><kbd>⇧</kbd><kbd>V</kbd> | Tap: mute or unmute. Hold: see below     |
| `/voice-panel`    |                                                  | Show or hide the transcript panel        |
| `/voice-send`     |                                                  | Send what you said now, without the wait |
| `/voice-discard`  |                                                  | Drop what you said instead of sending it |
| `/voice-pause`    | <kbd>⌘</kbd><kbd>⌥</kbd><kbd>K</kbd>             | Pause what is being read, or go on       |
| `/voice-previous` | <kbd>⌘</kbd><kbd>⌥</kbd><kbd>,</kbd>             | Previous section of the reading          |
| `/voice-next`     | <kbd>⌘</kbd><kbd>⌥</kbd><kbd>.</kbd>             | Next section of the reading              |
| `/voice-stop`     |                                                  | End the call                             |
| `/voice-pick`     |                                                  | Choose the voice (`/voice-pick eve`)     |

- **Play any answer** (desktop app). Every answer has a play button at the right end of the row under it, and the same
  in the message's menu, with a call on or without. (The app gives plugins no place in that row: the button is drawn
  onto it by spacing measured on OpenCode 2.6.7 and 2.7.0; a newer version gets the last of these, an older one has
  the button just under the row.)
  It reads the answer's prose, and tables row by row, and skips code blocks, diagrams and tool output. A file or a path
  in a sentence is said by its last part, an address by its site, and a long command as "the code". A paragraph marked
  🔊 is read
  once. With no call it is read by the engine a call would be on, without a microphone or recognition. With Grok that is the
  voice chosen on its card at the speed set, over xAI's text-to-speech (US$15 per million characters, so about two cents
  for a long answer); where Grok cannot be reached the local or system voice reads, and you are told. With the local
  engine it uses the speech list, and the speech service stops about a minute after the last reading. In a call it goes to the call's voice.
  An answer it cuts short is read after it. The same button, or the strip's stop, ends the playing; so does another
  button, starting a call, or speaking.
- **Start anywhere** (desktop app). Where there is a choice, the play button opens a menu: **Go on after the 🔊
  paragraph** where more follows it, **Play all**, then the answer's sections by their first words: its headings, and
  before them its paragraphs, a list or a table as one. A section is read from there to the end of the answer, or by
  itself under **Play one section only**. Where tool calls part an answer into passages, their sections are under
  them, and long menus are grouped. In the menu of one step of an answer, Play reads that step's passage.
- **Pause and move** (with a call on or without). While an answer is read or paused there are three buttons:
  previous section, pause or go on, next section; on the call strip, or with no call beside the answer's play button.
  The play button still stops.
  - Pause is silent at once, and going on starts with the sentence that was cut. In a call there is no time limit; with
    no call the voice is let go after 10 minutes, and going on asks for it again from that place.
  - Sections are those of the play button's menu. Previous goes to the start of the section, or within 3 seconds of its
    start to the one before. Next after the last section ends the reading. Next on a 🔊 paragraph the call read by
    itself goes on with the answer after it.
  - While a call's reading is paused, no other answer starts to be read; permission requests are still spoken. Your
    next message, or the play button of an answer, ends the hold.
  - A reading you spoke over or stopped can be gone on with the same way, until another is paused or stopped.
  - The terminal has `/voice-pause`, `/voice-previous` and `/voice-next` for a call's reading.
- **Read what you copied** (desktop app). The app tells a plugin nothing of the selected text, so copy it first:
  selecting it, or the app's **Quote** button, does not. Then
  choose **Read from the copied text on** or **Read only the copied text** in a message's menu, or press
  <kbd>⌘</kbd><kbd>⌥</kbd><kbd>S</kbd> (with <kbd>⇧</kbd> for that text alone). Whole sentences and table rows are
  read. The copied text is found in the clicked message first, else in the latest answer that has it. The clipboard is
  read only then; it is matched inside the app and not sent or logged. A selection dragged across a tool call also
  holds what the app showed of that call: it is then read from the first of its lines that an answer has to the last, a
  line counting from six Chinese characters or twelve letters and digits on. Only the answer's text is read, and text
  of which no answer has that much is refused. This needs the `clipboard-read` capability.
- **Hold the mute key to talk** (desktop app). Held, the microphone is the opposite of what it was, for as long as you
  hold: a muted call listens, an open one is muted. Held while muted, pauses do not end your message and anything being
  read stops; letting go mutes again and sends what you said as soon as it is written down. A press shorter than a
  third of a second is a tap, unless speech was already heard during it, and a tap never stops or restarts a reading. If the window loses focus, the
  key is held for 60 seconds or the audio helper fails while you hold it, the microphone ends up muted, and stays so
  until you open it. While a call is connecting, before the audio helper runs, the key does nothing.
  This needs no extra permission on macOS. On Linux the key only mutes and unmutes.
- **Muting keeps what you were saying.** Mute by a tap or the button with a message still in the making
  and it stays on the strip, with send and discard, and is not sent on its own until you unmute.
- **Push to talk** (desktop app, off until you switch it on under Settings > Say So > General). Every call starts
  muted and no sound goes out before that. Hold <kbd>Space</kbd> to speak and let go to send; tap it to keep the
  microphone open, tap again to mute. Space counts only where it cannot be typing:
  - It works after you click anywhere on the call strip, and as soon as you start a call, and it keeps working while
    answers arrive and are read. It also works when nothing in the window holds the keyboard, on a session's or a new
    session's page. On settings and other pages Space does not talk, so the microphone never opens out of sight.
  - It does not work while a text box has the cursor (there it types a space), nor after a click in the conversation,
    where the app uses Space itself and tells plugins nothing. The cursor returns to the message box when you switch
    tabs or send. Click the call strip again, or use the mute shortcut, which works everywhere.
  - A button of the app that has the keyboard is pressed by Space before a plugin sees the key.
  - On Linux a hold cannot be told from a tap: Space only opens and mutes.
- A call keeps running when you switch tabs, and follows you: what you say goes to the session on screen.
- One call runs at a time, across the desktop app and the terminal. Starting one ends the other, and both say so.
- Calls start only in sessions on this computer's own OpenCode server: the microphone, the speaker and the audio link
  are local. In a session on another server the button is off and says why.
- Closing the window, disabling the plugin or quitting the app ends the call.

The interface follows the app's language: English, 简体中文, 繁體中文 and Deutsch.

### Sitting in on a meeting

`/listen` (desktop app, a session on this computer's own server, Hex with Meetings on) sits in on a meeting in the
session on screen. Hex records and transcribes, short text cues come to the strip and the session, nothing is played,
and you go on typing and working in the session as usual, with its tools and permissions as they are. The words go to
the session's model. The first time on a computer a sheet explains this, with a sentence to say to the others; after
that it starts at once.

- A cue's request can run nothing. Only the turn that writes the minutes has the session's tools off, as it reads the
  transcript; they are back when it ends, whether or not it succeeded; should restoring them fail, the strip says so and the meeting stays unfinished until they are. A message sent during it is held and runs
  afterwards; until then it is not yet in the session, and it is lost if the app or the server is closed.
- A recording Hex is already making is taken up. While Hex records and nothing here listens, the strip offers to sit in;
  the cross turns that down for this recording. **Offer to sit in** under Settings > Say So > General turns the row off.
  Looking at Hex starts neither Hex nor a recording.
- Ending writes the minutes and stops the recording, also one that was taken up. Ended within 15 seconds and before any
  cue, the start is taken back: no minutes, and a recording that was already under way goes on.
- A button on the strip switches between a call and sitting in; during a call it is there only while Hex records a
  meeting, as switching does not begin one: `/listen` does. To a meeting, what the call still holds is sent and the
  call ends; reading stops, and an answer still being worked on goes on. To a call, the minutes are written first, then
  the call connects, also when they could not be written. In a narrow window the call has this under its three dots.

In the terminal the Say So character shows the state of a call: above the transcript, smaller at the top of the
sidebar, and, where neither of those is on screen, smallest at the start of the call strip. It is an image in
[herdr](https://github.com/herdrdev/herdr) and half-block characters everywhere else. The footer, and the strip beside another character, show its eyes on a small patch of orange. The colours
are Say So's own (`src/tui/brand.ts`), in a set for dark and one for light themes: lime for you (violet on a light
theme) and orange for what is read.

| State                            | The character                                                                         | Eyes      |
| -------------------------------- | ------------------------------------------------------------------------------------- | --------- |
| Connecting, or connecting again  | A dot travels along its mouth                                                         | `· `      |
| macOS asking for the microphone  | Wide eyes, a round mouth, a question mark                                             | `??`      |
| Listening                        | Head tilted, dots beside it                                                           | `••`      |
| Hearing you                      | Wider eyes, bars beside it that move with your voice                                  | `●●`      |
| A message waiting to be sent     | Looks right, three dots beside it                                                     | `››`      |
| The session or the voice at work | A raised eyebrow, looking about                                                       | `••` `˙˙` |
| Reading                          | Smiling eyes, a mouth and a hop that move with the sound, between two quotation marks | `^^`      |
| Muted                            | Eyes closed, a flat mouth                                                             | `--`      |
| Hanging up                       | Eyes closed, smiling                                                                  | `··`      |
| The call failed                  | Crossed eyes (in the panel and sidebar only)                                          | `××`      |

## Configuration

Every option is optional.

| Option        | Default                                                    | Description                                                                                                             |
| ------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `engines`     | Grok, then Local                                           | What a call is made on, first to last. See [Engines, recognition and speech](#engines-recognition-and-speech).          |
| `recognition` | Hex                                                        | What the local engine takes speech down with, first to last.                                                            |
| `speech`      | none                                                       | What the local engine reads with, first to last. It needs at least one.                                                 |
| `voices`      | `~/.config/opencode-sayso/voices`                          | Local engine: the [folder of voices](#the-folder-of-voices). `~` is your home folder.                                   |
| `voiceModel`  | the default model                                          | Local engine: a Qwen model folder to use in its place. See [The speech model](#the-speech-model).                       |
| `modelMirror` | `HF_ENDPOINT`, else huggingface.co                         | Where the default model is downloaded from, unless one is picked on the settings page.                                  |
| `detector`    | `"silero"`                                                 | What tells speech from other sound, the Silero detector or `"loudness"` alone. On Grok see below.                       |
| `silence`     | `1000`                                                     | Milliseconds of quiet after which a stretch of speech is taken as over.                                                 |
| `keyterms`    |                                                            | Words of your own, such as names, that Grok's transcription is to lean towards: up to 60, of 50 characters each.        |
| `hold`        | `1000`                                                     | Terminal: milliseconds a message then waits for you to go on. In the desktop app, "Wait for more" decides.              |
| `polishModel` | Claude Haiku, else a non-reasoning Grok                    | With polishing on: the model that tidies a message, as `"provider/id"` or `"provider/id#variant"`.                      |
| `keybinds`    | `{ toggle: "<leader>v", mute: "ctrl+y", panel: "ctrl+s" }` | Keys for `toggle`, `mute`, `panel`, `stop`, `voice`, `previous`, `pause` and `next`. A key, a list of keys, or `false`. |
| `panel`       | `false`                                                    | Open the transcript panel when a call starts, if the terminal is at least 140 columns wide.                             |
| `log`         | `true`                                                     | Keep a local log of each call and of each reading.                                                                      |
| `visual`      | automatic                                                  | Force the character's drawing method: `herdr` or `blocks`.                                                              |

On a Grok call the Silero detector decides what Grok is sent: the user's speech and nothing else, with
each turn ended on this computer, since Grok bills a connection that detects turns itself for as long as it is open.
With `detector` set to `"loudness"`, or where the detector cannot be loaded, Grok hears the whole call.

An option that is not known, or a value that is wrong, is named when a call is started, and no call is made until it
is right.

### Engines, recognition and speech

Three lists. `engines` is in the order of fallback: the next is used when one cannot be, or fails. Of `recognition`
and of `speech` one is in use, the first that is switched on. The three in the options are their **first values only**. The plugin stores the lists as soon as they
are changed in the app (on the settings page, or by picking a voice), and from then on uses what it has stored,
whatever the options say. "Use plugin options again" on the page, pressed twice, goes back to them.

In the desktop app, **Settings → Say So** (or "All settings" in the voice panel) has the three lists: add, edit and
remove entries, choose the recognizer and the voice, and switch off and reorder the engines. In a form, "Test" tries
an entry without making a sound and "Play" says a sentence on this computer's speaker.

The **voice panel** opens from the strip's "…" menu: the speed, the voices of
the engine in use as cards, and the way to all settings. A card chooses its voice; its play button says one sentence in
it without choosing it (not for Grok's, which would cost quota). A choice applies from the next sentence, during a call
too. In a call that is on Grok, a voice of this computer cannot be tried.

The Local engine shows **Ready** only when its recognizer can run and there is a voice to read with (the system voice
counts where it may stand in); otherwise its row says what is missing and what to do. A recognition server is not called
to find this out, so it counts as able until a call or "Test" says otherwise.

**Grok as the recognizer.** `recognition` also lists Grok, off until you choose it: Grok takes down what you say and
your local voice still reads. It is not the Grok engine. Each sentence, with your `keyterms`, is sent to xAI's
speech-to-text and uses Grok quota (xAI's list price is $0.10 an hour of audio), with the same connections as the engine.
When Grok cannot, the other recognizers take the same sentence, Hex first, you are told once, and Grok is tried again a
minute later. A gateway that refuses a form field sent twice gets no `keyterms`. With "only my voice" on, only a sentence judged to be yours is sent; any other stays on this computer.

**Changing the engine during a call.** Put another engine first, or switch off the one in use, and it takes over the
call between two things said: nothing is sent twice, a muted microphone stays muted, and an open permission request
is put again, never taken as approved. The strip says that it is switching. If the new engine cannot be reached the
call stays on the old one and says so.

Where the chosen voice gives no sound, the macOS system voice reads instead, and you are told once in the call. After
two texts in a row it reads until the call ends. No other voice of the list steps in. "Use the system voice when a voice
fails" on the reading-aloud tab turns this off: the answer then stays on screen. A server that asks for a key, which may
be paid for, is called only when you press one of them. The terminal has no such page: there, the options are used
until something is stored.

Every entry has a `kind`, and may have a `name` (shown on the strip and in messages) and `"enabled": false` to keep it
without using it.

| List          | Kind         | Parameters                                                                                                                                               |
| ------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engines`     | `grok`       | `voice` (`"claudia"`), `fallbackVoice` (`"eve"`), `connection` (label of the xAI connection), `baseURL` (`https://api.x.ai/v1`), `model`                 |
| `engines`     | `local`      | none: it listens with `recognition` and reads with `speech`                                                                                              |
| `recognition` | `hex`        | `program`, when `hex` is not on the PATH or in Homebrew's folder                                                                                         |
| `recognition` | `grok`       | none; optionally `connection` and `baseURL`, as for the engine                                                                                           |
| `recognition` | `whisper`    | `url`, the inference address of a whisper.cpp server                                                                                                     |
| `recognition` | `openai`     | `url` (ending in `/v1`), `model`, and a key if the server wants one                                                                                      |
| `speech`      | `qwen`       | `model` (folder), `refAudio` (WAV), `refText` (file of what is said in it), `python` (`local/.venv/bin/python`): the service in `local/`, run for a call |
| `speech`      | `voice`      | `file`, the name of a voice in the [folder of voices](#the-folder-of-voices); such entries are made by themselves                                        |
| `speech`      | `speaker`    | `speaker`, a speaker of a trained model; such entries are made by themselves                                                                             |
| `speech`      | `remote`     | `url` of the same service [running elsewhere](../local/README.md), or of one that keeps its contract; `voice`, when it has several                       |
| `speech`      | `openai`     | `url` (ending in `/v1`), `model`, `voice`, and a key if the server wants one                                                                             |
| `speech`      | `elevenlabs` | `voice` (a voice id), and a key; `model` (`eleven_flash_v2_5`) and `speed` (0.7 to 1.2). Paid by the character; a test reads only                        |

A key is never written in an entry. It comes from `connection` (the label of a connection in `/connect`, of the
integration `integration`, `"openai"` by default) or from `keyEnv`, the name of an environment variable of the server.

A call asks the Grok engine first and goes on to the next one only when Grok has no quota or account to serve it, or no key
is connected; a key that is turned away is reported as it is. Put `local` first to call on your own computer by
choice.

## What runs where

```mermaid
flowchart TB
  you((You)) <-->|microphone, speaker| host["opencode-sayso-host<br/>Rust: devices, echo cancellation"]
  host <-->|"PCM over a loopback WebSocket"| server["Server plugin<br/>key, relay, turn-taking"]
  tui["Terminal plugin<br/>character, transcript, keys"] <-->|stdio JSON| host
  tui <-->|RPC| server
  server <-->|"realtime WebSocket"| grok["Grok voice"]
  server -->|"your words, stop, permissions"| main["Your OpenCode session"]
  main -.->|"its answer, permission requests"| server
```

- **The server plugin** holds the key or sign-in for Grok and the connection to Grok. It joins what you say into a message, sends it
  to the session on screen, and gives the session's passage to Grok to say word for word. No tool is added to
  OpenCode. The message in the session is your words alone; that it was spoken, and that one passage is read aloud,
  is told to the model beside it and is not shown.
- **opencode-sayso-host** is a small native program that owns the audio devices, echo cancellation and noise suppression.
  It exchanges raw audio with the plugin over a WebSocket on `127.0.0.1` that accepts one client with a one-time
  token. It never sees the key.
- **Your session** does the work, exactly as if you had typed the request.

### What it costs, and what Grok's model still does

The call runs on Grok's realtime connection, which is sent your speech and nothing else: the silence of a call costs
nothing. Where the speech detector cannot be used, the connection hears everything and is charged for as long as it is
open, and Grok's model cannot be switched off: for every stretch of speech it takes in, Grok starts an answer of its
own. The plugin tells it to stop and never plays a sound of it; on a test call four
of five such answers ran to their end unheard all the same. Whether they are charged is for the service to say: the
usage they report is zero.

One consequence is handled there. Grok starts its own answer two to three and a half seconds after your last word, and it
does not report speech that begins just then. The plugin hears that on the microphone itself, holds the message and
takes Grok's words for it when they come, which is when you have finished the sentence; if none come it sends the
audio again; and if a bit is in no transcript after all, it tells you so by voice and on the strip, so you can say
it again. A cough in that moment gets the same line.

### Local engine

A call can do without Grok. Speech is told from other sound and cut into sentences on your computer (the
Silero voice activity detector), taken down by the recognizer in use, and the answers are read by the voice in use. The rest of the call is the same: the message, the fixed phrases,
permissions, interrupting.

#### The speech model

Local reading aloud needs a Mac with Apple silicon; it holds about 5 GB of memory while a call runs. Other systems
can still read through a `remote`, `openai` or `elevenlabs` entry.

In the desktop app, **Settings → Say So → Speech** has two parts: **Model**, one of which you pick, and **Voices**,
those of that model. A model with a recording to read from is a **Base** model; a trained **CustomVoice** model brings
its own voices. Speech servers and ElevenLabs are models there too. Picking a model takes the voice you last used with it.

**Add model** downloads the default model, takes the folder of one Qwen3-TTS or Drama 3 model (or one that holds just
that), or adds a server or ElevenLabs.
There is one Base and one trained model at a time: adding another asks before it takes the place of the one there. The
"…" on a model shows its folder, or removes a model you added (the folder stays).

It works with Qwen3-TTS and Fish Audio Drama 3 models. The default, `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit`, is an 8-bit MLX
conversion by mlx-community of Qwen's own model. "Download" fetches it at a fixed revision (about 3.1 GB), after
installing the Python environment that runs it (`uv sync` of `local/`, about 600 MB from PyPI). Nothing is downloaded
until you press it. [uv](https://docs.astral.sh/uv/) has to be there first (`brew install uv`): the plugin installs no
system tool.

- **Download from**: Hugging Face, ModelScope (the same files, served in China) or the address of a mirror laid out as
  Hugging Face is. What is picked here comes before the `modelMirror` option, which comes before `HF_ENDPOINT`. With
  none of them, Hugging Face is used, and ModelScope once if Hugging Face cannot be reached; a source you chose is never
  changed for you. Every file is checked against its SHA-256, so a source that sends anything else is refused.
- **Proxy**: downloads use `HTTPS_PROXY`/`HTTP_PROXY`, and where neither is set, the proxy set in macOS (a PAC address
  or a SOCKS-only setup is not read).
- **Save to**: `~/.local/share/opencode-sayso/models`, or a folder you pick. A download that was begun goes on there.
  Once the model is there the choice is no longer offered and the model stays put; if you move its folder yourself,
  add the folder that now holds it.
- It gives up after 15 seconds without data and goes on from there at the next try; a call never waits for it.
- A copy of that revision in a Hugging Face cache (`HF_HUB_CACHE`, `HF_HOME` or `~/.cache/huggingface`) is used where
  it lies.

A [Drama 3](https://huggingface.co/fishaudio/drama-3) folder in MLX form takes the Base model's place and reads your
recordings. Compared with Qwen3-TTS:

- The 8-bit conversion is about 42 GB on disk and holds about 45 GB of memory, so it needs a Mac with 64 GB or more. On
  an M3 Max it makes sound faster than it plays.
- A voice reads well only in the language of its recording.
- It has no trained speakers, and takes no speakers of a Qwen3-TTS CustomVoice model.
- It is not downloaded by the plugin.
- Text in square brackets may be taken as a direction on how to read, not read out.
- Its [licence](https://huggingface.co/fishaudio/drama-3) allows research and non-commercial use, and commercial use
  while yearly revenue is under USD 500,000; it does not allow offering it to others as a speech service. Built with
  Fish Audio.

A Base model has no voice of its own. **Add voice** takes a WAV recording of 3 to 30 seconds and the words said in it,
and puts both into the folder of voices. The voice is named after the file; pick its card to use it.

A `qwen` entry can also name every path itself:

```jsonc
{
  "package": "opencode-sayso",
  "options": {
    "engines": [{ "kind": "grok", "voice": "claudia" }, { "kind": "local" }],
    "recognition": [{ "kind": "hex" }, { "kind": "whisper", "url": "http://192.168.1.10:8177/inference" }],
    "speech": [
      {
        "kind": "qwen",
        "name": "My voice",
        "model": "/absolute/path/to/snapshot",
        "refAudio": "/absolute/path/to/reference.wav",
        "refText": "/absolute/path/to/reference.txt",
      },
    ],
  },
}
```

#### The folder of voices

Rather than naming full paths for every voice, put each in the folder `~/.config/opencode-sayso/voices` (made the first
time it is looked at; the `voices` option names another) as two files of one name:

```
小雨.wav    a recording of the voice, 3 to 30 seconds
小雨.txt    what is said in it
```

The file name, in any script, is the voice's name. The voices are read with [the speech model](#the-speech-model); where
you chose or named none and a `qwen` entry names one, that is taken, and remembered when the entry is gone. So is its
`python`.

A voice that is found joins the end of the `speech` list **switched off**, so that adding a file never changes what you
hear: switch it on in the settings. Its place, switch and shown name are kept by the file's name. The folder is looked
at when the settings page opens and at the start of a call. A voice that lacks one of its two files, or whose recording
cannot be used, says why; one whose files were removed says so and is passed over on calls. All voices that are on
share one process, which loads the model once; it is ready as soon as the first of them is, and reads each of the
others when it is first asked for, so that one that is broken affects no other. A change of voice takes effect with the next
sentence.

On the settings page, **Add voice** shows the folder, with a button that opens it.

To move the recordings of your `qwen` entries into the folder, from a checkout and with OpenCode running:

```sh
bun scripts/move-voices.ts --dry-run   # only says what would be done
bun scripts/move-voices.ts
```

It copies them (the sources stay) and puts each voice in the place of its entry, with its switch, its name and, where
it is not the one the other voices share, its model. It prints the list before and after, and keeps the lists as they
were in a `lists-before-move-….json` in the folder.

Nothing here needs the computer that makes the call to be a Mac: recognition and speech can both be services on
another machine of your network (`whisper` or `openai`, and `remote` or `openai`).

With the default order a call uses Grok and changes to the local engine when the gateway has no Grok account free or
the quota or credits are used up, at the start or in the middle of a call, where a reconnect goes down the engines in
their order. A passage that was sounding as another voice took over is left on screen, and what you said during the change is not taken down: you are told, aloud and on the strip, to say the last
bit again. The strip says why for a few seconds,
then shows the engine and voice in use; the reason stays in the line's tooltip and on the settings page.

Only a call with nothing of `recognition` does not start. With nothing of `speech` and no system voice it starts, listens and sends, and
says that answers are not read aloud. During a call, a stretch that the recognizer cannot take down is tried
once more, then left out of the message, and you are told to say it again. A voice that gives no sound for a passage
is stood in for by the system voice; one that breaks off midway is not, so that nothing is read twice. A permission
question that broke off is asked again in full, and only what you say after hearing it can answer it. With the system
voice off, or where there is none, the call goes on: the answer stays on screen, the strip says that reading aloud is not available, a permission question is decided on screen, and
the next answer is tried again. These notices show on the strip for a few seconds and stay in the transcript. They, and
the ones for a call that cannot start or ends because Grok cannot take it and the local engine cannot either (the quota
is called used up only when the refusal says so, with the time it returns where given), are in the app's language; the technical reason is in the call log. The voice setting does not apply to the local engine; the speed setting
does, by stretching the sound without changing its pitch.

### Only my voice

In the desktop app, under **Settings → Say So → General**, switch it on and read a short passage aloud once, with the
microphone you call with. While you read, the card shows only the passage, the seconds left and the buttons. Whoever
speaks Chinese gets a passage that mixes Chinese and English; otherwise it is English, or German. It works on
both engines. The recording stops after 25 seconds and asks whether to keep it; nothing is saved until you say
so, and leaving the page or starting a call discards it.

The switch then turns the check off and on again, keeping your voice, and it takes effect in a call that is running.
While it is off nothing is judged, no model is loaded and permissions go by voice as usual. The row's menu reads your
voice in again, removes it, or tries it: say a sentence and the page tells you whether it sounded like you.

- What is clearly someone else is not sent. The strip shows it for a few seconds with a button that sends it after
  all, and the transcript keeps that button for the rest of the call (the terminal only shows the words). The bar is set by how much speech there is: under a second is let through, and so is anything in
  doubt. Your own words are held back now and then, mostly in short stretches.
- Permissions are decided on screen only. Voice is not proof enough: in tests, another person saying "allow" while
  you were talking passed the check about one time in three even when they
  were quieter than you. So no permission question
  is asked or answered by voice while this is on. A bare "允许", "拒绝", "可以" and the like, said while a request
  waits, is not sent to the session either (the same with Grok, and when the question could not be read aloud); anything longer goes as usual.
- A voice cannot be read in while a call is on, in any project, and a call that starts discards the reading.
- It does not take another voice out of a sentence you are saying, and it does not stop another voice from
  interrupting a reading.
- What is kept is a vector describing your voice, in `voice.json` beside the call logs, readable by you alone, and
  no recording, and it is uploaded nowhere. Remove it from the row's menu. The first reading downloads a 27 MB speaker model (CAM++, 3D-Speaker,
  Apache-2.0); the page shows how far it is, gives up after 15 seconds without data and goes on from there on the
  next try. A call never waits for it: what is said meanwhile goes through unchecked.

**With loudspeakers.** The call's own voice comes back through the microphone. The helper cancels most of it. What
is left cannot stop a reading unless it is as clear as a voice in the room for a quarter of a second, and words that
are what the call was just saying are never sent as yours: a notice says they were left out. Headphones avoid all of
it.

The [architecture guide](architecture.md) covers each part, and the [development guide](development.md)
covers testing a call without a microphone.

## Privacy

- On the Grok engine, audio goes from your computer to the endpoint in `baseURL` over an encrypted WebSocket, and from
  there to xAI.
- On the local engine, audio and text go only to what `recognition` and `speech` name, over the addresses you give
  (plain HTTP for an `http://` one). With `hex` and `qwen` alone, neither leaves your computer. With `grok` as the
  recognizer, your speech goes to xAI.
- The key or sign-in token stays in the OpenCode server. It is not passed to the terminal or the helper, and is removed from error
  text and logs.
- Each call, and each reading with no call, writes a local log of transcripts and events to `~/.local/state/opencode-sayso/calls/`
  (`$XDG_STATE_HOME` if set), readable by you alone. Set `"log": false` to turn it off. Words left out as someone
  else's are in it too.
- "Only my voice" compares on your computer and keeps no sound. On the Grok engine the sound of others still goes to
  Grok to be taken down; what is held back is their words, from the session.

## Troubleshooting

| Symptom                                                       | Fix                                                                                                      |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| "There is no audio helper for …"                              | Install again with optional dependencies. In a checkout, run `bun run build:native`.                     |
| "Grok needs an API key for the xAI integration …"             | See [Connect Grok](#connect-grok).                                                                       |
| "Say So has nothing to reach Grok with"                       | Set up one of the three ways in [Connect Grok](#connect-grok).                                           |
| "A Grok sign-in works only with xAI's own endpoint"           | Use the gateway's key, or sign in with SuperGrok and give no address.                                    |
| "Grok rejected the key or sign-in (401)" with a gateway's key | Set the engine's `baseURL` to the gateway: without it the key goes to xAI.                               |
| The endpoint refuses the key (401, 403, 404)                  | Use a key the endpoint serves realtime voice for; the Grok engine's `connection` picks one by its label. |
| Grok can't hear you (macOS)                                   | Allow microphone access for your terminal in System Settings → Privacy & Security → Microphone.          |
| "The connection to Grok dropped … Connecting to Grok…"        | The service closed the connection. The call reconnects by itself; repeat what you said last.             |
| "No sound is arriving from …"                                 | The microphone delivers silence: switch it on, unmute it, or pick another input in the system.           |
| "Microphone access is turned off for …"                       | Allow it for the named app in System Settings → Privacy & Security → Microphone, then call.              |
| A different voice answers, with a notice                      | Grok does not offer the configured voice; the fallback is in use.                                        |
| A sentence is sent in two parts                               | You paused for longer than the wait. Raise `hold`, or say the rest: it follows as another message.       |
| The first word after a pause is missing                       | It began as Grok started its own answer (see "What it costs"). Check the strip before it goes.           |
| "The gateway has no Grok account free …"                      | The Grok quota is used up, or wait two minutes. Set up the [local engine](#local-engine).                |
| "Hex cannot take speech down (…), so whisper does."           | Hex has no model it can use: pick an installed one in Hex. Until then speech goes to the next.           |
| "Your words could not be taken down and are lost …"           | No recognizer could take that stretch down. The call goes on; say it again.                              |
| "Reading aloud is not available right now …"                  | No speech output answered. The call goes on and the next answer is tried again.                          |
| "The voice call cannot start. …"                              | Nothing can take speech down. Do the one step the message names, such as installing Hex.                 |
| "The voice call cannot start right now …"                     | The local engine cannot be had. The settings page's Test on each entry says why.                         |
| "Left out, as the call's own voice was heard saying …"        | The microphone picked up the reading. Lower the speaker volume, or use headphones.                       |
| "No session is open. Open one and I will send it."            | Open a session within 30 seconds, or the words are dropped.                                              |

## Install from source

With [Bun](https://bun.sh) and [Rust](https://rustup.rs) 1.91 or newer. Build the audio helper once, and again after
changing `native/`:

```sh
git clone https://github.com/nxxxsooo/opencode-sayso
cd opencode-sayso
bun install
bun run build:native
```

Then name the checkout's absolute path in place of `opencode-sayso` in the config. [docs/development.md](development.md)
has the rest.

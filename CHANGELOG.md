# Changelog

## 0.5.1

- Fixed: the notice that what you copied is in no answer also came when you had only selected the text, and did not say
  why. It now says that the clipboard has no text from an answer of the session, and that selecting or quoting text
  does not copy it.

## 0.5.0

- The call button in the composer is gone while a call or a meeting is on (desktop app): the strip's red button ends it,
  so a click meant for a button beside it no longer hangs up.
- A long answer is read without a pause between its pieces: the next is made while the one before is heard.
- **Control a reading while it goes on**, with a call or without: pause and go on from the sentence that was cut,
  previous section and next section. In the desktop app the buttons are on the call strip, or beside the answer's play
  button with no call, with ⌘⌥K, ⌘⌥, and ⌘⌥.; the terminal has `/voice-pause`, `/voice-previous` and `/voice-next`
  for calls. A reading you spoke over or stopped can be gone on with the same way. While one is paused in a call, other
  answers wait and permission requests are still spoken.
- Fixed: Grok's voice could be silent for 30 seconds and then give the answer up, when its words came more than 5
  seconds after it was asked. A voice that is late is now waited for while it shows signs of work, and one that does
  not answer is given up once.
- With Grok's voice, a reading with no call asks for the next piece while the one before is still arriving, and for
  more than one where they are short. The first piece is no longer a heading alone, which left a gap after it.
- A reading with no call now writes a log beside the calls' (`"log": false` keeps none), and every log says how long
  the silence before each piece was.
- **Start reading anywhere** (desktop app). The play button's menu offers going on after the 🔊 paragraph, Play all,
  and the answer's sections: its headings, else its paragraphs, a list or a table as one. A section is read from
  there to the end, or by itself under **Play one section only**. Long menus are grouped.
- **Read what you copied.** Select text in an answer, copy it, and choose **Read from the copied text on** or **Read
  only the copied text** in the message's menu, or press ⌘⌥S (⌘⌥⇧S for that text alone). A selection across a tool
  call is read without what the app showed of the call. The clipboard is read only then, and never leaves the app. It
  needs the `clipboard-read` capability, so OpenCode asks you to allow the plugin again.
- A file or a path in a sentence is now said by its last part, an address by its site, and a long command as "the
  code", so that sentences no longer have holes. A heading is no longer read in one breath with the text before it.

## 0.4.0

- The desktop call strip shows two characters talking to each other: the assistant in orange and, facing it, you, in
  indigo (lime on a dark theme). Whoever speaks moves their mouth, and muting closes your character's eyes. The waves
  are gone, and so are the words the characters already show, such as "You can speak now" and "Muted", and the names
  of the engine and the voice: the voices are under the three dots. What is no longer written is the characters'
  tooltip.
- While an answer is read, the desktop strip shows the passage. What you are saying keeps its newest words in sight.
- **Send now** and **Discard** on the desktop strip are icon buttons. The send button counts down the seconds until
  the words go by themselves.
- The play button of an answer that used tools offers **Play all** or any one passage between two tool calls, by its
  first words. In the menu of one step of an answer, Play reads that step's passage.
- In light themes your colour in the terminal is the same indigo.
- Fixed: the play button stood under the row of the copy button on OpenCode 2.7.0. On a version newer than the last
  one measured it now keeps that one's spacing.
- Fixed: reading an answer no longer runs on into the answer that follows a shell command.

## 0.3.0

- **Removed: the `duck` option**, which turned other apps' sound down during a call in the terminal. On a Mac it also
  turned a built-in microphone down until a call heard nothing. Take it out of your configuration: with it there, the
  options are refused and no call starts.
- **Removed: conversation mode**, the second way of calling, in which you talked with Grok's model and it passed work
  on to the session. A call now always does what the default did: your words go to the session on screen as you said
  them, and its answer is read back. With it go the options `mode`, `instructions` and `prompt`, the voice prompt,
  `/voice-new` and the `new` key, and "Start the call over". Take those options out of your configuration: with one of
  them there, the options are refused and no call starts.
- The audio helper and the plugin have to be of the same version (protocol 3). With an older helper a call does not
  start, and says to rebuild it or install Say So again. **In a checkout, run `bun run build:native` after pulling**,
  and restart OpenCode.
- The install is much smaller: about 7 MB to download and 24 MB on disk instead of 36 MB and 160 MB (macOS arm64).
  The speech networks run as before, on the three files of `onnxruntime-web` that they use, now brought with the
  plugin.
- The call log says how long the audio helper took to start (`linked`, `first-audio`).
- The microphone follows the system: choose another input on your computer during a call and the call goes over to it
  about a second later.
- A voice recorded in Chinese is tried with a Chinese sentence, whatever language the app is in.
- Fixed: in the desktop app, what you say follows **Follow-up behaviour** under Settings > General, as what you type
  does. It steered the work under way even with the setting on Queue. A queued message shows as queued until the
  session takes it up, and its answer is read then. The app shows a plugin the setting only while a session on screen
  is working, so a change counts from the next time one is.
- The play button reads tables too, row by row. It left them out, so that a heading was read with nothing after it.
- The terminal has Say So's own look: the speech bubble character takes the place of the glowing ring and shows what
  the call is doing, as an image in herdr and in half-block characters elsewhere, in light and dark themes. Its eyes stand in the call
  strip and the footer, and quotation marks around the panel's name and around what you are saying.
- The terminal interface is written anew. The strip and the transcript say what the desktop app's say, in Say So's
  own colours rather than the theme's. The level beside "you" is the character's five bars, in characters every
  terminal font has.
- The transcript panel no longer opens with each call: `/voice-panel` opens it, or set `panel` to `true`. While
  neither it nor the sidebar is on screen, a small character stands in the call strip.
- New words no longer flip or shimmer into place: what has just arrived stands out for a moment instead.
- A failed call keeps the character in the transcript panel and the sidebar.
- The picture is sent to the terminal only when it changes.
- Fixed: on Grok, an answer with quotation marks near its start was not read aloud. Grok gives its words back without
  the marks, and they were taken for somebody else's.
- Fixed: a permission request left to the screen is not asked again by voice, and a short answer meant for the session
  is not taken as the answer to it.
- Fixed: a call you hung up while it finished a reading could be given more to read, and did not end.
- Fixed: going from a meeting to a call looked at the session on screen instead of the meeting's.
- Fixed: the call strip went on showing work after its message was cancelled or stopped.
- Fixed: a permission request still open when a call falls back from Grok to the local voice is asked again.
- Fixed: hanging up while a call is connecting, reconnecting or failing ends it for good.
- The audio helper and most of the plugin are written anew. What a call sends and plays is the same.

## 0.2.0

- **Sit in on a meeting** (`/listen` in the desktop app on a Mac, with [Hex](https://github.com/anomalyco/hex) and its
  Meetings on). Hex records and transcribes. The session on screen gives you short cues in text, by itself or when you
  ask with the light-bulb button, and writes the minutes at the end. You go on working in it as usual.
  - The first time, a page says which model the words go to. Nothing is read aloud while a meeting is on.
  - While Hex records a meeting, a row offers to sit in on it. **Offer to sit in** under Settings > Say So > General
    turns it off.
  - Hanging up within 15 seconds, before any cue, takes the start back.
  - Only the turn that writes the minutes has no tools. A message sent during it runs once they are back.
- A button on the call strip switches between a call and sitting in, in the same session. During a call it is there
  while Hex records a meeting.
- "Only my voice" works on Grok calls too. It was only applied on the Local engine, so on Grok other people's words were
  sent although it was on.
- An answer from another session is announced by the session's new title when something renames it as the answer ends.

## 0.1.2

- The desktop app no longer turns other apps' sound down during a call. That also made a MacBook's built-in microphone
  so quiet that a call heard nothing of what was said. In the terminal the `duck` option is now off unless you set it.
- A Grok call is sent only your speech, not the silence around it, so it uses less of what Grok bills. What you say on
  Grok appears once you have paused rather than word by word.
- On the local engine, "stop" and "hang up" are heard while something is being read, short as they are.
- In a narrow window your words have a line of their own in the call strip.
- A call asked for in the moment of hanging up starts once the last one has ended.
- A session whose server was stopped in the middle of a run is no longer shown as working.
- The local speech service can also read with a Drama 3 model; the reference says what it needs and how it is licensed.
- The install is smaller, about 154 MB instead of 228 MB.

## 0.1.1

- The Say So character is in the desktop app's call strip in place of the level bars: it listens while you speak,
  looks about while your agent works and speaks the answer, moving with the sound. It keeps still when the system asks
  for reduced motion.
- The last moment of a reading could sound a tenth of a second late, as a click of its own, on a busy computer. It no
  longer does.

## 0.1.0

The first release of Say So: voice calls with your OpenCode session, in the desktop app and the terminal.

### Calls

- What you say goes to the session on screen as your own words, once you have stopped for a moment. Your usual agent
  and model do the work; no second model decides what you meant.
- The answer is read back: the passage the session marks for your ears, or else its opening. Start talking and the
  reading stops. Answers to what you type during a call are read too.
- "Hang up", "stop", "mute" and "withdraw" act on the call when they are all you say.
- Permission requests are announced. On the local engine you can allow one or reject it by voice; on Grok you decide
  on screen.

### Engines

- **Grok**, with a SuperGrok sign-in, an xAI API key or a gateway of your own. The SuperGrok sign-in has not been
  tried in a real call yet.
- **Local**, on an Apple silicon Mac: Hex takes down what you say and the macOS system voice reads. A voice cloned
  from your own recording, a trained Qwen model, a speech server or ElevenLabs can read instead.
- Lists of engines, recognizers and voices with an order of fallback: when Grok's quota is used up, a call goes on
  with the local engine.
- **Only my voice** (off until you read a few lines in, local engine): what is clearly someone else is not sent.

### Desktop app

- A call button in the composer and a strip above it with what was heard, Send now and Discard, mute and hang up.
- A voice panel for the speed and the voice, a transcript panel and a settings page.
- A play button under every answer, with or without a call.
- Hold the mute key to talk; push to talk with <kbd>Space</kbd> if you switch it on.
- A call follows you from session to session, and can start a new session from the new session page.
- English, 简体中文, 繁體中文 and Deutsch.

### Terminal

- `/voice` and its commands, keyboard shortcuts, a transcript panel and an animated voice aura.

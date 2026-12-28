# Changelog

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

### Credits

Say So began from [opencode-gpt-live](https://github.com/malhashemi/opencode-gpt-live) 0.3.0 by M. Adel Alhashemi
(MIT).

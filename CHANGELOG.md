# Changelog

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

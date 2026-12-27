<p>
  <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/banner.png" alt="The Say So character listening, working and reading, between two quotation marks" width="100%">
</p>

# Say So

English · [简体中文](https://github.com/nxxxsooo/opencode-sayso/blob/main/README.zh-CN.md)

Call your OpenCode session: say what you want done, it does the work, and the result is read back to you.

[![npm](https://img.shields.io/npm/v/opencode-sayso?color=ff6a3d)](https://www.npmjs.com/package/opencode-sayso)
[![CI](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml/badge.svg)](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-ff6a3d)](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE)

[Install](#install) · [First call](#first-call) · [Local or Grok](#engines) · [Everyday use](#use) · [Settings](#settings) · [Voices](#voices) · [Privacy](#privacy) · [Troubleshooting](#troubleshooting)

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/listening-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/listening-light.png" alt="The call strip above the message box, ready for you to speak" width="670">
  </picture>
</p>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/reading-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/reading-light.png" alt="The call strip while an answer is read, with a button to stop it" width="670">
  </picture>
</p>

- **Your words go into the session as you said them.** Your usual model does the work; no other model rewrites you.
- **Listening and reading can stay on your own computer.** On an Apple silicon Mac that needs no account and costs nothing.
- **Works in the desktop app and the terminal.** Type and talk in the same call.

<a id="install"></a>

## Install

```sh
opencode plugin add opencode-sayso
```

It downloads about 35 MB and takes about 155 MB of disk. **The command shows no progress: let it finish by itself.** That is seconds on a fast connection and can be over ten minutes on a slow one to npm. Then quit OpenCode fully, not only its window, and open it again.

| Your computer             | Does it work                                      |
| ------------------------- | ------------------------------------------------- |
| Mac with Apple silicon    | Yes, with Local and with Grok                     |
| Intel Mac, Linux, Windows | Built, but no real call has been made on them yet |

It needs OpenCode 2.6 or newer.

Update with `opencode plugin update opencode-sayso`, remove with `opencode plugin remove opencode-sayso`.

<a id="first-call"></a>

## Your first call

This is the shortest way on an Apple silicon Mac, with macOS 15 or newer.

1. Install [Hex](https://github.com/anomalyco/hex), which takes down what you say, and open it once so that it downloads its speech model:

   ```sh
   brew install anomalyco/tap/hex
   ```

2. Open the OpenCode desktop app. Answer yes when it asks whether to enable Say So.
3. Open a session and press the waveform button in the message box. Allow the microphone when macOS asks.
4. Say what you want done. About two seconds after you stop, your words are sent, and the answer is read to you.
5. Say "hang up", or press the red button.

In the terminal, `/voice` starts and ends a call.

<a id="engines"></a>

## Local or Grok

|                       | Local                                          | Grok                                                                 |
| --------------------- | ---------------------------------------------- | -------------------------------------------------------------------- |
| You need              | An Apple silicon Mac and Hex                   | A SuperGrok subscription, an xAI key or a gateway of your own        |
| Cost                  | None                                           | Your quota, or charged by xAI. In a call it is sent your speech only |
| Your voice goes to    | Nowhere: it stays on your computer             | xAI, through your gateway if you use one                             |
| Read by               | The macOS system voice, unless you add another | Grok's voices                                                        |
| Approving permissions | By voice or on screen                          | On screen only                                                       |

Grok is tried first. Without a Grok connection, or once its quota is used up, the call uses Local. To always use Local, put it first under **Settings → Say So → General**.

To connect Grok, open the "⋯" menu of the Grok engine on the same page, choose Edit, pick how you connect and follow the page. The SuperGrok sign-in has not been tried in a real call yet. For a gateway, see the [reference](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/reference.md#a-gateway-and-its-key).

<a id="use"></a>

## Everyday use

- **Where your words go:** to the session on screen when you begin to speak. Switch sessions and the next thing you say goes to the new one.
- **Pausing to think:** a pause of up to about two seconds does not split a sentence.
- **What is read:** the one passage the answer marks for your ears, or else its first sentences. Code and tables stay on screen.
- **Interrupting:** start talking and the reading stops.
- **Typing:** the answer to a message you type during a call is read once too.
- **Hearing it again:** every answer in the desktop app has a play button, with or without a call.

These act on the call when they are all you say. Inside a sentence they are just words:

| Say                    | What happens                                                 |
| ---------------------- | ------------------------------------------------------------ |
| "Hang up", "end call"  | What is waiting is sent, then the call ends                  |
| "Stop"                 | The session on screen stops its work                         |
| "Mute"                 | The microphone is off until you use the button or the key    |
| "Cancel", "never mind" | What has not been sent is dropped                            |
| "Yes", "allow"         | After a permission question: allow it this once (Local only) |
| "No", "reject"         | After a permission question: reject it (Local only)          |

Keys in the desktop app on a Mac:

| Key                                              | What it does                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------- |
| <kbd>⌘</kbd><kbd>⌥</kbd><kbd>V</kbd>             | Start or end a call                                                 |
| <kbd>⌘</kbd><kbd>⌥</kbd><kbd>⇧</kbd><kbd>V</kbd> | Tap: mute or unmute. Hold while muted: talk for as long as you hold |

<a id="settings"></a>

## Settings worth a look

All under **Settings → Say So** in the desktop app.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/settings-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/settings-light.png" alt="The Say So settings page in the desktop app" width="600">
  </picture>
</p>

- **Push to talk:** for when others are talking around you. Calls start muted; hold Space to speak and let go to send. If Space does nothing, click the call strip first.
- **Only my voice:** read a few lines in once, and what is clearly someone else is not sent. Local only. It holds back your own words now and then; a button on the strip sends them after all. While it is on, permissions are decided on screen.
- **Wait for more:** make it longer if you are sent off before you have finished.
- **Speed:** how fast answers are read.

<a id="voices"></a>

## Another voice

Local reads with the macOS system voice. To have it copy a voice you recorded:

1. Install uv: `brew install uv`.
2. Press "Download" under **Settings → Say So → Speech**. The model is about 3.1 GB and what runs it about 600 MB; the page shows the folder it is kept in.
3. Press "Add voice", choose a WAV recording of 3 to 30 seconds and type the words said in it.
4. Click the voice's card to use it.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/speech-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/speech-light.png" alt="The Speech tab of the Say So settings, with the model and its voices" width="600">
  </picture>
</p>

**This is for Qwen3-TTS models**; [the reference](docs/reference.md#the-speech-model) has the details. The default is an 8-bit conversion by mlx-community of Qwen's own model, and takes about 5 GB of memory during a call. For a Qwen3-TTS model you trained, choose its folder with "Add model".

**If the download does not move,** set its source to ModelScope: the same files, served in China. Downloads go through the macOS system proxy by themselves.

<a id="privacy"></a>

## Where your voice and words go

- **With Hex and a voice on this computer:** listening and reading both stay on it.
- **With Grok:** your voice is sent to xAI.
- **What is sent to the session:** goes to the model you chose in OpenCode, as if typed.
- **Call logs:** the text of each call is kept on your computer in `~/.local/state/opencode-sayso/calls/`. Set `"log": false` in the plugin's options to keep none.

<a id="troubleshooting"></a>

## Troubleshooting

| What you see                            | What to do                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| No call button after installing         | Make sure the install command has ended, then quit OpenCode fully and open it again  |
| It does not hear you                    | Allow OpenCode or your terminal in System Settings → Privacy & Security → Microphone |
| The Local engine is not "Ready"         | Its row says what is missing, mostly Hex or its speech model                         |
| It takes its own reading for your words | Lower the volume, or use headphones                                                  |
| A sentence is lost                      | It tells you; say it again                                                           |

Every option, every notice and how it works: [reference](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/reference.md). Installing from source and contributing: [development guide](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/development.md).

## Origin and license

Say So began from [opencode-gpt-live](https://github.com/malhashemi/opencode-gpt-live) by M. Adel Alhashemi and is developed on its own. [MIT](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE); third-party licenses are in [NOTICE](https://github.com/nxxxsooo/opencode-sayso/blob/main/NOTICE).

Not affiliated with or endorsed by xAI or the OpenCode team. Grok is a trademark of xAI.

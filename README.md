<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/cover-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/cover-light.png" alt="Say So in OpenCode: two quotation marks around the call strip while an answer is read, above the message box" width="100%">
  </picture>
</p>

# Say So

English · [简体中文](https://github.com/nxxxsooo/opencode-sayso/blob/main/README.zh-CN.md)

Call your OpenCode session: say what you want done, it does the work, and the result is read back to you.

Listening and reading can both stay on your Mac. See and hear it at [mjshao.fun/work/opencode-sayso](https://mjshao.fun/work/opencode-sayso).

[![npm](https://img.shields.io/npm/v/opencode-sayso?color=ff6a3d)](https://www.npmjs.com/package/opencode-sayso)
[![CI](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml/badge.svg)](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-ff6a3d)](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE)

[Install](#install) · [Highlights](#highlights) · [The characters](#character) · [Local or Grok](#engines) · [Everyday use](#use) · [Settings](#settings) · [Voices](#voices) · [Privacy](#privacy) · [Troubleshooting](#troubleshooting) · [Design](#design)

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/use-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/use-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/use-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/use-light.webp" alt="In the OpenCode desktop app, a click on the waveform button brings up the call strip; a question is spoken and sent, the session runs a command, the answer is read aloud, and the call is hung up" width="100%">
  </picture>
</p>

<a id="install"></a>

## Install

On an Apple silicon Mac with macOS 15 or newer and OpenCode 2.6 or newer:

1. Add Say So, and [Hex](https://github.com/anomalyco/hex), which takes down what you say on your Mac:

   ```sh
   opencode plugin add opencode-sayso
   brew install anomalyco/tap/hex
   ```

   The first command shows no progress: let it finish by itself. `opencode plugin list` then shows `opencode-sayso`.

2. Open Hex once, so that it downloads its speech model. Quit OpenCode fully, not only its window, and open it again. Answer yes when it asks whether to enable Say So.
3. Open a session, press the waveform button in the message box and allow the microphone. Say what you want done: about two seconds after you stop, your words are sent, and the answer is read to you.
4. Say "hang up", or press the red button.

In the terminal, `/voice` starts and ends a call. With [Grok](#engines) you do not need Hex.

| Your computer             | Does it work                                      |
| ------------------------- | ------------------------------------------------- |
| Mac with Apple silicon    | Yes, with Local and with Grok                     |
| Intel Mac, Linux, Windows | Built, but no real call has been made on them yet |

It downloads about 7 MB and takes about 24 MB of disk. Update with `opencode plugin update opencode-sayso`, remove with `opencode plugin remove opencode-sayso`.

<a id="highlights"></a>

## Highlights

**Talk and it works.** Your words go into the session as you said them. Your usual model does the work; no other model rewrites you.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/call-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/call-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/call-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/call-light.webp" alt="Animation: a spoken question appears as text, OpenCode works, and the character reads the answer back" width="100%">
  </picture>
</p>

**Start talking and the reading stops.**

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/interrupt-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/interrupt-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/interrupt-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/interrupt-light.webp" alt="Animation in the desktop app: an answer is being read, the user starts to speak, the reading stops at once and the new sentence is sent" width="100%">
  </picture>
</p>

**Listening and reading can stay on your own computer.** On an Apple silicon Mac that needs no account and costs nothing.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/local-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/local-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/local-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/local-light.webp" alt="Animation: inside one Mac, the microphone hears, Hex writes the words down and the system voice reads the answer" width="100%">
  </picture>
</p>

**In the terminal too.** Type and talk in the same call. herdr shows the character as a picture, other terminals draw it in block characters.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@05ab5c93f07e43bcf04442579c280e49687508ad/docs/pictures/terminal-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@05ab5c93f07e43bcf04442579c280e49687508ad/docs/pictures/terminal-light.png" alt="Say So in the terminal: the call strip above the message box, and the transcript panel with the character reading an answer" width="100%">
  </picture>
</p>

<a id="character"></a>

## The characters

Two characters talk in the call strip: orange is OpenCode, indigo is you (lime in a dark theme). Whoever is speaking moves their mouth. They keep still when the system asks for reduced motion.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/strip-still-dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/strip-still-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/strip-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/strip-light.webp" alt="The call strip, animated: your character speaks, the orange one looks about while OpenCode works, then speaks as it reads the answer" width="100%">
  </picture>
</p>

<details>
<summary>Every state of the strip in the desktop app</summary>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/ready-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/ready-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/ready-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/ready-light.webp" alt="Ready: both characters wait for you to speak" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/working-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/working-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/working-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/working-light.webp" alt="Working: the orange character looks about while the session runs a command" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/hearing-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/hearing-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/hearing-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/hearing-light.webp" alt="Hearing you: your character speaks and your words appear" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/sending-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/sending-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/sending-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/sending-light.webp" alt="Sending: the words wait a moment before they go, with a send button that counts down and a trash can to discard them" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reading-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reading-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reading-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reading-light.webp" alt="Reading: the orange character speaks while the system voice reads" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/finishing-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/finishing-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/finishing-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/finishing-light.webp" alt="Hung up: the reading is finished with the microphone closed" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/muted-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/muted-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/muted-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/muted-light.webp" alt="Muted: your character shuts its eyes" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/push-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/push-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/push-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/push-light.webp" alt="Push to talk: the strip says to click it and hold Space" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/held-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/held-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/held-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/held-light.webp" alt="Muted before the words went: they are held, not sent" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/leftout-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/leftout-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/leftout-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/leftout-light.webp" alt="Only my voice: words that do not sound like yours are left out, with a button to send them" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/connecting-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/connecting-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/connecting-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/connecting-light.webp" alt="Connecting: a spinner turns while the microphone and the voice are made ready" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reconnecting-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reconnecting-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reconnecting-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/reconnecting-light.webp" alt="The connection to Grok dropped and is being made again" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/asking-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/asking-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/asking-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/asking-light.webp" alt="Waiting while macOS asks whether OpenCode may use the microphone" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/parked-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/parked-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/parked-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/parked-light.webp" alt="No session is open: the words are kept until one is" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/silent-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/silent-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/silent-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/silent-light.webp" alt="No sound arrives from the microphone, and the strip says what to check" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/error-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/error-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/error-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/states/error-light.webp" alt="The call failed, with a button to call again" width="410">
  </picture>
</p>

</details>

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
- **Hearing it again:** every answer in the desktop app has a play button, with or without a call. Start at any section, or select text, copy it and press ⌘⌥S to read from there.
- **Pause and move:** while an answer is read, pause and go on (⌘⌥K) or go to the previous or next section (⌘⌥, and ⌘⌥.). What you spoke over can be gone on with too.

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

### Sit in on a meeting

Type `/listen` in the session that knows the subject. Hex records and writes down the meeting, and the session shows you short cues: a question to ask, words to say, or where to be careful. The light-bulb button asks for one now. It makes no sound, you can go on typing to the session as usual, and when you end it the minutes are written there.

Desktop app on a Mac only, with Meetings turned on in Hex. Tell the others that you are recording.

<a id="settings"></a>

## Settings worth a look

All under **Settings → Say So** in the desktop app.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/settings-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/settings-light.png" alt="The Say So settings page in the desktop app" width="600">
  </picture>
</p>

- **Push to talk:** for when others are talking around you. Calls start muted; hold Space to speak and let go to send. If Space does nothing, click the call strip first.
- **Only my voice:** read a few lines in once, and what is clearly someone else is not sent. It holds back your own words now and then; a button on the strip sends them after all. While it is on, permissions are decided on screen.
- **Wait for more:** make it longer if you are sent off before you have finished.
- **Speed:** how fast answers are read.

<a id="voices"></a>

## Another voice

Local reads with the macOS system voice. To have it copy a voice you recorded:

1. Install uv: `brew install uv`.
2. Press "Download" under **Settings → Say So → Speech**. The model is about 3.1 GB and what runs it about 600 MB; the page shows the folder it is kept in.
3. Press "Add voice", choose a WAV recording of 3 to 30 seconds and type the words said in it.
4. Click the voice's card to use it.

No recording at hand? [Claudia for Say So](https://github.com/nxxxsooo/sayso-voice-claudia) has two to use with that model, one for Chinese and one for English, with the words already written down. They were generated by Grok; the pack is unofficial, and its page says where they come from.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/speech-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/speech-light.png" alt="The Speech tab of the Say So settings, with the model and its voices" width="600">
  </picture>
</p>

**This is for Qwen3-TTS models**; [the reference](docs/reference.md#the-speech-model) has the details. The default is an 8-bit conversion by mlx-community of Qwen's own model, and takes about 5 GB of memory during a call. For a Qwen3-TTS model you trained, choose its folder with "Add model".

**If the download does not move,** set its source to ModelScope: the same files, served in China. Downloads go through the macOS system proxy by themselves.

<a id="privacy"></a>

## Where your voice and words go

- **With Hex and a voice on this computer:** listening and reading both stay on it.
- **With Grok:** your voice is sent to xAI.
- **Sitting in on a meeting:** Hex records and transcribes on your computer. The transcript goes to the session's model, and stays in the session once the minutes are written.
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

<a id="design"></a>

## Design

### Icon

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/icons-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/icons-light.png" alt="The icon in three colourings: on orange, on ink and on cream" width="600">
  </picture>
</p>

### Characters

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/characters.png" alt="The two characters, on a light and on a dark ground: you speaking, OpenCode reading, OpenCode working, and you muted" width="100%">
</p>

### Colours

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/palette-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@41ad218e7d8f25d86f04b504079d6d239d0c5c7f/docs/pictures/palette-light.png" alt="The palette: Orange #FF6A3D, Ink #14103A, Cream #FFE9CF, Paper #FFF6EA, Lime #C9F13D, Pink #FF9ECB, Violet #2A1F66, Indigo #4A1FD6" width="600">
  </picture>
</p>

How it is built: [architecture](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/architecture.md).

## License

[MIT](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE); third-party licenses are in [NOTICE](https://github.com/nxxxsooo/opencode-sayso/blob/main/NOTICE).

Not affiliated with or endorsed by xAI or the OpenCode team. Grok is a trademark of xAI.

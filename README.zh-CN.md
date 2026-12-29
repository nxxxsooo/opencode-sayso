<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/cover-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/cover-light.png" alt="OpenCode 里的 Say So：正在念答案的通话条和输入框，两边是一对引号" width="100%">
  </picture>
</p>

# Say So

[English](https://github.com/nxxxsooo/opencode-sayso/blob/main/README.md) · 简体中文

给 OpenCode 打电话：你说要做什么，它去做，再把结果念给你听。

听写和朗读可以全在你的 Mac 上完成。到 [mjshao.fun/work/opencode-sayso](https://mjshao.fun/work/opencode-sayso) 看看、听听。

[![npm](https://img.shields.io/npm/v/opencode-sayso?color=ff6a3d)](https://www.npmjs.com/package/opencode-sayso)
[![CI](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml/badge.svg)](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-ff6a3d)](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE)

[安装](#install) · [看点](#highlights) · [通话条里的小人](#character) · [本地还是 Grok](#engines) · [平时怎么用](#use) · [设置](#settings) · [换声音](#voices) · [隐私](#privacy) · [遇到问题](#troubleshooting) · [设计](#design)

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/use-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/use-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/use-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/use-light.webp" alt="在 OpenCode 桌面版里点声波按钮，通话条出现；说一个问题发进对话，它执行命令，把答案念出来，然后挂断" width="100%">
  </picture>
</p>

<a id="install"></a>

## 安装

需要苹果芯片的 Mac、macOS 15 和 OpenCode 2.6，或更新的版本。

1. 装上 Say So，再装 [Hex](https://github.com/anomalyco/hex)，它在你的 Mac 上把你说的话写成文字：

   ```sh
   opencode plugin add opencode-sayso
   brew install anomalyco/tap/hex
   ```

   第一条命令没有进度提示，请等它自己结束。装好后，`opencode plugin list` 里能看到 `opencode-sayso`。

2. 打开一次 Hex，等它下载好识别模型。完全退出 OpenCode 再打开，只关窗口不算。它问要不要启用 Say So 时，选启用。
3. 打开一个对话，点输入框里的声波按钮，允许使用麦克风。直接说你要做什么，说完停两秒左右，话就会发出去，答案会念给你听。
4. 说“挂断”，或者点红色的挂断按钮。

在终端里，用 `/voice` 开始和结束通话。用 [Grok](#engines) 的话，不用装 Hex。

| 你的电脑                   | 能不能用                       |
| -------------------------- | ------------------------------ |
| 苹果芯片的 Mac             | 可以，本地和 Grok 都行         |
| 英特尔 Mac、Linux、Windows | 有安装包，但还没有真正打过电话 |

下载约 7 MB，占约 24 MB 硬盘。更新用 `opencode plugin update opencode-sayso`，卸载用 `opencode plugin remove opencode-sayso`。

<a id="highlights"></a>

## 看点

**你说，它去做。** 你的话原样发进当前对话。还是你平时用的模型在干活，中间没有别的模型替你改写。

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/call-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/call-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/call-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/call-light.webp" alt="动画：说出的问题变成文字，OpenCode 干活，小人把答案念出来" width="100%">
  </picture>
</p>

**你一开口，它就停。**

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/interrupt-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/interrupt-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/interrupt-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/interrupt-light.webp" alt="桌面版里的动画：它正在念答案，用户开口，朗读马上停下，新说的话发进对话" width="100%">
  </picture>
</p>

**可以全在自己电脑上听写和朗读。** 苹果芯片的 Mac 不用账号，也不花钱。

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/local-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/local-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/local-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/local-light.webp" alt="动画：在一台 Mac 里，麦克风听，Hex 写成文字，系统声音把答案念出来" width="100%">
  </picture>
</p>

**终端里也能用。** 打字和说话可以混着来。herdr 里小人是图片，别的终端用方块字符画出来。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@05ab5c93f07e43bcf04442579c280e49687508ad/docs/pictures/terminal-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@05ab5c93f07e43bcf04442579c280e49687508ad/docs/pictures/terminal-light.png" alt="终端里的 Say So：输入框上面是通话条，右边的文字面板里，小人正在念答案" width="100%">
  </picture>
</p>

<a id="character"></a>

## 通话条里的小人

通话条里的小人跟着它听到和念出的声音动。系统设置了减弱动态效果时，它保持不动。

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/strip-still-dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/strip-still-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/strip-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/strip-light.webp" alt="通话条动画：小人歪头听你说话，OpenCode 干活时左右看，念答案时蹦起来" width="100%">
  </picture>
</p>

<details>
<summary>桌面版通话条的全部状态</summary>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/ready-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/ready-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/ready-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/ready-light.webp" alt="可以说话：小人等你开口" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/working-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/working-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/working-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/working-light.webp" alt="在干活：对话执行命令时，小人左右看" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/hearing-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/hearing-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/hearing-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/hearing-light.webp" alt="在听你说：文字出现，小人在听" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/sending-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/sending-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/sending-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/sending-light.webp" alt="马上发送：话停一下再发，可以立即发送或不发" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reading-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reading-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reading-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reading-light.webp" alt="在念：系统声音朗读时，小人蹦起来" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/finishing-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/finishing-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/finishing-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/finishing-light.webp" alt="已挂断：麦克风关了，把这段念完" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/muted-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/muted-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/muted-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/muted-light.webp" alt="静音：小人闭上眼睛" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/push-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/push-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/push-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/push-light.webp" alt="对讲机：通话条提示点一下再按住空格" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/held-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/held-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/held-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/held-light.webp" alt="话还没发就静音了：先留着不发" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/leftout-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/leftout-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/leftout-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/leftout-light.webp" alt="只认我的声音：不像你的话不发送，可以点按钮补发" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/connecting-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/connecting-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/connecting-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/connecting-light.webp" alt="接通中：准备麦克风和声音时，圆圈在转" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reconnecting-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reconnecting-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reconnecting-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/reconnecting-light.webp" alt="和 Grok 的连接断了，正在重新连接" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/asking-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/asking-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/asking-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/asking-light.webp" alt="macOS 在询问是否允许 OpenCode 使用麦克风" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/parked-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/parked-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/parked-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/parked-light.webp" alt="没有打开的对话：话先留着，打开对话再发" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/silent-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/silent-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/silent-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/silent-light.webp" alt="麦克风没有声音，通话条说明要检查什么" width="410">
  </picture>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/error-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/error-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/error-dark.webp">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/states/error-light.webp" alt="通话失败，可以点按钮重新呼叫" width="410">
  </picture>
</p>

</details>

<a id="engines"></a>

## 用本地，还是用 Grok

|            | 本地                  | Grok                                        |
| ---------- | --------------------- | ------------------------------------------- |
| 需要什么   | 苹果芯片的 Mac 和 Hex | SuperGrok 订阅、xAI 密钥，或者你自己的网关  |
| 花不花钱   | 不花                  | 用你的额度，或由 xAI 收费。通话只传你说的话 |
| 声音去哪里 | 留在你的电脑上        | 发给 xAI；用网关时先经过网关                |
| 谁来念     | 默认是 macOS 系统语音 | Grok 的声音                                 |
| 批准权限   | 可以用说的，也可以点  | 只能在屏幕上点                              |

默认先用 Grok。没有连接 Grok，或者额度用完了，就自动换成本地。想一直用本地，到 **设置 → Say So → 通用** 里把它排到第一个。

连接 Grok：在同一页打开 Grok 引擎的“⋯”菜单，选择编辑，再选一种连接方式，跟着页面做。用 SuperGrok 登录这种方式还没有在真实通话里试过。网关的设置见[参考手册](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/reference.md#a-gateway-and-its-key)（英文）。

<a id="use"></a>

## 平时怎么用

- **话发到哪里：** 你开口时屏幕上的那个对话。切换对话后，下一句就发到新的对话。
- **想一想再说：** 两秒以内的停顿不会把一句话切成两条。
- **念多少：** 只念答案里专门写给你听的一段，没有的话就念开头几句。代码和表格留在屏幕上看。
- **打断：** 你一开口，它就停。
- **打字：** 通话时打字发的消息，做完后答案也会念一次。
- **重听：** 桌面版每条答案下面都有播放按钮，不打电话也能用。

下面这些话单独说时是命令，夹在句子里就只是普通的话：

| 你说             | 它做什么                                 |
| ---------------- | ---------------------------------------- |
| 挂断、挂了       | 把还没发的话发出去，然后结束通话         |
| 停、停下、别做了 | 让当前对话停止干活                       |
| 静音             | 关掉麦克风，要用按钮或快捷键才能重新打开 |
| 撤回、算了       | 丢掉还没发出去的话                       |
| 允许、可以       | 它问你权限时，允许这一次（只限本地）     |
| 拒绝、不行       | 它问你权限时，拒绝（只限本地）           |

Mac 桌面版的快捷键：

| 按键                                             | 作用                                         |
| ------------------------------------------------ | -------------------------------------------- |
| <kbd>⌘</kbd><kbd>⌥</kbd><kbd>V</kbd>             | 开始或结束通话                               |
| <kbd>⌘</kbd><kbd>⌥</kbd><kbd>⇧</kbd><kbd>V</kbd> | 点一下：静音或取消静音。静音时按住：临时说话 |

### 旁听会议

在了解这件事的对话里输入 `/listen`。Hex 负责录音和转写，对话用文字给你简短提示：该问什么、可以怎么说、哪里要小心。点灯泡按钮可以马上要一条。它不出声，你可以照常打字让它干活，结束时会把纪要写在这个对话里。

只支持 Mac 桌面版，要先在 Hex 里打开会议功能。录音前请告诉对方。

<a id="settings"></a>

## 值得看一眼的设置

都在桌面版的 **设置 → Say So** 里。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/settings-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/settings-light.png" alt="Say So 的设置页" width="600">
  </picture>
</p>

- **对讲机：** 适合周围有人说话的时候。通话开始时是静音的，按住空格说话，松开就发送。按空格没反应时，先点一下通话条。
- **只认我的声音：** 先念一小段让它记住你，之后明显是别人说的话就不会发出去。偶尔也会误拦你的话，通话条上有按钮可以补发。打开后，权限只能在屏幕上批准。
- **等下一句：** 总是没说完就被发出去，就调长一点。
- **语速：** 念得快一点或慢一点。

<a id="voices"></a>

## 换一个念的声音

本地默认用 macOS 系统语音。想让它模仿你录的声音：

1. 安装 uv：`brew install uv`。
2. 到 **设置 → Say So → 朗读** 点“下载”。模型约 3.1 GB，运行环境约 600 MB，页面会写明存在哪个文件夹。
3. 点“添加声音”，选一段 3 到 30 秒的 WAV 录音，写下录音里说的话。
4. 点这个声音的卡片，就用它来念。

手边没有录音？[Claudia 音色包](https://github.com/nxxxsooo/sayso-voice-claudia#中文)里有中文、英文各一段，文字也写好了，配上面的模型用。录音由 Grok 生成，音色包非官方，来源写在它的页面上。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/speech-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/speech-light.png" alt="Say So 设置的朗读页，上面是模型，下面是声音" width="600">
  </picture>
</p>

**这里用的是 Qwen3-TTS 模型**，细节见[参考文档](docs/reference.md#the-speech-model)。默认下载的是 mlx-community 从千问官方模型转换的 8 位版本，通话时约占 5 GB 内存。你自己训练的 Qwen3-TTS 模型，用“添加模型”选它的文件夹。

**下载不动时：** 把下载来源换成 ModelScope（魔搭），文件完全一样，国内可以直接连。下载会自动走 macOS 的系统代理。

<a id="privacy"></a>

## 你的声音和文字去了哪里

- **只用 Hex 和本机的声音：** 听写和朗读都在你的电脑上完成。
- **用 Grok：** 你的声音会发给 xAI。
- **旁听会议：** 录音和转写都在你的电脑上，由 Hex 完成。会议文字会发给这个对话用的模型，写完纪要后也留在对话里。
- **发进对话的文字：** 和打字一样，会发给你在 OpenCode 里选的模型。
- **通话记录：** 每通电话的文字存在本机的 `~/.local/state/opencode-sayso/calls/`。不想留，就在插件选项里写 `"log": false`。

<a id="troubleshooting"></a>

## 遇到问题

| 情况                     | 怎么办                                                       |
| ------------------------ | ------------------------------------------------------------ |
| 装完看不到通话按钮       | 确认安装命令已经结束，再完全退出并重新打开 OpenCode          |
| 它听不到你说话           | 在 系统设置 → 隐私与安全性 → 麦克风 里，允许 OpenCode 或终端 |
| 本地引擎没有显示“就绪”   | 看那一行写着缺什么，多半是 Hex 没装或模型还没下载            |
| 它把自己念的话当成你说的 | 把音量调小，或者戴耳机                                       |
| 一句话丢了               | 它会告诉你，再说一遍就行                                     |

所有选项、全部提示和工作原理，见[参考手册](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/reference.md)（英文）。从源码安装和参与开发，见[开发说明](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/development.md)（英文）。

<a id="design"></a>

## 设计

### 图标

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/icons-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/icons-light.png" alt="图标的三种配色：橙底、墨底、奶油底" width="600">
  </picture>
</p>

### 小人

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/character-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/character-light.png" alt="形象的四个表情：默认、在听、在干活、在念" width="100%">
  </picture>
</p>

### 配色

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/palette-dark.png">
    <img src="https://cdn.jsdelivr.net/gh/nxxxsooo/opencode-sayso@2a39a239ae5cc65b95dfda09ce50f95e9ed4e25c/docs/pictures/zh/palette-light.png" alt="配色：橙 #FF6A3D，墨 #14103A，奶油 #FFE9CF，纸白 #FFF6EA，青柠 #C9F13D，粉 #FF9ECB，紫 #2A1F66" width="600">
  </picture>
</p>

它是怎么搭起来的：[架构说明](https://github.com/nxxxsooo/opencode-sayso/blob/main/docs/architecture.md)（英文）。

## 许可

使用 [MIT](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE) 许可，第三方许可见 [NOTICE](https://github.com/nxxxsooo/opencode-sayso/blob/main/NOTICE)。

本项目与 xAI 和 OpenCode 团队没有隶属关系。

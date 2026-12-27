<p>
  <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/banner.png" alt="Say So 的小人在听、在干活、在念，两边是一对引号" width="100%">
</p>

# Say So

[English](https://github.com/nxxxsooo/opencode-sayso/blob/main/README.md) · 简体中文

给 OpenCode 打电话：你说要做什么，它去做，再把结果念给你听。

[![npm](https://img.shields.io/npm/v/opencode-sayso?color=ff6a3d)](https://www.npmjs.com/package/opencode-sayso)
[![CI](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml/badge.svg)](https://github.com/nxxxsooo/opencode-sayso/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-ff6a3d)](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE)

[安装](#install) · [第一通电话](#first-call) · [本地还是 Grok](#engines) · [平时怎么用](#use) · [设置](#settings) · [换声音](#voices) · [隐私](#privacy) · [遇到问题](#troubleshooting)

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/listening-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/listening-light.png" alt="输入框上方的通话条，显示可以说话了" width="670">
  </picture>
</p>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/reading-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/reading-light.png" alt="正在念答案的通话条，带停止按钮" width="670">
  </picture>
</p>

- **你说的话原样发进当前对话。** 还是你平时用的模型在干活，中间没有别的模型替你改写。
- **可以全在自己电脑上听写和朗读。** 苹果芯片的 Mac 不用账号，也不花钱。
- **桌面版和终端都能用。** 打字和说话可以混着来。

<a id="install"></a>

## 安装

```sh
opencode plugin add opencode-sayso
```

要下载约 35 MB，占约 155 MB 硬盘。**安装时没有进度提示，请等命令自己结束。** 网络好时几秒，连 npm 慢时可能超过十分钟。装完完全退出 OpenCode 再打开，只关窗口不算。

| 你的电脑                   | 能不能用                       |
| -------------------------- | ------------------------------ |
| 苹果芯片的 Mac             | 可以，本地和 Grok 都行         |
| 英特尔 Mac、Linux、Windows | 有安装包，但还没有真正打过电话 |

需要 OpenCode 2.6 或更新的版本。

更新用 `opencode plugin update opencode-sayso`，卸载用 `opencode plugin remove opencode-sayso`。

<a id="first-call"></a>

## 打第一通电话

这是苹果芯片 Mac 上最省事的办法，需要 macOS 15 或更新的版本。

1. 安装负责听写的 [Hex](https://github.com/anomalyco/hex)，打开一次，等它下载好识别模型：

   ```sh
   brew install anomalyco/tap/hex
   ```

2. 打开 OpenCode 桌面版。它问要不要启用 Say So 时，选启用。
3. 打开一个对话，点输入框里的声波按钮。macOS 询问麦克风权限时，点允许。
4. 直接说你要做什么。说完停两秒左右，话就会发出去，答案会念给你听。
5. 说“挂断”，或者点红色的挂断按钮。

在终端里，用 `/voice` 开始和结束通话。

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

<a id="settings"></a>

## 值得看一眼的设置

都在桌面版的 **设置 → Say So** 里。

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/settings-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/settings-light.png" alt="Say So 的设置页" width="600">
  </picture>
</p>

- **对讲机：** 适合周围有人说话的时候。通话开始时是静音的，按住空格说话，松开就发送。按空格没反应时，先点一下通话条。
- **只认我的声音：** 先念一小段让它记住你，之后明显是别人说的话就不会发出去。只限本地。偶尔也会误拦你的话，通话条上有按钮可以补发。打开后，权限只能在屏幕上批准。
- **等下一句：** 总是没说完就被发出去，就调长一点。
- **语速：** 念得快一点或慢一点。

<a id="voices"></a>

## 换一个念的声音

本地默认用 macOS 系统语音。想让它模仿你录的声音：

1. 安装 uv：`brew install uv`。
2. 到 **设置 → Say So → 朗读** 点“下载”。模型约 3.1 GB，运行环境约 600 MB，页面会写明存在哪个文件夹。
3. 点“添加声音”，选一段 3 到 30 秒的 WAV 录音，写下录音里说的话。
4. 点这个声音的卡片，就用它来念。

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/speech-dark.png">
    <img src="https://raw.githubusercontent.com/nxxxsooo/opencode-sayso/main/docs/pictures/zh/speech-light.png" alt="Say So 设置的朗读页，上面是模型，下面是声音" width="600">
  </picture>
</p>

**这里用的是 Qwen3-TTS 模型**，细节见[参考文档](docs/reference.md#the-speech-model)。默认下载的是 mlx-community 从千问官方模型转换的 8 位版本，通话时约占 5 GB 内存。你自己训练的 Qwen3-TTS 模型，用“添加模型”选它的文件夹。

**下载不动时：** 把下载来源换成 ModelScope（魔搭），文件完全一样，国内可以直接连。下载会自动走 macOS 的系统代理。

<a id="privacy"></a>

## 你的声音和文字去了哪里

- **只用 Hex 和本机的声音：** 听写和朗读都在你的电脑上完成。
- **用 Grok：** 你的声音会发给 xAI。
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

## 来源和许可

Say So 最初来自 M. Adel Alhashemi 的 [opencode-gpt-live](https://github.com/malhashemi/opencode-gpt-live)，现在独立开发。使用 [MIT](https://github.com/nxxxsooo/opencode-sayso/blob/main/LICENSE) 许可，第三方许可见 [NOTICE](https://github.com/nxxxsooo/opencode-sayso/blob/main/NOTICE)。

本项目与 xAI 和 OpenCode 团队没有隶属关系。

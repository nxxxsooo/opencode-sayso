/**
 * The call button, the strip above the composer and the transcript panel. The call logic
 * supplies the state and takes the actions; nothing here starts, talks to or ends a call.
 */
import ui from "@opencode/ui"

import { replying } from "../call/core"
import type { CallState, Setup, Stage } from "../call/core"
import type { Settings, SettingsKey } from "../settings"
import { BUDDY_BOX, BUDDY_H, BUDDY_W, FPS, buddy, poseOf } from "./buddy"
import type { Look } from "./buddy"
import {
  INTRO_MS,
  LEFT_MS,
  SENT_MS,
  buttonView,
  lastMarked,
  moreMenu,
  offersFresh,
  reading,
  readerName,
  smooth,
  stripLines,
  stripView,
  transcriptItems,
} from "./model"
import type { CanCall, MoreItem, StripAction, StripView, Tone, TranscriptItem, Translate, VoiceCard } from "./model"
import { VOICE_POPOVER, createVoicePanel } from "./voicepanel"

export interface ViewSource {
  state(): CallState
  stage(): Stage
  sessionTitle(sessionID: string): string | undefined
  currentSession(): string | undefined
  /** The session on screen is on another server. */
  remote(): boolean
  canCall(): CanCall
  settings(): Settings
  polishedBy(): string
  /** What the server says of the engines and the voice. */
  setup(): Setup | null
  /** The voices of the engine a call is on, or would be. */
  voices(): VoiceCard[]
  /** Push to talk is on and a call is running: the space bar talks. */
  talk(): boolean
  onChange(listener: () => void): () => void
}

export interface ViewActions {
  toggle(): void
  hangUp(): void
  toggleMute(): void
  /** The space bar went down on the strip. */
  talkKey(): void
  /** Stops what is being read. Without it the strip has no button for that. */
  stopReading?(): void
  /** Reads an answer's passage again. Without it the menu does not offer that. */
  readAgain?(sessionID: string, messageID: string): void
  openTranscript(): void
  goToCall(): void
  startFresh(): void
  onSettings(next: Settings, changed: SettingsKey[]): void
  /** `id` is the message that was on the strip that was clicked. */
  sendDraft(id?: string): void
  discardDraft(id?: string): void
  /** Sends words that were left out as someone else's, after all. */
  keepLeftOut?(id: string): void
  /** The settings are about to be shown: what they depend on may be asked for again. */
  openSettings?(): void
  chooseVoice(id: string): void
  /** Plays a voice without choosing it, or stops it. */
  previewVoice(id: string): void
  /** The plugin's page in the app's settings. */
  openPage(): void
}

/** Twelve frames a second is enough for a level meter. */
const FRAME_SECONDS = 1 / FPS
/** Frames drawn with nothing rendering the strip before the meter stops. */
const UNSEEN_FRAMES = 6

/** The height of the strip's line where it has no buttons, which the character must not raise. */
const METER_H = 20

const INK: Record<Tone, SemanticToken> = {
  neutral: "accent",
  success: "status-success",
  warning: "status-warning",
  danger: "status-danger",
}

const press = (view: View, run: () => void) => view.Handler(() => run())

const TALK = "opencode-sayso-talk"

/** What the strip's icon buttons lie on at rest, which is nothing: hover, press and focus show them. */
const GROUNDS: Partial<Record<"plain" | "muted" | "hangUp", Color>> = {}

/** The strip's icon buttons: one frame and size for all of them. */
function framed(
  view: View,
  key: string,
  icon: IconName,
  label: string,
  run: () => void,
  extra: Partial<UiFrameProps> & { kind?: keyof typeof GROUNDS; ink?: Color } = {},
) {
  const { kind = "plain", ink = "icon-base", ...more } = extra
  const button = ui.frame(
    {
      key,
      w: 32,
      h: 32,
      radius: 8,
      center: true,
      hover: "surface-hover",
      press: "surface-press",
      cursor: "pointer",
      focusable: true,
      role: "button",
      label,
      help: label,
      helpSide: "top",
      onPress: press(view, run),
      ...more,
    },
    [ui.icon(icon, { size: 16, color: ink })],
  )
  // Drawn around the button, so that its hover is laid over the ground.
  const ground = GROUNDS[kind]
  return ground ? ui.box({ radius: 8, fill: ground }, [button]) : button
}

export function createViews(ctx: WindowContext, source: ViewSource, actions: ViewActions) {
  const I18n = ctx.GetService("I18n")
  const Popover = ctx.GetService("Popover")
  const Menu = ctx.GetService("Menu")
  const Layout = ctx.GetService("Layout")
  const Timeline = ctx.GetService("Timeline")
  const changed = ctx.CreateSignal()
  const meterChanged = ctx.CreateSignal()
  const t: Translate = (key, variables) => I18n.T(key, variables)
  const voicePanel = createVoicePanel(ctx, {
    settings: source.settings,
    voices: source.voices,
    narrow: () => Layout.Narrow(),
    onSettings: actions.onSettings,
    openPage: actions.openPage,
    choose: actions.chooseVoice,
    preview: actions.previewVoice,
  })
  /** Above the strip, or above the call button where there is none. */
  let stripShown = false

  let disposed = false
  let animating = false
  /** The strip's last render asked for reduced motion. */
  let still = false
  let unseen = 0
  let frame = 0
  let level = 0
  /** How the character was last drawn; none while the strip shows an icon in its place. */
  let look: Look | undefined
  let drawn = ""
  /** The failed call whose strip was closed. */
  let dismissed: number | undefined
  let shownStage: Stage = "idle"
  /** Draws the strip again once a line that is shown for a while has had its time. */
  let lapse: ReturnType<typeof setTimeout> | undefined

  const title = () => {
    const id = source.state().sessionID
    return id ? source.sessionTitle(id) : undefined
  }

  const offChange = source.onChange(() => {
    changed.Fire()
    voicePanel.refresh()
  })
  const offLocale = I18n.Changed.Connect(() => changed.Fire())

  const metering = () => {
    const state = source.state()
    // Muted, the levels matter only while a reply is said, which they alone can tell: no listener
    // hears of them, so the strip keeps looking from the moment a reply is open.
    return state.phase === "live" && (!state.muted || source.stage() === "speaking" || replying(state))
  }

  const running = () => !disposed && metering() && unseen < UNSEEN_FRAMES

  const picture = (shown: Look) => (still ? buddy(shown, 0, 0) : buddy(shown, level, frame))

  /** Draws the strip again if the character would look different now. */
  function move() {
    if (!look) return
    const next = JSON.stringify(picture(look))
    if (next === drawn) return
    drawn = next
    unseen++
    meterChanged.Fire()
  }

  /** Runs only while a live call's strip is on screen; under reduced motion it draws no levels. */
  function animate() {
    if (animating || disposed) return
    animating = true
    // Deferred: the render that asked for this must finish before anything fires or waits.
    task.defer(async () => {
      while (running()) {
        const state = source.state()
        const heard = source.stage() === "speaking" ? state.speakerLevel : state.inputLevel || state.micLevel
        level = smooth(level, heard)
        frame++
        move()
        // The stage can turn on the levels alone, which no listener is told about.
        const stage = source.stage()
        if (stage !== shownStage) {
          shownStage = stage
          unseen++
          changed.Fire()
        }
        // oxlint-disable-next-line no-await-in-loop -- one frame after another
        await task.wait(FRAME_SECONDS)
      }
      level = 0
      frame = 0
      animating = false
      // The loop may have ended on the very change that is still to be shown: speech that ended while muted.
      if (disposed) return
      move()
      if (source.stage() !== shownStage) {
        shownStage = source.stage()
        changed.Fire()
      }
    })
  }

  const openVoices = (triggerKey: string) => {
    actions.openSettings?.()
    voicePanel.refresh()
    // The strip's first row: the host does not find the slot's own root by its key.
    const anchorKey = stripShown ? "opencode-sayso-head" : "opencode-sayso-call"
    return Popover.Toggle({ id: VOICE_POPOVER, anchorKey, triggerKey, side: "top", align: "end", gap: 16, offset: 13 })
  }

  /** The answer on screen that a direct call can be asked to read once more. */
  function toReadAgain() {
    const sessionID = source.currentSession()
    if (!actions.readAgain || !sessionID || source.remote() || !reading(source.state())) return undefined
    const messageID = lastMarked(Timeline.Turns(sessionID))
    return messageID ? { sessionID, messageID } : undefined
  }

  /** The host's menu has the arrow keys and Escape, and gives the focus back to the button. */
  function openMore(anchorKey: string) {
    const again = toReadAgain()
    const direct = source.state().mode === "direct"
    const items = moreMenu({ again: !!again, direct, start: source.canCall().ok }, t)
    task.spawn(async () => {
      const picked = (await Menu.OpenAsync({
        anchorKey,
        items,
        label: t("ui.more"),
        side: "top",
        align: "end",
        minWidth: 210,
      })) as MoreItem | null | undefined
      if (picked === "again" && again) actions.readAgain?.(again.sessionID, again.messageID)
      else if (picked === "voice") openVoices(anchorKey)
      else if (picked === "transcript") actions.openTranscript()
      else if (picked === "restart") actions.startFresh()
      else if (picked === "settings") openVoices(anchorKey)
    })
  }

  function button(view: View, props: { sessionId?: string }) {
    const state = source.state()
    const elsewhere =
      state.mode !== "direct" && !!state.sessionID && !!props.sessionId && state.sessionID !== props.sessionId
    const shown = buttonView(state, source.canCall(), t, elsewhere ? title() || t("ui.otherSession") : undefined)
    const run = () => (shown.kind === "idle" ? actions.toggle() : actions.hangUp())
    return view.Memo(
      "opencode-sayso-button",
      `${changed.Version()}:${shown.kind}:${shown.label}:${props.sessionId}`,
      () => {
        if (shown.kind === "connecting") {
          return ui.box(
            {
              // Not the icon button's key: the host keeps a node it can match by key.
              key: "opencode-sayso-call-busy",
              w: 28,
              h: 28,
              radius: 6,
              center: true,
              hover: "surface-hover",
              cursor: "pointer",
              focusable: true,
              role: "button",
              label: shown.label,
              help: shown.help,
              helpSide: "top",
              onPress: press(view, run),
            },
            [ui.loader({})],
          )
        }
        const icon = ui.iconButton({
          key: "opencode-sayso-call",
          icon: shown.kind === "live" ? "stop" : "waveform",
          label: shown.label,
          help: shown.disabled ? undefined : shown.help,
          helpSide: "top",
          variant: "ghost-muted",
          color: shown.kind === "live" ? "status-danger" : shown.disabled ? "icon-weaker" : undefined,
          pressed: shown.kind === "live",
          disabled: shown.disabled,
          onPress: press(view, run),
        })
        // A disabled control shows no tooltip of its own, and the reason has to be readable.
        return shown.disabled ? ui.box({ help: shown.help, helpSide: "top" }, [icon]) : icon
      },
    )
  }

  function levelLabel(shown: StripView) {
    if (shown.indicator !== "voice") return t("ui.level")
    const state = source.state()
    if (state.mode !== "direct") return t("ui.voiceLevel")
    return t("ui.voiceLevelNamed", { voice: readerName(state, source.setup()?.voice) })
  }

  function indicator(shown: StripView, dark: boolean) {
    // As wide in every state, so that the title does not move.
    const box = (child: UiNode) => ui.box({ w: BUDDY_W, h: METER_H }, [child])
    const icon = (child: UiNode) => box(ui.box({ pin: { left: 0, top: 0 }, w: 28, h: METER_H, center: true }, [child]))
    look = undefined
    if (shown.indicator === "busy") return icon(ui.loader({}))
    if (shown.indicator === "error") return icon(ui.icon("warning", { size: 16, color: "status-danger" }))
    look = { pose: poseOf(shown), muted: shown.muted, dark }
    const shapes = picture(look)
    drawn = JSON.stringify(shapes)
    return box(
      ui.canvas({
        pin: { left: 0, top: (METER_H - BUDDY_H) / 2 },
        w: BUDDY_W,
        h: BUDDY_H,
        viewBox: BUDDY_BOX,
        role: "img",
        label: levelLabel(shown),
        shapes,
      }),
    )
  }

  /** The app's danger variant leaves an icon button plain, so the tint is drawn around it. */
  const hangUp = (view: View, key: string) =>
    ui.box({ radius: 6, fill: "status-danger-bg" }, [
      ui.iconButton({
        key,
        icon: "hang-up",
        label: t("ui.hangUpHelp"),
        help: t("ui.hangUpHelp"),
        helpSide: "bottom",
        size: "small",
        variant: "ghost",
        color: "status-danger",
        onPress: press(view, actions.hangUp),
      }),
    ])

  /** Leaves the keyboard on the strip, out of the message box and off its buttons, for the space bar. */
  function arm() {
    if (source.talk()) Layout.Focus(TALK)
  }

  /** A press on one of the strip's controls, which leaves the keyboard on the strip. */
  const kept = (run: () => void) => () => {
    run()
    arm()
  }

  function control(view: View, shown: StripView, action: StripAction) {
    const text = (label: string, run: () => void, extra: Partial<UiButtonProps> = {}) =>
      ui.button({
        key: `opencode-sayso-${action}`,
        text: label,
        size: "small",
        variant: "ghost",
        onPress: press(view, kept(run)),
        ...extra,
      })
    const icon = (name: IconName, label: string, run: () => void, extra?: Parameters<typeof framed>[5]) =>
      framed(view, `opencode-sayso-${action}`, name, label, extra?.menuTrigger ? run : kept(run), extra)
    switch (action) {
      case "goToCall":
        return text(t("ui.goToCall"), actions.goToCall, { variant: "neutral" })
      case "send": {
        const id = source.state().draft?.id
        return text(t("ui.send"), () => actions.sendDraft(id), { variant: "neutral", label: t("ui.sendHelp") })
      }
      case "discard": {
        const id = source.state().draft?.id
        return text(t("ui.discard"), () => actions.discardDraft(id), { label: t("ui.discardHelp") })
      }
      case "keep": {
        const id = source.state().leftOut?.id
        return text(t("ui.send"), () => id && actions.keepLeftOut?.(id), { label: t("ui.keepHelp") })
      }
      case "stop":
        // Gone when the reading ends: the focus, if it was here, moves to the button beside it.
        return icon("square", t("ui.stopReading"), () => actions.stopReading?.(), {
          focusReturn: "opencode-sayso-mute",
        })
      case "mute":
        return icon(
          shown.muted ? "mic-off" : "mic",
          t(shown.muted ? "ui.unmuteHelp" : "ui.muteHelp"),
          actions.toggleMute,
          shown.muted ? { kind: "muted", ink: "status-warning" } : {},
        )
      case "more":
        return icon("outline-dots", t("ui.more"), () => openMore("opencode-sayso-more"), { menuTrigger: true })
      case "transcript":
        return icon("speech-bubble", t("ui.openTranscript"), actions.openTranscript)
      case "settings":
        // What a call failed on, the engine or the language, is chosen on the settings page.
        return icon("settings-gear", t("ui.settings"), actions.openPage)
      case "hangUp":
        return icon("hang-up", t("ui.hangUpHelp"), actions.hangUp, { kind: "hangUp", ink: "status-danger" })
      case "cancel":
        return text(t("ui.cancel"), actions.hangUp, { label: t("ui.cancelConnecting") })
      case "retry":
        return text(t("ui.retry"), actions.toggle, { variant: "neutral" })
      case "dismiss":
        return icon("close-small", t("ui.dismiss"), () => {
          dismissed = source.state().startedAt
          changed.Fire()
        })
    }
  }

  /** The note beside the state; the one that names the engine and the voice opens the voices. */
  function detail(view: View, shown: StripView) {
    const line = ui.text(shown.detail!, {
      shrink: true,
      minW: 0,
      size: 12,
      color: "text-weak",
      truncate: true,
      help: shown.voices ? undefined : (shown.help ?? shown.detail),
    })
    if (!shown.voices) return line
    return ui.box(
      {
        key: "opencode-sayso-voice-line",
        shrink: true,
        minW: 0,
        px: 4,
        radius: 4,
        hover: "surface-hover",
        cursor: "pointer",
        focusable: true,
        role: "button",
        label: `${shown.detail}, ${t("ui.voices")}`,
        help: shown.help ?? t("ui.voices"),
        helpSide: "top",
        onPress: press(view, () => openVoices("opencode-sayso-voice-line")),
      },
      [line],
    )
  }

  function strip(view: View, props: { sessionId?: string; draft?: boolean }) {
    unseen = 0
    shownStage = source.stage()
    still = !!view.reducedMotion
    if (metering()) animate()
    const sessionID = props.draft ? undefined : (props.sessionId ?? source.currentSession())
    const { mode, liveAt, sent, leftOut } = source.state()
    const ends =
      mode === "direct" ? [liveAt && liveAt + INTRO_MS, sent && sent.at + SENT_MS, leftOut && leftOut.at + LEFT_MS] : []
    const next = Math.min(...ends.map((end) => (end ?? 0) - Date.now()).filter((left) => left > 0))
    clearTimeout(lapse)
    if (Number.isFinite(next)) lapse = setTimeout(() => changed.Fire(), next)
    const narrow = Layout.Narrow()
    return view.Memo(
      "opencode-sayso-strip",
      `${changed.Version()}:${meterChanged.Version()}:${shownStage}:${sessionID}:${props.draft}:${view.reducedMotion}:${view.dark}:${narrow}`,
      () => {
        const state = source.state()
        const shown = stripView({
          state,
          stage: shownStage,
          sessionID,
          sessionTitle: title(),
          can: source.canCall(),
          now: Date.now(),
          page: props.draft,
          sentTitle: state.sent && source.sessionTitle(state.sent.sessionID),
          dismissed: dismissed === state.startedAt,
          remote: source.remote(),
          offerEngine: (source.setup()?.engines.length ?? 0) > 1,
          canStop: !!actions.stopReading,
          talkKey: source.talk(),
          t,
        })
        stripShown = !!shown
        if (!shown) return null
        const lines = stripLines(shown, narrow)
        // A message to act on gets its own line, so the buttons never squeeze it.
        const buttons = ui.row(
          { gap: 6, align: "center", justify: "end", wrap: true },
          lines.actions.map((action) => control(view, shown, action)),
        )
        const beside = !!shown.detail && !shown.important && !lines.above
        const head = ui.row({ key: "opencode-sayso-head", w: "full", gap: 8, align: "center", justify: "end" }, [
          indicator(shown, view.dark),
          ui.row({ grow: 1, shrink: true, minW: 0, gap: 6, align: "center", role: "status", label: shown.title }, [
            // Beside a note it is the note that gives way, never the state.
            ui.text(shown.title, {
              ...(beside ? { noWrap: true } : { shrink: true, minW: 0, truncate: true }),
              size: 13,
              weight: "medium",
              color: shown.tone === "danger" ? "status-danger" : "text-strong",
            }),
            beside ? detail(view, shown) : null,
          ]),
          shown.important ? null : buttons,
        ])
        return ui.col(
          {
            key: "opencode-sayso-strip",
            w: "full",
            mb: 8,
            px: 12,
            py: 6,
            gap: 6,
            radius: 10,
            // The input box's ground, border and shadow.
            fill: view.dark ? "surface-1" : "bg-base",
            border: shown.tone === "warning" || shown.tone === "danger" ? INK[shown.tone] : undefined,
            shadow: "raised",
            role: "region",
            label: t("ui.name"),
            ...(source.talk() ? { onPress: press(view, arm) } : {}),
          },
          [
            source.talk()
              ? ui.surface({
                  key: TALK,
                  // It only holds the keyboard: neither it nor the app's focus ring is to be seen.
                  pin: { left: 0, top: 0 },
                  w: 1,
                  h: 1,
                  opacity: 0,
                  focusable: true,
                  label: t("ui.pushWaiting"),
                  onKeyDown: view.Handler((event) => {
                    const { key, shift, ctrl, alt, meta } = event as unknown as SurfaceKeyEvent
                    if (key === " " && !shift && !ctrl && !alt && !meta) actions.talkKey()
                  }),
                })
              : null,
            lines.above
              ? ui.row({ key: "opencode-sayso-words", w: "full", gap: 6, align: "center" }, [
                  ui.row({ grow: 1, shrink: true, minW: 0 }, [detail(view, shown)]),
                  ...lines.words.map((action) => control(view, shown, action)),
                ])
              : null,
            head,
            shown.important && shown.detail
              ? ui.text(shown.detail, { w: "full", size: 12, lineHeight: 17, color: "text-base", wrap: true })
              : null,
            shown.important ? buttons : null,
          ],
        )
      },
    )
  }

  const TASK_ICONS: Record<string, [IconName, SemanticToken]> = {
    queued: ["clock", "icon-weak"],
    done: ["circle-check", "status-success"],
    failed: ["circle-x", "status-danger"],
    cancelled: ["circle-ban-sign", "icon-weak"],
  }

  function entry(view: View, item: TranscriptItem) {
    const opacity = item.dim ? 0.55 : 1
    if (item.type === "divider") {
      return ui.row({ key: item.key, w: "full", gap: 8, align: "center", py: 4 }, [
        ui.box({ grow: 1, h: 1, fill: "border-weak" }),
        ui.text(item.text, { size: 11, color: "text-weaker", noWrap: true }),
        ui.box({ grow: 1, h: 1, fill: "border-weak" }),
      ])
    }
    if (item.type === "notice") {
      const { keep } = item
      const line = ui.text(item.text, {
        key: keep ? undefined : item.key,
        w: "full",
        size: 12,
        lineHeight: 17,
        color: item.tone === "error" ? "status-danger" : "text-weaker",
        textAlign: "center",
        wrap: true,
        selectable: true,
        opacity,
      })
      if (!keep) return line
      return ui.col({ key: item.key, w: "full", gap: 4, align: "center" }, [
        line,
        ui.button({
          key: `opencode-sayso-keep-${item.key}`,
          text: t("ui.send"),
          help: t("ui.keepHelp"),
          size: "small",
          variant: "neutral",
          onPress: press(view, () => actions.keepLeftOut?.(keep)),
        }),
      ])
    }
    if (item.type === "task") {
      const mark = TASK_ICONS[item.status]
      return ui.row({ key: item.key, w: "full", gap: 8, px: 10, py: 8, radius: 8, border: "border-weak", opacity }, [
        ui.box({ w: 16, h: 17, center: true }, [mark ? ui.icon(mark[0], { size: 14, color: mark[1] }) : ui.loader({})]),
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
          ui.text(item.text, { w: "full", size: 12, lineHeight: 17, wrap: true, selectable: true }),
          ui.text(item.detail ? `${item.statusLabel} · ${item.detail}` : item.statusLabel, {
            w: "full",
            size: 11,
            color: item.status === "failed" ? "status-danger" : "text-weak",
            wrap: true,
          }),
        ]),
      ])
    }
    const mine = item.type === "user"
    const text = ui.text(item.text, {
      w: mine ? undefined : "full",
      shrink: true,
      minW: 0,
      size: 13,
      lineHeight: 20,
      color: "text-strong",
      wrap: true,
      selectable: true,
    })
    return ui.col({ key: item.key, w: "full", gap: 4, align: mine ? "end" : "start", opacity }, [
      ui.text(item.speaker, { size: 11, weight: "medium", color: "text-weaker" }),
      mine
        ? ui.row({ w: "full", justify: "end" }, [
            ui.box({ shrink: true, minW: 0, maxW: 440, px: 12, py: 8, radius: 10, fill: "surface-2" }, [text]),
          ])
        : text,
    ])
  }

  function transcript(view: View, props: { width?: number }) {
    const state = source.state()
    return view.Memo(
      "opencode-sayso-transcript",
      `${changed.Version()}:${state.revision}:${source.stage()}:${props.width}`,
      () => {
        const can = source.canCall()
        const items = transcriptItems(
          state.entries,
          t,
          state.mode === "direct" ? readerName(state, source.setup()?.voice) : undefined,
          state.phase === "live" || state.phase === "connecting" ? state.callID : undefined,
        )
        const active = state.phase === "connecting" || state.phase === "live"
        const stage = source.stage()
        const status =
          stage === "idle"
            ? t("ui.idle")
            : stage === "error"
              ? t("failed")
              : stage === "connecting"
                ? t(state.reconnecting ? "ui.reconnecting" : "ui.connecting")
                : stage === "closing"
                  ? t("ui.ending")
                  : state.muted
                    ? t("ui.muted")
                    : t(`ui.${stage}`)
        const header = ui.row({ w: "full", px: 16, py: 8, gap: 4, align: "center" }, [
          ui.col({ grow: 1, shrink: true, minW: 0 }, [
            ui.text(title() || t("ui.name"), {
              w: "full",
              size: 13,
              weight: "medium",
              color: "text-strong",
              truncate: true,
            }),
            ui.text(status, { w: "full", size: 12, color: "text-weak", truncate: true }),
          ]),
          ui.iconButton({
            key: "opencode-sayso-panel-settings",
            icon: "settings-gear",
            label: t("ui.settings"),
            help: t("ui.settings"),
            size: "small",
            variant: "ghost-muted",
            onPress: press(view, () => openVoices("opencode-sayso-panel-settings")),
          }),
          offersFresh(state)
            ? ui.iconButton({
                key: "opencode-sayso-panel-fresh",
                icon: "new-session",
                label: t("ui.startFresh"),
                help: t("ui.startFresh"),
                size: "small",
                variant: "ghost-muted",
                disabled: !can.ok,
                onPress: press(view, actions.startFresh),
              })
            : null,
          active
            ? hangUp(view, "opencode-sayso-panel-call")
            : ui.button({
                key: "opencode-sayso-panel-call",
                text: t("ui.start"),
                size: "small",
                variant: "neutral",
                disabled: !can.ok,
                help: can.ok ? undefined : can.reason,
                onPress: press(view, actions.toggle),
              }),
        ])
        const body = items.length
          ? ui.col(
              {
                // Each call scrolls on its own, so a new one starts at the bottom.
                key: `opencode-sayso-log-${state.startedAt}`,
                w: "full",
                grow: 1,
                minH: 0,
                px: 16,
                py: 12,
                gap: 12,
                scrollY: true,
                stickBottom: true,
              },
              items.map((item) => entry(view, item)),
            )
          : ui.col({ w: "full", grow: 1, center: true, gap: 4, px: 24 }, [
              ui.icon("waveform", { size: 20, color: "icon-weak" }),
              ui.text(t("ui.empty"), { size: 13, weight: "medium", color: "text-strong" }),
              ui.text(can.ok ? t("ui.emptyDetail") : can.reason, {
                w: "full",
                size: 12,
                color: "text-weak",
                textAlign: "center",
                wrap: true,
              }),
            ])
        return ui.col({ w: "full", h: "full", role: "region", label: t("ui.transcript") }, [
          header,
          ui.box({ w: "full", h: 1, fill: "border-weak" }),
          body,
        ])
      },
    )
  }

  function dispose() {
    disposed = true
    clearTimeout(lapse)
    offChange()
    offLocale.Disconnect()
    voicePanel.dispose()
  }

  return {
    button,
    strip,
    arm,
    transcript,
    openVoices: () => openVoices("opencode-sayso-more"),
    dispose,
  }
}

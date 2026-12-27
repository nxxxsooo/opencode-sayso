/** The voice panel above the strip: speed, the voices, and the way to all settings. */
import ui from "@opencode/ui"

import { SPEED, clampSpeed, settling, speedText } from "../settings"
import type { Settings, SettingsKey } from "../settings"
import { CARD_H, voiceCards, type CardActions } from "./cards"
import type { Translate, VoiceCard } from "./model"

export const VOICE_POPOVER = "voices"
const WIDTH = 440
/** In a narrow window the panel has one column of cards. */
const NARROW_WIDTH = 340
/** Three rows of cards, and the top of the next to show that more scroll. */
const CARDS_H = 3 * CARD_H + 3 * 8 + 12

export interface VoicePanelSource extends CardActions {
  settings(): Settings
  onSettings(next: Settings, changed: SettingsKey[]): void
  openPage(): void
  voices(): VoiceCard[]
  /** The window is narrow. */
  narrow(): boolean
}

const label = (text: string) => ui.text(text, { size: 13, weight: "medium", color: "text-strong", noWrap: true })

/** The speed slider with its value, which is applied once it rests. */
export function speedRow(source: Pick<VoicePanelSource, "settings" | "onSettings">, t: Translate, redraw: () => void) {
  /** The speed under the pointer while the slider is dragged. */
  let dragged: number | undefined
  const set = settling(
    (speed) => {
      const current = source.settings()
      if (speed === current.speed) return
      source.onSettings({ ...current, speed }, ["speed"])
      redraw()
    },
    (ms, run) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
  )
  return {
    render: (view: View, key: string) =>
      ui.row({ w: "full", gap: 12, align: "center", role: "group", label: t("ui.speed") }, [
        label(t("ui.speed")),
        ui.slider({
          key,
          grow: 1,
          value: dragged ?? source.settings().speed,
          ...SPEED,
          onChange: view.Handler((event) => {
            if (event.numberValue === undefined) return
            const value = clampSpeed(event.numberValue)
            dragged = event.committed ? undefined : value
            set.change(value, !!event.committed)
            redraw()
          }),
        }),
        ui.box({ w: 36 }, [
          ui.text(speedText(dragged ?? source.settings().speed), { size: 12, color: "text-weak", noWrap: true }),
        ]),
      ]),
    stop: set.stop,
  }
}

export function createVoicePanel(ctx: WindowContext, source: VoicePanelSource) {
  const I18n = ctx.GetService("I18n")
  const changed = ctx.CreateSignal()
  const t: Translate = (key, variables) => I18n.T(key, variables)
  const speed = speedRow(source, t, () => changed.Fire())

  function render(view: View) {
    const narrow = source.narrow()
    return view.Memo("opencode-sayso-voice-panel", `${changed.Version()}:${I18n.Locale().id}:${narrow}`, () => {
      const cards = source.voices()
      return ui.col(
        {
          key: "opencode-sayso-voice-panel",
          w: narrow ? NARROW_WIDTH : WIDTH,
          pad: 12,
          gap: 12,
          radius: 10,
          fill: "surface-1",
          border: "border-base",
          shadow: "floating",
          role: "region",
          label: t("ui.voices"),
        },
        [
          speed.render(view, "opencode-sayso-voice-speed"),
          cards.length
            ? ui.col({ key: "opencode-sayso-voice-cards", w: "full", maxH: CARDS_H, scrollY: true }, [
                voiceCards(view, { prefix: "opencode-sayso-voice", cards, t, actions: source }),
              ])
            : ui.text(t("page.empty"), { w: "full", size: 12, color: "text-weak", wrap: true }),
          ui.box({ w: "full", h: 1, fill: "border-weak" }),
          ui.row({ w: "full", justify: "end" }, [
            ui.button({
              key: "opencode-sayso-voice-all",
              text: t("ui.allSettings"),
              size: "small",
              variant: "ghost-muted",
              onPress: view.Handler(() => source.openPage()),
            }),
          ]),
        ],
      )
    })
  }

  const popover = ctx.AddPopover({ id: VOICE_POPOVER, render })

  return {
    refresh: () => changed.Fire(),
    dispose() {
      speed.stop()
      popover.Withdraw()
    },
  }
}

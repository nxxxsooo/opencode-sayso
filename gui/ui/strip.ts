/** What the strip above the composer is made of: a call and a meeting are two states of it. */
import ui from "@opencode/ui"

import { BUDDY_BOX, BUDDY_H, BUDDY_W } from "./buddy"
import type { Shape } from "./buddy"
import type { Tone } from "./model"

/** The height of the strip's line where it has no buttons, which the character must not raise. */
const METER_H = 20

export const INK: Record<Tone, SemanticToken> = {
  neutral: "accent",
  success: "status-success",
  warning: "status-warning",
  danger: "status-danger",
}

export const press = (view: View, run: () => void) => view.Handler(() => run())

/** What the strip's icon buttons lie on at rest, which is nothing: hover, press and focus show them. */
const GROUNDS: Partial<Record<"plain" | "muted" | "hangUp", Color>> = {}

/** The strip's icon buttons: one frame and size for all of them. */
export function framed(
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

export const textButton = (
  view: View,
  key: string,
  text: string,
  run: () => void,
  extra: Partial<UiButtonProps> = {},
) => ui.button({ key, text, size: "small", variant: "ghost", onPress: press(view, run), ...extra })

// The figure at the head of the strip is as wide in every state, so that the title does not move.
const figure = (child: UiNode) => ui.box({ w: BUDDY_W, h: METER_H }, [child])
const centred = (child: UiNode) =>
  figure(ui.box({ pin: { left: 0, top: 0 }, w: 28, h: METER_H, center: true }, [child]))

export const busyFigure = () => centred(ui.loader({}))
export const errorFigure = () => centred(ui.icon("warning", { size: 16, color: "status-danger" }))
export const character = (shapes: Shape[], label: string, help?: string) =>
  figure(
    ui.canvas({
      pin: { left: 0, top: (METER_H - BUDDY_H) / 2 },
      w: BUDDY_W,
      h: BUDDY_H,
      viewBox: BUDDY_BOX,
      role: "img",
      label,
      help,
      shapes,
    }),
  )

/** What a box holds; nothing where there is nothing to say. */
type Child = UiNode | null

export const buttonRow = (buttons: UiNode[]) => ui.row({ gap: 6, align: "center", justify: "end", wrap: true }, buttons)

/** The state's title, a quiet note beside it and, at the end, what can be done. */
export function headRow(
  indicator: UiNode,
  title: { text: string; tone: Tone; help?: string },
  note: Child,
  buttons: Child,
) {
  return ui.row({ key: "opencode-sayso-head", w: "full", gap: 8, align: "center", justify: "end" }, [
    indicator,
    ui.row({ grow: 1, shrink: true, minW: 0, gap: 6, align: "center", role: "status", label: title.text }, [
      // Beside a note it is the note that gives way, never the state.
      ui.text(title.text, {
        ...(note ? { noWrap: true } : { shrink: true, minW: 0, truncate: true }),
        size: 13,
        weight: "medium",
        color: title.tone === "danger" ? "status-danger" : "text-strong",
        help: title.help,
      }),
      note,
    ]),
    buttons,
  ])
}

export const noteText = (text: string, help?: string) =>
  ui.text(text, { shrink: true, minW: 0, size: 12, color: "text-weak", truncate: true, help })

/** What the user has to read and act on, which may wrap. */
export const messageText = (text: string) =>
  ui.text(text, { w: "full", size: 12, lineHeight: 17, color: "text-base", wrap: true })

export function stripFrame(
  view: View,
  key: string,
  tone: Tone,
  label: string,
  children: Child[],
  extra: Partial<UiBoxProps> = {},
) {
  return ui.col(
    {
      key,
      w: "full",
      mb: 8,
      px: 12,
      py: 6,
      gap: 6,
      radius: 10,
      // The input box's ground, border and shadow.
      fill: view.dark ? "surface-1" : "bg-base",
      border: tone === "warning" || tone === "danger" ? INK[tone] : undefined,
      shadow: "raised",
      role: "region",
      label,
      ...extra,
    },
    children,
  )
}

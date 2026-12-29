/** What the strip above the composer is made of: a call and a meeting are two states of it. */
import ui from "@opencode/ui"

import { BUDDY_H, BUDDY_W, PAIR_W, boxOf } from "./buddy"
import type { Shape } from "./buddy"
import { tipLines, type Tone } from "./model"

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
  extra: Partial<UiFrameProps> & {
    kind?: keyof typeof GROUNDS
    ink?: Color
    /** Lies raised off the strip at rest: the button that is to be found at once. */
    raised?: boolean
    /** A mark of a character or two in the button's corner. */
    mark?: string
  } = {},
) {
  const { kind = "plain", ink = "icon-base", raised, mark, ...more } = extra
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
    [
      ui.icon(icon, { size: 16, color: ink }),
      mark
        ? ui.box({ pin: { right: 3, bottom: 1 } }, [
            ui.text(mark, { size: 9, lineHeight: 11, weight: "medium", tabular: true, color: ink }),
          ])
        : null,
    ],
  )
  if (raised) return ui.box({ radius: 8, fill: view.dark ? "surface-2" : "bg-base", shadow: "raised" }, [button])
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

// The figure at the head of the strip is as wide in every state of a call, or of a meeting, so that
// what follows it does not move.
const figure = (child: UiNode, w = BUDDY_W) => ui.box({ w, h: METER_H }, [child])
const centred = (child: UiNode, w?: number) =>
  figure(ui.box({ pin: { left: 0, top: 0 }, w: w ?? 28, h: METER_H, center: true }, [child]), w)

/** Only a call waits this way, so it is as wide as the call's two characters. */
export const busyFigure = () => centred(ui.loader({}), PAIR_W)
export const errorFigure = (w?: number) => centred(ui.icon("warning", { size: 16, color: "status-danger" }), w)
export const character = (shapes: Shape[], label: string, help?: string, w = BUDDY_W, helpSide?: Side) =>
  figure(
    ui.canvas({
      pin: { left: 0, top: (METER_H - BUDDY_H) / 2 },
      w,
      h: BUDDY_H,
      viewBox: boxOf(w),
      role: "img",
      label,
      help,
      helpSide,
      shapes,
    }),
    w,
  )

/** What a box holds; nothing where there is nothing to say. */
type Child = UiNode | null

export const buttonRow = (buttons: UiNode[]) => ui.row({ gap: 6, align: "center", justify: "end", wrap: true }, buttons)

/**
 * The state's title, a quiet note beside it and, at the end, what can be done. A `quiet` title is
 * told by the characters: it is only the row's label, and the note has its room.
 */
export function headRow(
  indicator: UiNode,
  title: { text: string; tone: Tone; help?: string; quiet?: boolean },
  note: Child,
  buttons: Child,
) {
  return ui.row({ key: "opencode-sayso-head", w: "full", gap: 8, align: "center", justify: "end" }, [
    indicator,
    ui.row({ grow: 1, shrink: true, minW: 0, gap: 6, align: "center", role: "status", label: title.text }, [
      // Beside a note it is the note that gives way, never the state.
      title.quiet
        ? null
        : ui.text(title.text, {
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

export const noteText = (text: string, help?: string, helpSide?: Side) =>
  ui.text(text, { shrink: true, minW: 0, size: 12, color: "text-weak", truncate: true, help, helpSide })

/**
 * What the user says, on one line that keeps its newest words: the host has no ellipsis for a
 * text's start, so the line stands at the end of a clipped row, and while it is shorter than that
 * the box around it fills the row and it starts at the left. The tooltip has all of it.
 */
export const wordsText = (text: string) =>
  ui.row({ grow: 1, shrink: true, minW: 0, clip: true, justify: "end", help: tipLines(text), helpSide: "top" }, [
    ui.row({ grow: 1, shrink: false }, [
      ui.text(text.replace(/\s+/g, " "), { noWrap: true, size: 12, color: "text-weak" }),
    ]),
  ])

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

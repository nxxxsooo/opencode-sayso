/** Coloured text as plain data, so that what a view says can be tested without a screen. */
import { INK, inks, markColors, ORANGE, type Inks, type Mode, type Rgb } from "./brand"
import { core } from "./core"

export interface Span {
  text: string
  /** A colour of the words, the character's face, or the opening or closing quotation mark. */
  tone: keyof Inks | "face" | "open" | "close"
  bold?: boolean
}

export const span = (text: string, tone: Span["tone"] = "muted", bold = false): Span => ({
  text,
  tone,
  ...(bold ? { bold } : {}),
})

export const quoted = (text: string, bold = false): Span[] => [
  span("“", "open", true),
  span(text, "text", bold),
  span("”", "close", true),
]

export const widthOf = (spans: readonly Span[]) => spans.reduce((sum, item) => sum + Bun.stringWidth(item.text), 0)

/** The spans as OpenTUI takes them. */
export function styled(spans: readonly Span[], mode: Mode) {
  const { RGBA, StyledText, TextAttributes } = core()
  const colour = (rgb: Rgb) => RGBA.fromInts(rgb[0], rgb[1], rgb[2], 255)
  const [opening, closing] = markColors(mode)
  const tones = { ...inks(mode), face: INK, open: opening, close: closing }
  return new StyledText(
    spans.map((item) => ({
      __isChunk: true as const,
      text: item.text,
      fg: colour(tones[item.tone]),
      ...(item.tone === "face" ? { bg: colour(ORANGE) } : {}),
      ...(item.bold ? { attributes: TextAttributes.BOLD } : {}),
    })),
  )
}

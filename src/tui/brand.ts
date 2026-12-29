/**
 * Say So's colours in the terminal. The character keeps the brand's own; the words take a set
 * per theme mode, so that they read on a dark and on a light ground alike. The ground itself
 * is the terminal's.
 */
export type Rgb = readonly [number, number, number]
export type Mode = "dark" | "light"

export const ORANGE: Rgb = [255, 106, 61]
export const INK: Rgb = [20, 16, 58]
export const CREAM: Rgb = [255, 246, 234]
export const PINK: Rgb = [255, 158, 203]
export const LIME: Rgb = [201, 241, 61]
export const VIOLET: Rgb = [106, 76, 214]

/** What words are coloured by: who says them and how much they matter. */
export interface Inks {
  text: Rgb
  muted: Rgb
  faint: Rgb
  /** The user, and what is well. */
  you: Rgb
  /** What is read aloud. */
  read: Rgb
  warn: Rgb
  error: Rgb
}

const DARK: Inks = {
  text: CREAM,
  muted: [180, 172, 200],
  faint: [116, 109, 138],
  you: LIME,
  read: ORANGE,
  warn: [255, 196, 87],
  error: [255, 100, 128],
}

const LIGHT: Inks = {
  text: INK,
  muted: [86, 80, 116],
  faint: [142, 136, 166],
  you: VIOLET,
  read: [214, 72, 30],
  warn: [150, 96, 0],
  error: [188, 30, 70],
}

export const inks = (mode: Mode) => (mode === "dark" ? DARK : LIGHT)
/** What stands beside the character, on the terminal's own background. */
export const sideColor = (mode: Mode) => (mode === "dark" ? LIME : VIOLET)
/** The opening and the closing quotation mark, as in the brand's dark and light marks. */
export const markColors = (mode: Mode): readonly [Rgb, Rgb] => (mode === "dark" ? [ORANGE, LIME] : [INK, ORANGE])

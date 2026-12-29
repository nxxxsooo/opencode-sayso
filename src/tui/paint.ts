/**
 * Draws a frame of the character into a transparent RGBA buffer: smooth shapes in the brand's
 * units for terminals that show images, and a picture made for its own pixel grid for
 * half-block characters, which a scaled-down drawing would turn to mush.
 */
import { CREAM, INK, markColors, ORANGE, PINK, sideColor, type Rgb } from "./brand"
import { reach, LEVELS, type Frame } from "./character"

type Point = readonly [number, number]
type Place = (x: number, y: number) => Point

const MOUTH = [0.55, 0.85, 1, 0.85, 0.55]

function cubic(a: Point, b: Point, c: Point, d: Point, steps = 16): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps
    const u = 1 - t
    const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    return [p * a[0] + q * b[0] + r * c[0] + s * d[0], p * a[1] + q * b[1] + r * c[1] + s * d[1]] as Point
  })
}

/** Points on an ellipse from one angle to another, in degrees, clockwise on screen. */
function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number): Point[] {
  const steps = Math.max(6, Math.ceil(Math.abs(to - from) / 9))
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = ((from + ((to - from) * i) / steps) * Math.PI) / 180
    return [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)] as Point
  })
}

const ellipse = (cx: number, cy: number, rx: number, ry: number) => arc(cx, cy, rx, ry, 0, 360)

/** A line with round ends, `w` wide: the hull of a circle at each end. */
function capsule(a: Point, b: Point, w: number): Point[] {
  const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
  const r = w / 2
  return [...arc(b[0], b[1], r, r, angle - 90, angle + 90), ...arc(a[0], a[1], r, r, angle + 90, angle + 270)]
}

/** The speech bubble of the brand's character, in its 512 units. */
const BUBBLE: Point[] = [
  ...arc(320, 196, 116, 116, 270, 360),
  ...arc(320, 276, 116, 116, 0, 90),
  [250, 392],
  [180, 446],
  ...cubic([180, 446], [167, 456], [148, 447], [148, 430]),
  ...cubic([148, 380], [105, 362], [76, 322], [76, 276]),
  ...arc(192, 196, 116, 116, 180, 270),
]

/** The brand's quotation mark around (0, 0): as it is, the closing one; turned round, the opening one. */
const MARK: Point[] = [
  ...cubic([66, 0], [66, 62], [34, 108], [-18, 132]),
  ...cubic([-18, 132], [-34, 139], [-46, 122], [-34, 110]),
  ...cubic([-34, 110], [-18.65, 94.65], [-10.37, 81.65], [-7.35, 65.59]),
  ...arc(0, 0, 66, 66, 96.4, 360),
]

class Canvas {
  readonly pixels: Uint8Array
  private readonly cover: Float32Array

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Uint8Array(width * height * 4)
    this.cover = new Float32Array(width)
  }

  /** Fills a polygon over what is there, with soft edges. */
  fill(points: readonly Point[], color: Rgb, samples = 4) {
    let top = Infinity
    let bottom = -Infinity
    for (const point of points) {
      top = Math.min(top, point[1])
      bottom = Math.max(bottom, point[1])
    }
    const { cover, width, pixels } = this
    const crossings: number[] = []
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(this.height, Math.ceil(bottom)); y++) {
      cover.fill(0)
      let from = width
      let to = 0
      for (let s = 0; s < samples; s++) {
        const line = y + (s + 0.5) / samples
        crossings.length = 0
        for (let i = 0; i < points.length; i++) {
          const a = points[i]
          const b = points[(i + 1) % points.length]
          if (a[1] <= line === b[1] <= line) continue
          crossings.push(a[0] + ((line - a[1]) / (b[1] - a[1])) * (b[0] - a[0]))
        }
        crossings.sort((a, b) => a - b)
        for (let i = 0; i + 1 < crossings.length; i += 2) {
          const left = Math.max(0, crossings[i])
          const right = Math.min(width, crossings[i + 1])
          if (right <= left) continue
          from = Math.min(from, Math.floor(left))
          to = Math.max(to, Math.ceil(right))
          for (let x = Math.floor(left); x < right; x++)
            cover[x] += (Math.min(right, x + 1) - Math.max(left, x)) / samples
        }
      }
      for (let x = from; x < to; x++) {
        const alpha = Math.min(1, cover[x])
        if (alpha <= 0) continue
        const o = (y * width + x) * 4
        const under = (pixels[o + 3] / 255) * (1 - alpha)
        const total = alpha + under
        for (let c = 0; c < 3; c++) pixels[o + c] = Math.round((color[c] * alpha + pixels[o + c] * under) / total)
        pixels[o + 3] = Math.round(total * 255)
      }
    }
  }
}

/** The part of the brand's units a picture shows: the bubble, and a margin each side for what stands there. */
const VIEW = { x: -76, y: 48, w: 664, h: 432 }

export function paintImage(frame: Frame, width: number, height: number) {
  const canvas = new Canvas(width, height)
  const scale = Math.min(width / VIEW.w, height / VIEW.h)
  const left = (width - VIEW.w * scale) / 2 - VIEW.x * scale
  const top = (height - VIEW.h * scale) / 2 - VIEW.y * scale
  const flat: Place = (x, y) => [left + x * scale, top + y * scale]

  const { mood, beat } = frame
  const v = frame.level / LEVELS
  // It hops with what it reads, and tilts its head to listen.
  const air = mood === "reading" ? Math.abs(Math.sin((beat / 7) * Math.PI)) : 0
  const jump = -34 * air * v
  const squash = mood === "reading" ? (1 - air) * v : 0
  const tilt = mood === "hearing" ? -7 + 2.5 * v * Math.sin((beat / 8) * Math.PI * 2) : mood === "listening" ? -7 : 0
  const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)]
  const face: Place = (x, y) => {
    const [dx, dy] = [(x - 256) * (1 + 0.06 * squash), (y - 446) * (1 - 0.07 * squash)]
    return flat(256 + dx * cos - dy * sin, 446 + jump + dx * sin + dy * cos)
  }

  const fill = (points: Point[], color: Rgb, at = face) =>
    canvas.fill(
      points.map(([x, y]) => at(x, y)),
      color,
    )
  const stroke = (points: Point[], w: number, color: Rgb, at = face) => {
    for (let i = 1; i < points.length; i++) fill(capsule(points[i - 1], points[i], w), color, at)
  }
  const dot = (x: number, y: number, r: number, color: Rgb, at = face) => fill(ellipse(x, y, r, r), color, at)

  fill(BUBBLE, ORANGE)
  fill(ellipse(134, 262, 27, 16), PINK)
  fill(ellipse(378, 262, 27, 16), PINK)

  for (const eye of [187, 325]) {
    if (mood === "muted" || mood === "ending")
      stroke(
        [
          [eye - 27, 208],
          [eye + 27, 208],
        ],
        17,
        INK,
      )
    else if (mood === "reading")
      stroke(cubic([eye - 27, 216], [eye - 9, 188], [eye + 9, 188], [eye + 27, 216]), 17, INK)
    else if (mood === "error") {
      stroke(
        [
          [eye - 22, 186],
          [eye + 22, 228],
        ],
        17,
        INK,
      )
      stroke(
        [
          [eye + 22, 186],
          [eye - 22, 228],
        ],
        17,
        INK,
      )
    } else {
      const wide = mood === "hearing" || mood === "asking"
      const big = wide || mood === "listening"
      const ahead = mood === "working" ? [-22, 4, 22, 4][beat] : mood === "sending" ? 22 : 0
      const y = mood === "working" ? 196 : big ? 202 : 206
      const [rx, ry] = wide ? [31, 41] : big ? [28, 37] : [24, 33]
      fill(ellipse(eye + ahead, y, rx, frame.blink ? 6 : ry), INK)
      if (!frame.blink) dot(eye + ahead + 8, y - 12, wide ? 10 : 8, CREAM)
    }
  }
  if (mood === "working") stroke(cubic([163, 148], [178, 136], [196, 134], [213, 144]), 13, INK)
  if (mood === "asking") {
    stroke(cubic([160, 140], [174, 128], [196, 126], [212, 134]), 13, INK)
    stroke(cubic([300, 134], [316, 126], [338, 128], [352, 140]), 13, INK)
  }

  if (mood === "asking") fill(ellipse(257, 310, 24, 28), INK)
  else
    MOUTH.forEach((weight, index) => {
      const x = 193 + index * 32
      // At rest the five dots make a smile.
      const smile = [280, 292, 297, 292, 280][index]
      let h = 18
      let y = smile
      if (mood === "reading") {
        h = 18 + 84 * reach(frame, weight, index)
        y = [287, 296, 302, 296, 287][index]
      } else if (mood === "muted") y = 292
      else if (mood === "error") y = [306, 290, 285, 290, 306][index]
      else if (mood === "connecting") {
        const up = index === beat
        y = up ? 272 : 292
        h = up ? 34 : 18
      }
      fill(capsule([x, y - (h - 18) / 2], [x, y + (h - 18) / 2], 18), INK)
    })

  const side = sideColor(frame.dark ? "dark" : "light")
  // What the user says stands beside it, not in its mouth.
  if (mood === "listening" || mood === "hearing") {
    for (const [index, weight] of [0.55, 0.85, 1, 0.85].entries()) {
      const h = 6 + 170 * reach(frame, weight, index)
      const x = 470 + index * 30
      fill(capsule([x, 236 - h / 2], [x, 236 + h / 2], 19), side, flat)
    }
  }
  if (mood === "sending") for (let i = 0; i < 3; i++) dot(478 + i * 40, 236, i === beat ? 19 : 11, side, flat)
  if (mood === "asking") {
    stroke(
      [...arc(512, 176, 36, 36, 180, 405), ...cubic([537, 201], [524, 214], [512, 220], [512, 250])],
      26,
      side,
      flat,
    )
    dot(512, 300, 18, side, flat)
  }
  if (mood === "reading") {
    // Around what is being said, as on the brand's cover.
    const [opening, closing] = markColors(frame.dark ? "dark" : "light")
    fill(
      MARK.map(([x, y]) => [8 - x * 0.62, 152 - y * 0.62] as Point),
      opening,
      flat,
    )
    fill(
      MARK.map(([x, y]) => [504 + x * 0.62, 344 + y * 0.62] as Point),
      closing,
      flat,
    )
  }
  return canvas.pixels
}

/** Half-block pictures are at most this many pixels wide: the character and what stands beside it. */
export const PIXEL_WIDTH = 32
/** The character's own grid. Smaller slots get only its face. */
const SPRITE = 24

/** `.` is nothing, `#` the colour given. */
type Art = readonly string[]

const EYES = {
  open: ["###", "###", "###", "###"],
  big: ["###", "###", "###", "###", "###"],
  blink: ["###"],
  shut: ["####"],
  happy: [".##.", "#..#"],
  cross: ["#.#", ".#.", "#.#"],
} satisfies Record<string, Art>
const QUESTION: Art = [".##.", "#..#", "...#", "..#.", "....", "..#."]
/** A solid round head and a curved tail: the head low for the opening mark, high for the closing one. */
const OPENING: Art = ["..###", ".###.", "###..", "####.", "#####", "#####", ".###."]
const CLOSING: Art = OPENING.map((line) => [...line].toReversed().join("")).toReversed()

export function paintPixels(frame: Frame, width: number, height: number) {
  const pixels = new Uint8Array(width * height * 4)
  const set = (x: number, y: number, color: Rgb) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    pixels.set([color[0], color[1], color[2], 255], (y * width + x) * 4)
  }
  const stamp = (art: Art, x: number, y: number, color: Rgb) =>
    art.forEach((line, dy) => {
      for (let dx = 0; dx < line.length; dx++) if (line[dx] === "#") set(x + dx, y + dy, color)
    })
  const { mood, beat } = frame

  if (width < SPRITE || height < SPRITE) {
    if (width >= 14 && height >= 12) small(frame, width, height, set, stamp)
    else mini(frame, width, height, stamp)
    return pixels
  }

  const left = Math.floor((width - SPRITE) / 2)
  const above = Math.floor((height - SPRITE) / 2)
  const jump = mood === "reading" && frame.level > 2 && beat % 4 < 2 ? -1 : 0
  const x0 = left + 2
  const y0 = above + 2 + jump
  // The head leans while it listens: its upper half moves over by a pixel.
  const lean = mood === "listening" || mood === "hearing" ? -1 : 0
  const put = (x: number, y: number, color: Rgb) => set(x0 + x + (y < 9 ? lean : 0), y0 + y, color)
  const art = (lines: Art, x: number, y: number, color: Rgb) =>
    lines.forEach((line, dy) => {
      for (let dx = 0; dx < line.length; dx++) if (line[dx] === "#") put(x + dx, y + dy, color)
    })

  // The bubble, row by row: how far each row is set in from the sides, and the tail below.
  const inset = [5, 3, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 3, 5]
  inset.forEach((n, y) => {
    for (let x = n; x < 20 - n; x++) put(x, y, ORANGE)
  })
  art(["####", "###", "##"], 4, 17, ORANGE)
  art(["##"], 1, 9, PINK)
  art(["##"], 17, 9, PINK)

  for (const [eye, outer] of [
    [4, 0],
    [13, 1],
  ]) {
    if (mood === "muted" || mood === "ending") art(EYES.shut, eye - outer, 6, INK)
    else if (mood === "reading") art(EYES.happy, eye - outer, 5, INK)
    else if (mood === "error") art(EYES.cross, eye, 5, INK)
    else {
      const big = mood === "hearing" || mood === "asking"
      const ahead = mood === "working" ? [-1, 0, 1, 0][beat] : mood === "sending" ? 1 : 0
      if (frame.blink) art(EYES.blink, eye + ahead, 6, INK)
      else {
        const top = big ? 3 : 4
        art(big ? EYES.big : EYES.open, eye + ahead, top, INK)
        put(eye + ahead + 2, top, CREAM)
        if (big) put(eye + ahead + 1, top, CREAM)
      }
    }
  }
  if (mood === "working") art(["###"], 4, 2, INK)

  if (mood === "asking") art([".##.", "####", "####", ".##."], 8, 10, INK)
  else
    MOUTH.forEach((weight, index) => {
      const x = 6 + index * 2
      const smile = [11, 12, 13, 12, 11][index]
      let top = smile
      let h = 1
      if (mood === "reading") {
        h = Math.max(1, Math.round(7 * reach(frame, weight, index)))
        top = 12 - Math.floor(h / 2)
      } else if (mood === "muted") top = 12
      else if (mood === "error") top = [14, 13, 12, 13, 14][index]
      else if (mood === "connecting") {
        top = index === beat ? 10 : 12
        h = index === beat ? 3 : 1
      }
      for (let y = 0; y < h; y++) put(x, top + y, INK)
    })

  const side = sideColor(frame.dark ? "dark" : "light")
  const beside = x0 + 21
  const middle = above + 10
  if (mood === "listening" || mood === "hearing")
    [0.7, 1, 0.8].forEach((weight, index) => {
      const h = 1 + Math.round(10 * reach(frame, weight, index))
      for (let y = 0; y < h; y++) set(beside + index * 2, middle - Math.floor(h / 2) + y, side)
    })
  if (mood === "sending")
    for (let i = 0; i < 3; i++) {
      set(beside + i * 2, middle, side)
      if (i === beat) set(beside + i * 2, middle - 1, side)
    }
  if (mood === "asking") stamp(QUESTION, beside, above + 4, side)
  if (mood === "reading") {
    const [opening, closing] = markColors(frame.dark ? "dark" : "light")
    stamp(OPENING, x0 - 6, above + 1, opening)
    stamp(CLOSING, x0 + 21, above + 15, closing)
  }
  return pixels
}

type Put = (x: number, y: number, color: Rgb) => void
type Stamp = (art: Art, x: number, y: number, color: Rgb) => void

const closed = (frame: Frame) => frame.mood === "muted" || frame.mood === "ending"

/** The sidebar's: 14 pixels wide and 12 high, with a column beside it for what stands there. */
function small(frame: Frame, width: number, height: number, set: Put, stamp: Stamp) {
  const { mood, beat } = frame
  const x = Math.max(0, Math.floor((width - 16) / 2))
  const y = Math.floor((height - 12) / 2)
  const art = (lines: Art, dx: number, dy: number, color: Rgb) => stamp(lines, x + dx, y + dy, color)
  for (const [row, inset] of [2, 1, 0, 0, 0, 0, 0, 0, 1, 2].entries())
    art(["#".repeat(14 - 2 * inset)], inset, row, ORANGE)
  art(["###", "#"], 2, 10, ORANGE)
  for (const dx of [1, 12]) art(["#"], dx, 5, PINK)

  const ahead = mood === "working" ? [-1, 0, 1, 0][beat] : mood === "sending" ? 1 : 0
  for (const dx of [3, 9]) {
    if (closed(frame) || frame.blink) art(["###"], dx - (dx < 7 ? 1 : 0), 3, INK)
    else if (mood === "reading") art([".#.", "#.#"], dx - (dx < 7 ? 1 : 0), 2, INK)
    else if (mood === "error") art(EYES.cross, dx - (dx < 7 ? 1 : 0), 2, INK)
    else {
      const tall = mood === "hearing" || mood === "asking"
      art(Array<string>(tall ? 4 : 3).fill("##"), dx + ahead, tall ? 1 : 2, INK)
      set(x + dx + ahead + 1, y + (tall ? 1 : 2), CREAM)
    }
  }
  if (mood === "working") art(["###"], 3, 0, INK)

  if (mood === "reading") art(Array<string>(1 + Math.round((frame.level / LEVELS) * 2)).fill("####"), 5, 6, INK)
  else if (mood === "asking") art(["##", "##"], 6, 6, INK)
  else if (mood === "error") art([".####.", "#....#"], 4, 6, INK)
  else if (mood === "muted") art(["######"], 4, 7, INK)
  else if (mood === "connecting") {
    art(["#.#.#"], 5, 7, INK)
    art(["#"], 5 + 2 * (beat % 3), 6, INK)
  } else art(["#....#", ".####."], 4, 6, INK)

  const side = sideColor(frame.dark ? "dark" : "light")
  if (mood === "listening" || mood === "hearing") {
    const tall = 1 + Math.round((frame.level / LEVELS) * 5)
    art(Array<string>(tall).fill("#"), 15, 5 - Math.floor(tall / 2), side)
  }
  if (mood === "sending") art(["#"], 15, 3 + beat * 2, side)
  if (mood === "asking") art(["#", "#", ".", "#"], 15, 1, side)
}

/** The strip's: seven pixels by six, eyes and a mouth. */
function mini(frame: Frame, width: number, height: number, stamp: Stamp) {
  const { mood } = frame
  const x = Math.floor((width - 7) / 2)
  const y = Math.floor((height - 6) / 2)
  const art = (lines: Art, dx: number, dy: number, color: Rgb) => stamp(lines, x + dx, y + dy, color)
  art([".#####.", "#######", "#######", "#######", ".#####.", ".#"], 0, 0, ORANGE)

  // Six rows: orange, eyes, orange, mouth, orange, tail. Ink that reaches the edge is lost in a
  // dark terminal's background, and the bubble turns into a figure with legs.
  const ahead = mood === "sending" || (mood === "working" && frame.beat % 2 === 1)
  if (closed(frame) || frame.blink) art(["##.##"], 1, 1, INK)
  else if (mood === "reading" || mood === "error") art(["#...#"], 1, 1, INK)
  else art(["#.#"], ahead ? 3 : 2, 1, INK)

  if (mood === "error") art(["#.#"], 2, 3, INK)
  else if (mood === "connecting") art(["#"], 2 + (frame.beat % 3), 3, INK)
  else if (mood === "asking" || (mood === "reading" && frame.level <= 2)) art(["#"], 3, 3, INK)
  else art(["###"], 2, 3, INK)
}

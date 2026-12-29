/**
 * The Say So character of the strip, as canvas shapes: a message bubble whose mouth is five bars.
 * A call has two, facing each other: the assistant and, mirrored, the user. A picture depends on
 * nothing but what is passed in, so it can be tested outside the app.
 */
import type { StripView } from "./model"

/** In points. It is taller than the strip's line and reaches out of it, as the buttons do. */
export const BUDDY_W = 48
export const BUDDY_H = 32
/** As wide as a call's two characters. */
export const PAIR_W = 62
/** The bubble is drawn on 32 units, which are 28 points. */
const SCALE = 28 / 32
export const boxOf = (width: number) => [width / SCALE, BUDDY_H / SCALE]
/** Room around the bubble for its hop and its tilt. */
const LEFT = 1
const TOP = 2.5

const ORANGE = "#ff6a3d"
const INK = "#14103a"
const LIME = "#c9f13d"
const VIOLET = "#4a1fd6"
const CREAM = "#fff6ea"
/** The dots beside a character that listens, in a meeting. */
const DOTS = 4

/** The loop that calls this runs at this rate. */
export const FPS = 12
/** A blink is the last frames of this many. */
const BLINK_EVERY = 43
const BLINK = 2
/** The user's character blinks this many frames off the assistant's, so never with it. */
const APART = 21

export type Pose = "listen" | "read" | "work" | "rest"

export interface Look {
  pose: Pose
  muted: boolean
  dark: boolean
  /** The user's character: its own colours, mirrored at the right end of the pair. */
  you?: boolean
}

export interface Shape {
  kind: "path"
  d: string
  fill?: `#${string}`
  stroke?: `#${string}`
  strokeWidth?: number
  cap?: "round"
}

/** Muted, only a reply that is being read still moves it. */
export function poseOf(shown: Pick<StripView, "indicator" | "muted">): Pose {
  if (shown.indicator === "voice") return "read"
  if (shown.muted) return "rest"
  return shown.indicator === "mic" ? "listen" : shown.indicator === "work" ? "work" : "rest"
}

type Point = (x: number, y: number) => [number, number]
/** A command and its points, as in SVG path data with absolute coordinates. */
type Segment = [string, ...number[]]

const round = (value: number) => Math.round(value * 100) / 100
const half = (value: number) => Math.round(value * 2) / 2

function path(segments: Segment[], at: Point) {
  return segments
    .map(([command, ...values]) => {
      const points: number[] = []
      for (let i = 0; i < values.length; i += 2) points.push(...at(values[i], values[i + 1]).map(round))
      return command + points.join(" ")
    })
    .join("")
}

/** How far along the tangent a control point lies for a quarter of an ellipse. */
const K = 0.5523

function ellipse(x: number, y: number, rx: number, ry: number): Segment[] {
  const [a, b] = [rx * K, ry * K]
  return [
    ["M", x + rx, y],
    ["C", x + rx, y + b, x + a, y + ry, x, y + ry],
    ["C", x - a, y + ry, x - rx, y + b, x - rx, y],
    ["C", x - rx, y - b, x - a, y - ry, x, y - ry],
    ["C", x + a, y - ry, x + rx, y - b, x + rx, y],
    ["Z"],
  ]
}

/** An upright bar with round ends, `h` high around `y`. */
function bar(x: number, y: number, w: number, h: number): Segment[] {
  const r = w / 2
  const k = r * K
  const top = y - h / 2 + r
  const end = y + h / 2 - r
  return [
    ["M", x, top],
    ["C", x, top - k, x + r - k, top - r, x + r, top - r],
    ["C", x + r + k, top - r, x + w, top - k, x + w, top],
    ["L", x + w, end],
    ["C", x + w, end + k, x + r + k, end + r, x + r, end + r],
    ["C", x + r - k, end + r, x, end + k, x, end],
    ["Z"],
  ]
}

const BUBBLE: Segment[] = [
  ["M", 9, 2],
  ["L", 23, 2],
  ["C", 27.14, 2, 30.5, 5.36, 30.5, 9.5],
  ["L", 30.5, 18.5],
  ["C", 30.5, 22.64, 27.14, 26, 23, 26],
  ["L", 14.5, 26],
  ["L", 9.2, 30.3],
  ["C", 8.3, 31, 7.2, 30.4, 7.2, 29.3],
  ["L", 7.2, 25.7],
  ["C", 3.86, 24.87, 1.5, 21.94, 1.5, 18.5],
  ["L", 1.5, 9.5],
  ["C", 1.5, 5.36, 4.86, 2, 9, 2],
  ["Z"],
]

const EYES = [9.5, 22.5]
const MOUTH = [0.55, 0.85, 1, 0.85, 0.55]

/** Where what neither hops nor tilts is drawn. */
const flat: Point = (x, y) => [LEFT + x, TOP + y]

/**
 * `level` is what its owner says, from 0 to 1, and `frame` counts the frames since the loop
 * started. Both are 0 in silence and under reduced motion.
 */
export function buddy(look: Look, level: number, frame: number): Shape[] {
  const { pose, muted, you } = look
  const body = you ? (look.dark ? LIME : VIOLET) : ORANGE
  const ink = you && !look.dark ? CREAM : INK
  const t = frame / FPS
  const v = Math.sqrt(Math.max(0, Math.min(1, level)))
  const reach = (weight: number, index: number) => v * weight * (0.82 + 0.18 * Math.sin(frame * 0.9 + index * 1.7))

  // It hops with what it reads, and tilts its head to listen.
  const air = Math.abs(Math.sin(t * 5.2))
  const jump = pose === "read" ? half(-3 * air * v) : 0
  const squash = pose === "read" ? half((1 - air) * v) : 0
  const tilt = pose === "listen" ? -7 : 0
  const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)]
  const face: Point = (x, y) => {
    const [dx, dy] = [(x - 16) * (1 + 0.06 * squash), (y - 28) * (1 - 0.07 * squash)]
    const across = LEFT + 16 + dx * cos - dy * sin
    return [you ? PAIR_W / SCALE - across : across, TOP + 28 + jump + dx * sin + dy * cos]
  }
  const fill = (segments: Segment[], color: `#${string}`, at = face): Shape => ({
    kind: "path",
    d: path(segments, at),
    fill: color,
  })
  const line = (segments: Segment[]): Shape => ({
    kind: "path",
    d: path(segments, face),
    stroke: ink,
    strokeWidth: 2.2,
    cap: "round",
  })

  const shapes: Shape[] = [fill(BUBBLE, body)]

  if (muted)
    shapes.push(
      ...[7, 20].map((x) =>
        line([
          ["M", x, 10],
          ["L", x + 5, 10],
        ]),
      ),
    )
  else if (pose === "read")
    shapes.push(
      ...[7, 20].map((x) =>
        line([
          ["M", x, 11],
          ["Q", x + 2.5, 7.2, x + 5, 11],
        ]),
      ),
    )
  else {
    const blink = frame % BLINK_EVERY >= BLINK_EVERY - BLINK
    const ahead = pose === "work" ? Math.round(Math.sin(t * 1.7)) * 1.6 : 0
    const y = pose === "listen" ? 9.5 : 10
    const ry = blink ? 0.5 : pose === "listen" ? 3.3 : 2.7
    for (const eye of EYES) {
      shapes.push(fill(ellipse(eye + ahead, y, 2.3, ry), ink))
      if (!blink) shapes.push(fill(ellipse(eye + ahead + 0.8, y - 1.1, 0.8, 0.8), ink === CREAM ? INK : "#ffffff"))
    }
  }

  MOUTH.forEach((weight, index) => {
    const h = 2.2 + (pose === "read" ? half(8.5 * reach(weight, index)) : 0)
    shapes.push(fill(bar(7.9 + index * 3.5, 18.5, 2.2, h), ink))
  })

  if (pose === "listen")
    for (let index = 0; index < DOTS; index++)
      shapes.push(fill(bar(36 + index * 4.5, 15, 2.6, 3), look.dark ? LIME : VIOLET, flat))
  return shapes
}

export interface Talk {
  /** What the assistant's character does. */
  pose: Pose
  /** The user is speaking. */
  talking: boolean
  /** The user's microphone is closed, which only the user's character shows. */
  muted: boolean
  dark: boolean
}

export const assistantPose = (shown: Pick<StripView, "indicator" | "working">): Pose =>
  shown.indicator === "voice" ? "read" : shown.working ? "work" : "rest"

/** The call's two characters: `said` is the level of what is read, `heard` of what the user says. */
export function pair(talk: Talk, said: number, heard: number, frame: number): Shape[] {
  const { pose, talking, muted, dark } = talk
  return [
    ...buddy({ pose, muted: false, dark }, said, frame),
    ...buddy({ pose: talking ? "read" : "rest", muted, dark, you: true }, heard, frame + APART),
  ]
}

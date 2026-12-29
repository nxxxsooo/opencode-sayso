import { describe, expect, test } from "bun:test"

import type { CallState } from "../gui/call/core"
import { CREAM, INK, LIME, ORANGE, type Rgb } from "../src/tui/brand"
import { faceOf, frameKey, frameOf, moodOf, type Mood } from "../src/tui/character"
import { paintImage, paintPixels } from "../src/tui/paint"

const NOW = 100_000
const live: CallState = {
  phase: "live",
  sessionID: "s",
  startedAt: 0,
  liveAt: 1000,
  muted: false,
  levels: { input: 0, sent: 0, speaker: 0 },
  entries: [],
  revision: 0,
}
const draft = (state: "speaking" | "holding" | "muted" | "parked") => ({ id: "d", state, text: "run the tests" })

const MOODS: Mood[] = [
  "connecting",
  "asking",
  "listening",
  "hearing",
  "sending",
  "working",
  "reading",
  "muted",
  "ending",
  "error",
]

describe("what the character is doing", () => {
  test.each([
    ["listening", {}],
    ["connecting", { phase: "connecting" }],
    ["connecting", { phase: "reconnecting" }],
    ["asking", { phase: "connecting", asking: "Terminal" }],
    ["hearing", { levels: { input: 0, sent: 0.5, speaker: 0 } }],
    ["hearing", { draft: draft("speaking") }],
    ["sending", { draft: draft("holding") }],
    ["sending", { draft: draft("parked") }],
    ["working", { mainActivity: "running a command" }],
    ["hearing", { mainActivity: "running a command", levels: { input: 0, sent: 0.5, speaker: 0 } }],
    ["reading", { spokeAt: NOW }],
    ["reading", { spokeAt: NOW, muted: true }],
    ["reading", { phase: "reading" }],
    ["muted", { muted: true, levels: { input: 0, sent: 0.5, speaker: 0 } }],
    ["muted", { muted: true, draft: draft("muted") }],
    ["ending", { phase: "closing" }],
    ["error", { phase: "error", error: "closed" }],
  ] as const)("%s for %o", (mood, patch) => {
    expect(moodOf({ ...live, ...patch }, NOW)).toBe(mood)
  })

  test("is nothing without a call", () => {
    expect(moodOf({ ...live, phase: "idle" }, NOW)).toBeUndefined()
  })
})

describe("frames", () => {
  test("stay the same while nothing is said, apart from a blink", () => {
    const keys = new Set(
      Array.from({ length: 300 }, (_, i) => frameKey({ ...frameOf("listening", i * 33, 0.8, true), blink: false })),
    )
    expect(keys.size).toBe(1)
  })

  test("change at most twelve times a second", () => {
    for (const mood of MOODS) {
      let changes = 0
      let last = ""
      for (let time = 0; time < 1000; time += 33) {
        const key = frameKey(frameOf(mood, time, 0.6, true))
        if (key !== last) changes++
        last = key
      }
      expect(changes).toBeLessThanOrEqual(13)
    }
  })

  test("only what is heard or read has a level", () => {
    expect(frameOf("reading", 0, 0.5, true).level).toBeGreaterThan(0)
    expect(frameOf("muted", 0, 0.5, true).level).toBe(0)
  })
})

const count = (pixels: Uint8Array, color: Rgb) => {
  let found = 0
  for (let i = 0; i < pixels.length; i += 4)
    if (pixels[i + 3] === 255 && color.every((value, c) => pixels[i + c] === value)) found++
  return found
}

describe.each([
  ["image", paintImage, 256, 192],
  ["half-blocks", paintPixels, 32, 24],
  ["the sidebar's half-blocks", paintPixels, 16, 12],
  ["the strip's half-blocks", paintPixels, 7, 6],
] as const)("the character as %s", (_, paint, width, height) => {
  const draw = (mood: Mood, level = 0, dark = true) => paint(frameOf(mood, 0, level, dark), width, height)

  test("is the orange bubble with ink eyes, on nothing", () => {
    for (const mood of MOODS) {
      const pixels = draw(mood)
      expect(count(pixels, ORANGE)).toBeGreaterThan((width * height) / 8)
      expect(count(pixels, INK)).toBeGreaterThan(2)
      for (const corner of [width - 1, width * height - 1]) expect(pixels[corner * 4 + 3]).toBe(0)
    }
  })
})

describe.each([
  ["image", paintImage, 256, 192],
  ["half-blocks", paintPixels, 32, 24],
] as const)("the %s picture", (_, paint, width, height) => {
  const draw = (mood: Mood, level = 0, dark = true) => paint(frameOf(mood, 0, level, dark), width, height)

  test("looks different for every mood", () => {
    expect(new Set(MOODS.map((mood) => Buffer.from(draw(mood)).toString("base64"))).size).toBe(MOODS.length)
  })

  test("moves with the sound", () => {
    for (const mood of ["hearing", "reading"] as const) expect(draw(mood, 0.8)).not.toEqual(draw(mood, 0))
  })

  test("shows what is heard in a colour that fits the theme", () => {
    expect(count(draw("hearing", 0.8), LIME)).toBeGreaterThan(0)
    expect(count(draw("hearing", 0.8, false), LIME)).toBe(0)
    expect(count(draw("muted"), CREAM)).toBe(0)
  })
})

test("the face is two cells in every mood", () => {
  for (const mood of MOODS) for (const time of [0, 200, 1000]) expect([...faceOf(mood, time)]).toHaveLength(2)
})

test("the sidebar's small picture tells the states of a call apart", () => {
  const moods: Mood[] = ["connecting", "asking", "listening", "working", "reading", "muted", "error"]
  const drawn = moods.map((mood) => Buffer.from(paintPixels(frameOf(mood, 0, 0.8, true), 16, 12)).toString("base64"))
  expect(new Set(drawn).size).toBe(moods.length)
})

test("the strip's small face keeps an unbroken orange outline with eyes and mouth inside it", () => {
  const [width, height] = [7, 6]
  const outlines = new Set<string>()
  for (const mood of MOODS)
    for (const time of [0, 100, 250, 400, 1000, 3000])
      for (const level of [0, 0.3, 1]) {
        const pixels = paintPixels(frameOf(mood, time, level, true), width, height)
        const at = (x: number, y: number) => pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4)
        const ink: [number, number][] = []
        let outline = ""
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            outline += at(x, y)[3] ? "#" : "."
            if (at(x, y)[0] === INK[0] && at(x, y)[2] === INK[2]) ink.push([x, y])
          }
        outlines.add(outline)
        // Eyes on one row and the mouth two below, with orange between, above and under them.
        expect([...new Set(ink.map(([, y]) => y))]).toEqual([1, 3])
        for (const [x, y] of ink)
          for (const [nx, ny] of [
            [x - 1, y],
            [x + 1, y],
            [x, y - 1],
            [x, y + 1],
          ]) {
            expect(nx >= 0 && nx < width && ny >= 0).toBe(true)
            expect(at(nx, ny)[3]).toBe(255)
          }
      }
  expect([...outlines]).toEqual([[".#####.", "#######", "#######", "#######", ".#####.", ".#....."].join("")])
})

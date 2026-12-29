import { afterEach, expect, test } from "bun:test"

import * as core from "@opentui/core"
import type { RGBA, TextRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"

import { useCore } from "../src/tui/core"
import { blockPicture, chooseKind, overlay, seen, type Picture } from "../src/tui/picture"

useCore(core)

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

test("a forced kind wins, and an unrecognised option hides the environment", () => {
  const host = { capabilities: { kitty_graphics: true }, writeOut: () => {} }
  const herdr = { HERDR_ENV: "1", HERDR_SOCKET_PATH: "/tmp/h", HERDR_PANE_ID: "p", TMUX: "1" }
  expect(chooseKind("herdr", herdr, host)).toEqual({ kind: "herdr", forced: "herdr" })
  expect(chooseKind("kitty", {}, host)).toEqual({ kind: "kitty", forced: "kitty" })
  expect(chooseKind("blocks", { OPENCODE_SAYSO_VISUAL: "kitty" }, host)).toEqual({ kind: "blocks", forced: "blocks" })
  expect(chooseKind("nope", { OPENCODE_SAYSO_VISUAL: "blocks" }, host).kind).toBe("kitty")
  expect(chooseKind(undefined, { OPENCODE_SAYSO_VISUAL: "blocks" }, host)).toEqual({ kind: "blocks", forced: "blocks" })
})

test("automatic is herdr, then kitty, then half blocks", () => {
  const herdr = { HERDR_ENV: "1", HERDR_SOCKET_PATH: "/tmp/h", HERDR_PANE_ID: "pane" }
  const kitty = { capabilities: { kitty_graphics: true }, writeOut: () => {} }
  expect(chooseKind(undefined, herdr, kitty).kind).toBe("herdr")
  expect(chooseKind(undefined, {}, kitty).kind).toBe("kitty")
  expect(chooseKind(undefined, {}, { capabilities: { kitty_graphics: false }, writeOut: () => {} }).kind).toBe("blocks")
  expect(chooseKind(undefined, {}, { capabilities: null }).kind).toBe("blocks")
})

test("herdr needs all three variables, and not a nested multiplexer", () => {
  const host = { capabilities: { kitty_graphics: true }, writeOut: () => {} }
  const full = { HERDR_ENV: "1", HERDR_SOCKET_PATH: "/tmp/h", HERDR_PANE_ID: "pane" }
  expect(chooseKind(undefined, full, host).kind).toBe("herdr")
  expect(chooseKind(undefined, { ...full, HERDR_ENV: "0" }, host).kind).toBe("kitty")
  expect(chooseKind(undefined, { ...full, HERDR_SOCKET_PATH: "" }, host).kind).toBe("kitty")
  expect(chooseKind(undefined, { ...full, HERDR_PANE_ID: "" }, host).kind).toBe("kitty")
  for (const name of ["TMUX", "STY", "ZELLIJ"] as const)
    expect(chooseKind(undefined, { ...full, [name]: "1" }, host).kind).toBe("kitty")
  expect(chooseKind("herdr", { ...full, TMUX: "1" }, host).kind).toBe("herdr")
  expect(chooseKind("herdr", {}, host).kind).toBe("blocks")
})

test("kitty without writeOut falls back, even when forced", () => {
  const capable = { capabilities: { kitty_graphics: true } }
  expect(chooseKind(undefined, {}, capable).kind).toBe("blocks")
  expect(chooseKind("kitty", {}, capable).kind).toBe("blocks")
  expect(chooseKind("kitty", {}, { ...capable, writeOut: () => {} }).kind).toBe("kitty")
})

function rgba(pixels: Array<[number, number, number, number]>) {
  return Uint8Array.from(pixels.flat())
}

function chunks(picture: Picture) {
  const line = picture.element.getChildren()[0] as TextRenderable
  return line.chunks
}

function ints(color: RGBA | undefined) {
  return color?.toInts().slice(0, 3)
}

async function renderer() {
  const setup = await createTestRenderer({ width: 20, height: 8 })
  cleanups.push(() => setup.renderer.destroy())
  return setup
}

test("half blocks cover the four cell cases, and blend over the ground", async () => {
  const setup = await renderer()
  const picture = blockPicture(setup.renderer)
  const ground = core.RGBA.fromInts(0, 0, 255, 255)
  const absent = 7
  const buffer = rgba([
    [255, 0, 0, 255],
    [255, 0, 0, 255],
    [0, 0, 0, absent],
    [0, 0, 0, 0],
    [255, 0, 0, 128],
    [0, 255, 0, 255],
    [0, 0, 0, absent],
    [0, 0, 255, 255],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ])
  let paints = 0
  const paint = () => {
    paints++
    return buffer
  }
  expect(picture.draw("one", paint, 5, 1, ground)).toBe("shown")
  const cells = chunks(picture)
  expect(cells.map((cell) => cell.text).join("")).toBe("▀▀▄ ▀")
  expect(ints(cells[0]?.fg)).toEqual([255, 0, 0])
  expect(ints(cells[0]?.bg)).toEqual([0, 255, 0])
  expect(ints(cells[1]?.fg)).toEqual([255, 0, 0])
  expect(cells[1]?.bg).toBeUndefined()
  expect(cells[2]?.text).toBe("▄")
  expect(ints(cells[2]?.fg)).toEqual([0, 0, 255])
  expect(cells[2]?.bg).toBeUndefined()
  expect(cells[3]?.fg).toBeUndefined()
  expect(cells[3]?.bg).toBeUndefined()
  const alpha = 128 / 255
  expect(ints(cells[4]?.fg)).toEqual([Math.round(255 * alpha), 0, Math.round(255 * (1 - alpha))])

  expect(picture.draw("one", paint, 5, 1, ground)).toBe("shown")
  expect(paints).toBe(1)
  expect(picture.draw("two", paint, 5, 1, ground)).toBe("shown")
  expect(paints).toBe(2)
  const other = core.RGBA.fromInts(0, 255, 0, 255)
  expect(picture.draw("two", paint, 5, 1, other)).toBe("shown")
  expect(paints).toBe(3)
  expect(picture.element.isDestroyed).toBe(false)
})

test("a half-block picture takes an ancestor's opaque ground, and not a faint one", async () => {
  const setup = await renderer()
  const { BoxRenderable } = core
  const parent = new BoxRenderable(setup.renderer, { backgroundColor: core.RGBA.fromInts(0, 255, 0, 255) })
  const picture = blockPicture(setup.renderer)
  parent.add(picture.element)
  setup.renderer.root.add(parent)
  const fallback = core.RGBA.fromInts(255, 0, 0, 255)
  picture.draw("g", redHalf, 1, 1, fallback)
  const alpha = 128 / 255
  expect(ints(chunks(picture)[0]?.fg)).toEqual([Math.round(255 * alpha), Math.round(255 * (1 - alpha)), 0])
  parent.backgroundColor = core.RGBA.fromInts(0, 255, 0, 100)
  picture.draw("g2", redHalf, 1, 1, fallback)
  expect(ints(chunks(picture)[0]?.fg)?.[1]).toBe(0)
})

interface Sent {
  rgba: Uint8Array
  width: number
  height: number
  place: { col: number; row: number; cols: number; rows: number }
}

function sink() {
  const sent: Sent[] = []
  let mode: "taken" | "waiting" | "failed" = "taken"
  let removed = 0
  return {
    kind: "kitty" as const,
    pixels: (cols: number, rows: number) => ({ width: cols * 2, height: rows * 2 }),
    place(pixels: Uint8Array, width: number, height: number, place: Sent["place"]) {
      if (mode === "taken") sent.push({ rgba: pixels, width, height, place })
      return mode
    },
    remove() {
      removed++
    },
    failure: () => (mode === "failed" ? "boom" : undefined),
    sent,
    removed: () => removed,
    set(next: typeof mode) {
      mode = next
    },
  }
}

const redHalf = () =>
  rgba([
    [255, 0, 0, 128],
    [0, 0, 0, 0],
  ])

const swatch = (width: number, height: number) =>
  rgba([
    [1, 2, 3, 255],
    [0, 0, 0, 0],
  ]).slice(0, width * height * 4)

async function stage() {
  const setup = await createTestRenderer({ width: 30, height: 12 })
  cleanups.push(() => setup.renderer.destroy())
  const output = sink()
  let now = 5_000
  const picture = overlay(setup.renderer, output, () => now)
  setup.renderer.root.add(picture.element)
  const draw = (id = "pic", cols = 4, rows = 2) => picture.draw(id, swatch, cols, rows, "#000000")
  await setup.renderOnce()
  return { picture, output, draw, setup, advance: (ms: number) => (now += ms) }
}

test("an image waits for the place to hold, then follows a move at once", async () => {
  const { output, draw, picture, setup } = await stage()
  expect(draw()).toBe("later")
  expect(output.sent).toHaveLength(0)
  expect(draw()).toBe("shown")
  expect(output.sent).toHaveLength(1)
  const first = output.sent[0]?.place
  picture.element.x = (first?.col ?? 0) + 3
  await setup.renderOnce()
  expect(draw()).toBe("shown")
  expect(output.sent).toHaveLength(2)
  expect(output.sent[1]?.place.col).toBe((first?.col ?? 0) + 3)
})

test("an image is sent again only when it, its place or a second has changed", async () => {
  const { output, draw, advance } = await stage()
  draw()
  draw()
  expect(output.sent).toHaveLength(1)
  expect(draw()).toBe("shown")
  expect(output.sent).toHaveLength(1)
  advance(999)
  expect(draw()).toBe("shown")
  expect(output.sent).toHaveLength(1)
  advance(1)
  expect(draw()).toBe("shown")
  expect(output.sent).toHaveLength(2)
  expect(draw("next")).toBe("shown")
  expect(output.sent).toHaveLength(3)
})

test("an image is taken down when hidden, and places itself afresh", async () => {
  const { picture, output, draw, setup } = await stage()
  draw()
  expect(draw()).toBe("shown")
  picture.element.visible = false
  expect(draw()).toBe("later")
  expect(output.removed()).toBe(1)
  picture.element.visible = true
  await setup.renderOnce()
  expect(draw()).toBe("later")
  expect(output.sent).toHaveLength(1)
  expect(draw()).toBe("shown")
  expect(output.sent).toHaveLength(2)
})

test("an image retries while it is not taken, and dies once after a failure", async () => {
  const { output, draw } = await stage()
  output.set("waiting")
  draw()
  expect(draw()).toBe("later")
  expect(output.sent).toHaveLength(0)
  output.set("taken")
  expect(draw()).toBe("shown")
  expect(output.sent).toHaveLength(1)
  output.set("failed")
  expect(draw("other")).toBe("never")
  expect(output.removed()).toBe(1)
  expect(draw("other")).toBe("never")
  expect(output.removed()).toBe(1)
})

test("seen is the node attached, visible, and not destroyed", async () => {
  const setup = await createTestRenderer({ width: 10, height: 5 })
  cleanups.push(() => setup.renderer.destroy())
  const { BoxRenderable } = core
  const node = new BoxRenderable(setup.renderer, { width: 2, height: 1 })
  expect(seen(node, setup.renderer)).toBe(false)
  setup.renderer.root.add(node)
  expect(seen(node, setup.renderer)).toBe(true)
  node.visible = false
  expect(seen(node, setup.renderer)).toBe(false)
  node.visible = true
  node.parent!.visible = true
  expect(seen(node, setup.renderer)).toBe(true)
  node.destroyRecursively()
  expect(seen(node, setup.renderer)).toBe(false)
})

test("a view that goes before its first picture was taken still lets go of the output", async () => {
  const { picture, output, draw } = await stage()
  output.set("waiting")
  draw()
  expect(draw()).toBe("later")
  picture.clear()
  expect(output.removed()).toBe(1)
  picture.clear()
  expect(output.removed()).toBe(1)
})

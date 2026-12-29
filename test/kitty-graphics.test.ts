import { afterEach, expect, test } from "bun:test"
import { inflateSync } from "node:zlib"

import { imageNumbers, kittyStream, pixelSize, setImageSeed, type KittyHost } from "../src/tui/kitty-graphics"

afterEach(() => setImageSeed(1))

function host(patch: Partial<KittyHost> = {}) {
  const writes: string[] = []
  return {
    writes,
    stream: kittyStream("sayso-character-panel", {
      writeOut: (text) => writes.push(text),
      ...patch,
    }),
  }
}

function graphics(text: string) {
  const parts: { keys: string; payload: string }[] = []
  let at = 0
  while (at < text.length) {
    const start = text.indexOf(`${ESC}_G`, at)
    if (start < 0) break
    const end = text.indexOf(`${ESC}\\`, start)
    if (end < 0) break
    const body = text.slice(start + 3, end)
    const semi = body.indexOf(";")
    parts.push(semi < 0 ? { keys: body, payload: "" } : { keys: body.slice(0, semi), payload: body.slice(semi + 1) })
    at = end + 2
  }
  return parts
}

const ESC = "\x1b"

test("one update places the picture below the text, in one synchronized write", () => {
  setImageSeed(7)
  const { writes, stream } = host()
  const rgba = Uint8Array.from([10, 20, 30, 255, 1, 2, 3, 4])
  expect(stream.place(rgba, 2, 1, { col: 4, row: 6, cols: 8, rows: 3 })).toBe("taken")
  expect(writes).toHaveLength(1)
  const text = writes[0] ?? ""
  expect(text.startsWith(`${ESC}[?2026h${ESC}7${ESC}[7;5H`)).toBe(true)
  expect(text.endsWith(`${ESC}8${ESC}[?2026l`)).toBe(true)
  const placed = graphics(text)[0]
  expect(placed?.keys).toContain("a=T")
  expect(placed?.keys).toContain("f=32")
  expect(placed?.keys).toContain("o=z")
  expect(placed?.keys).toContain("z=-1")
  expect(placed?.keys).toContain("C=1")
  expect(placed?.keys).toContain("q=2")
  expect(placed?.keys).toContain("p=1")
  expect(placed?.keys).toContain("c=8")
  expect(placed?.keys).toContain("r=3")
  expect(text.includes("a=d")).toBe(false)
})

test("chunks stay within 4096 characters and inflate to the pixels", () => {
  setImageSeed(3)
  const { writes, stream } = host()
  const rgba = new Uint8Array(24_000)
  crypto.getRandomValues(rgba)
  const size = stream.pixels(1, 1)
  stream.place(rgba, size.width, size.height, { col: 0, row: 0, cols: 1, rows: 1 })
  const parts = graphics(writes[0] ?? "")
  expect(parts.length).toBeGreaterThan(1)
  expect(parts.every((part) => part.payload.length <= 4096)).toBe(true)
  expect(parts.slice(0, -1).every((part) => part.keys.includes("m=1"))).toBe(true)
  expect(parts.at(-1)?.keys).toContain("m=0")
  expect(parts.slice(1).every((part) => part.keys === "m=1,q=2" || part.keys === "m=0,q=2")).toBe(true)
  const pixels = inflateSync(Buffer.from(parts.map((part) => part.payload).join(""), "base64"))
  expect([...pixels]).toEqual([...rgba])
})

test("a layer alternates numbers and deletes the old one after the new one is placed", () => {
  setImageSeed(11)
  const { writes, stream } = host()
  const rgba = Uint8Array.from([1, 2, 3, 4])
  const place = { col: 1, row: 2, cols: 3, rows: 4 }
  stream.place(rgba, 1, 1, place)
  stream.place(rgba, 1, 1, place)
  const [first, second] = stream.numbers()
  const firstWrite = graphics(writes[0] ?? "")
  const secondWrite = graphics(writes[1] ?? "")
  expect(firstWrite[0]?.keys).toContain(`i=${first}`)
  expect(firstWrite.some((part) => part.keys.includes("a=d"))).toBe(false)
  const placedAt = (writes[1] ?? "").indexOf(`i=${second}`)
  const deletedAt = (writes[1] ?? "").indexOf(`a=d,d=I,i=${first}`)
  expect(placedAt).toBeGreaterThanOrEqual(0)
  expect(deletedAt).toBeGreaterThan(placedAt)
  expect(secondWrite.at(-1)?.keys).toBe(`a=d,d=I,i=${first},q=2`)
})

test("removal deletes the picture that is up, and nothing when none is", () => {
  setImageSeed(5)
  const { writes, stream } = host()
  stream.remove()
  expect(writes).toHaveLength(0)
  stream.place(Uint8Array.from([9, 9, 9, 255]), 1, 1, { col: 0, row: 0, cols: 1, rows: 1 })
  const [id] = stream.numbers()
  stream.remove()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toBe(`${ESC}_Ga=d,d=I,i=${id},q=2${ESC}\\`)
  stream.remove()
  expect(writes).toHaveLength(2)
})

test("image numbers sit in range and differ by layer and seed", () => {
  setImageSeed(42)
  const [a, b] = imageNumbers("panel")
  const [c, d] = imageNumbers("sidebar")
  expect(imageNumbers("panel")).toEqual([a, b])
  expect(new Set([a, b, c, d]).size).toBe(4)
  for (const id of [a, b, c, d]) {
    expect(id).toBeGreaterThanOrEqual(2 ** 24)
    expect(id).toBeLessThan(2 ** 32)
  }
  setImageSeed(43)
  expect(imageNumbers("panel")).not.toEqual([a, b])
})

test("pixel size uses the cell size, or 8×16, and stays within the budget", () => {
  expect(pixelSize(24, 12)).toEqual({ width: 192, height: 192 })
  expect(pixelSize(4, 2, { width: 10, height: 20 })).toEqual({ width: 40, height: 40 })
  expect(pixelSize(4, 2, { width: 0, height: 20 })).toEqual({ width: 32, height: 32 })
  const fitted = pixelSize(400, 200, { width: 16, height: 32 })
  expect(fitted.width * fitted.height).toBeLessThanOrEqual(65_000)
  expect(fitted.width).toBeGreaterThanOrEqual(1)
  expect(fitted.height).toBeGreaterThanOrEqual(1)
  const ratio = fitted.width / fitted.height
  expect(ratio).toBeGreaterThan(0.9)
  expect(ratio).toBeLessThan(1.1)

  setImageSeed(1)
  const known = host({ resolution: { width: 1000, height: 500 }, terminalWidth: 100, terminalHeight: 25 })
  expect(known.stream.pixels(4, 2)).toEqual({ width: 40, height: 40 })
  known.stream.place(Uint8Array.from([1, 1, 1, 255]), 40, 40, { col: 0, row: 0, cols: 4, rows: 2 })
  expect(graphics(known.writes[0] ?? "")[0]?.keys).toContain("s=40,v=40")
  const unknown = host()
  expect(unknown.stream.pixels(24, 12)).toEqual({ width: 192, height: 192 })
  unknown.stream.place(Uint8Array.from([1, 1, 1, 255]), 192, 192, { col: 0, row: 0, cols: 24, rows: 12 })
  expect(graphics(unknown.writes[0] ?? "")[0]?.keys).toContain("s=192,v=192")
})

test("an output that breaks is a failure, not a crash", () => {
  const { stream } = host({
    writeOut: () => {
      throw new Error("gone")
    },
  })
  const place = { col: 0, row: 0, cols: 1, rows: 1 }
  expect(stream.place(new Uint8Array(4), 1, 1, place)).toBe("failed")
  expect(stream.failure()).toBe("gone")
  expect(() => stream.remove()).not.toThrow()
})

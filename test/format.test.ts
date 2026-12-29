import { expect, test } from "bun:test"

import { elapsed, meter, spinner } from "../src/tui/format"

test("time in a call reads as minutes and seconds, with hours when there are any", () => {
  expect(elapsed(-5)).toBe("0:00")
  expect(elapsed(65_000)).toBe("1:05")
  expect(elapsed(3_725_000)).toBe("1:02:05")
})

test("the level is the character's five bars, flat in silence and never out of range", () => {
  expect([0, 0.5, 1].map(meter)).toEqual(["▁▁▁▁▁", "▃▄▅▄▃", "▅▇█▇▅"])
  expect([meter(-1), meter(7)]).toEqual([meter(0), meter(1)])
})

test("the spinner turns, in block characters every terminal font has", () => {
  const frames = new Set(Array.from({ length: 20 }, (_, i) => spinner(i * 100)))
  expect(frames.size).toBe(4)
  for (const frame of frames) expect(frame).toMatch(/^[\u2580-\u259f]$/)
})

import { describe, expect, test } from "bun:test"

import { Tape } from "../src/server/tape"
import { levels, Unheard } from "../src/server/unheard"

/** A second of a steady sound at this share of full scale. */
const sound = (level: number) => new Uint8Array(new Int16Array(24_000).fill(Math.round(level * 32_768)).buffer)

describe("what counts as sound", () => {
  test("goes by whether the microphone is raised by automatic gain", () => {
    expect(levels(false)).toEqual({ speech: 0.01, own: 0.01 })
    expect(levels(true)).toEqual({ speech: 0.02, own: 0.03 })
  })

  test.each([
    [false, true],
    [true, false],
  ])("with gain %p, a faint sound is speech: %p", (autoGain, spoke) => {
    const unheard = new Unheard(levels(autoGain).speech)
    unheard.add(sound(0.015))
    expect(unheard.spoke).toBe(spoke)
    const tape = new Tape(Date.now, levels(autoGain).speech)
    tape.add(sound(0.015))
    expect(tape.spokeUntil !== undefined).toBe(spoke)
  })
})

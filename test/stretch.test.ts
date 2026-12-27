import { describe, expect, test } from "bun:test"

import { stretched } from "../src/server/stretch"

const RATE = 24_000

function tone(seconds: number, pitch = 200) {
  const samples = new Int16Array(Math.round(seconds * RATE))
  for (let index = 0; index < samples.length; index++)
    samples[index] = Math.round(8_000 * Math.sin((2 * Math.PI * pitch * index) / RATE))
  return new Uint8Array(samples.buffer)
}

async function* pieces(pcm: Uint8Array, size: number, taken?: { bytes: number }) {
  for (let at = 0; at < pcm.length; at += size) {
    const piece = pcm.slice(at, at + size)
    if (taken) taken.bytes += piece.length
    yield piece
  }
}

async function all(sound: AsyncIterable<Uint8Array>) {
  const made: Uint8Array[] = []
  for await (const piece of sound) made.push(piece)
  return new Uint8Array(Buffer.concat(made))
}

/** The pitch, told by how often it crosses zero going up. */
function hertz(pcm: Uint8Array) {
  const samples = new Int16Array(pcm.buffer, 0, pcm.length / 2)
  let crossings = 0
  for (let index = 1; index < samples.length; index++) if (samples[index - 1] < 0 && samples[index] >= 0) crossings++
  return (crossings * RATE) / samples.length
}

describe("sound at another speed", () => {
  for (const speed of [0.7, 0.8, 1.2, 1.5]) {
    test(`at ${speed} lasts as much shorter or longer, at the same pitch`, async () => {
      const made = await all(stretched(pieces(tone(2), 4_800), speed))
      expect(made.length / 2 / RATE).toBeCloseTo(2 / speed, 1)
      expect(Math.abs(hertz(made) - 200)).toBeLessThan(4)
    })
  }

  test("is the same however it arrives", async () => {
    const whole = await all(stretched(pieces(tone(1), 48_000), 1.3))
    expect(await all(stretched(pieces(tone(1), 962), 1.3))).toEqual(whole)
  })

  test("at normal speed is left alone", async () => {
    const pcm = tone(0.5)
    expect(await all(stretched(pieces(pcm, 960), 1))).toEqual(pcm)
  })

  test("begins before 50 ms of it have come in", async () => {
    for (const speed of [0.7, 1.5]) {
      const taken = { bytes: 0 }
      // oxlint-disable-next-line no-await-in-loop -- one speed after the other
      const sound = stretched(pieces(tone(1), 480, taken), speed)
      // oxlint-disable-next-line no-await-in-loop
      const first = await sound.next()
      expect(first.value!.length).toBeGreaterThan(0)
      expect(taken.bytes / 2 / RATE).toBeLessThanOrEqual(0.05)
    }
  })
})

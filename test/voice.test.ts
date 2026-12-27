import { describe, expect, test } from "bun:test"

import { fbank, FBANK, to16k } from "../src/server/fbank"
import { alike, unit, voiced } from "../src/server/voice"

const tone = (seconds: number, hz: number, level: number, rate: number) =>
  Float32Array.from(
    { length: Math.round(seconds * rate) },
    (_, index) => level * Math.sin((2 * Math.PI * hz * index) / rate),
  )

function pcm(samples: Float32Array) {
  const out = Buffer.alloc(samples.length * 2)
  samples.forEach((value, index) => out.writeInt16LE(Math.round(value * 32_767), index * 2))
  return out
}

describe("speaker features", () => {
  test("brings the wire rate down to 16 kHz", () => {
    const out = to16k(pcm(tone(1, 440, 0.5, 24_000)))
    expect(out.length).toBe(16_000)
    const expected = tone(1, 440, 0.5, 16_000)
    for (let index = 100; index < 15_900; index += 97) expect(Math.abs(out[index] - expected[index])).toBeLessThan(0.02)
  })

  test("makes a frame every 10 ms, each band about its mean", () => {
    const { data, frames } = fbank(tone(1, 440, 0.5, 16_000))
    expect(frames).toBe(98)
    expect(data.length).toBe(98 * FBANK.bands)
    let sum = 0
    for (let at = 0; at < frames; at++) sum += data[at * FBANK.bands + 10]
    expect(Math.abs(sum / frames)).toBeLessThan(1e-3)
  })

  test("leaves the pauses out", () => {
    const audio = new Float32Array(48_000)
    audio.set(tone(1, 300, 0.3, 16_000), 16_000)
    const speech = voiced(audio)
    expect(speech.length / 16_000).toBeGreaterThan(0.99)
    expect(speech.length / 16_000).toBeLessThan(1.05)
    expect(voiced(new Float32Array(16_000)).length).toBe(0)
  })

  test("compares vectors by their direction", () => {
    const a = unit(Float32Array.from([3, 4]))
    expect(alike(a, unit(Float32Array.from([6, 8])))).toBeCloseTo(1)
    expect(alike(a, unit(Float32Array.from([-4, 3])))).toBeCloseTo(0)
  })
})

import { describe, expect, test } from "bun:test"

import { MicKey, MIC_KEY } from "../gui/call/mickey"
import { fakeTimers } from "./support/call"

function microphone(muted: boolean) {
  const clock = fakeTimers()
  const done: string[] = []
  const speaker = { sounding: false }
  const key = new MicKey({
    timers: clock.timers,
    muted: () => muted,
    mute: (next) => {
      muted = next
      done.push(next ? "mute" : "unmute")
    },
    open: (open, tap) => void done.push(open ? "held open" : tap ? "tapped" : "let go"),
    hold: () => void done.push("stops"),
    sounding: () => speaker.sounding,
  })
  return { key, clock, done, speaker, muted: () => muted }
}

describe("the microphone key", () => {
  for (const muted of [true, false]) {
    test(`tapped while ${muted ? "muted" : "open"} changes over and stays`, async () => {
      const mic = microphone(muted)
      expect(mic.key.down()).toBe(true)
      expect(mic.muted()).toBe(!muted)
      await mic.clock.advance(MIC_KEY.tap - 1)
      mic.key.up()
      await mic.clock.advance(MIC_KEY.longest)
      expect(mic.muted()).toBe(!muted)
      // The microphone opens as the key goes down, so an opening is told at once and taken back.
      expect(mic.done).toEqual(muted ? ["unmute", "held open", "tapped"] : ["mute"])
    })
  }

  test("held while muted opens for as long as it is held", async () => {
    const mic = microphone(true)
    mic.key.down()
    await mic.clock.advance(MIC_KEY.tap)
    expect(mic.done).toEqual(["unmute", "held open", "stops"])
    mic.key.up()
    expect(mic.done).toEqual(["unmute", "held open", "stops", "mute", "let go"])
  })

  test("held while open mutes for as long as it is held, and holds nothing open", async () => {
    const mic = microphone(false)
    mic.key.down()
    await mic.clock.advance(2_000)
    mic.key.up()
    expect(mic.done).toEqual(["mute", "unmute"])
  })

  test("repeated while held is the same press", async () => {
    const mic = microphone(true)
    mic.key.down()
    await mic.clock.advance(500)
    expect(mic.key.down()).toBe(false)
    expect(mic.done).toEqual(["unmute", "held open", "stops"])
  })

  for (const muted of [true, false]) {
    const before = muted ? "muted" : "open"
    for (const held of [0, 2_000]) {
      test(`lost ${held ? "while held" : "at once"}, having been ${before}, ends muted`, async () => {
        const mic = microphone(muted)
        mic.key.down()
        await mic.clock.advance(held)
        mic.key.lost()
        expect(mic.muted()).toBe(true)
        // The key may still be down: its repeats open nothing, and its release neither.
        expect(mic.key.down()).toBe(false)
        mic.key.up()
        expect(mic.muted()).toBe(true)
        expect(mic.clock.pending()).toBe(0)
        // Once it has been seen up, it works as before.
        expect(mic.key.down()).toBe(true)
        expect(mic.muted()).toBe(false)
      })
    }

    test(`held for a minute, having been ${before}, ends muted`, async () => {
      const mic = microphone(muted)
      mic.key.down()
      await mic.clock.advance(MIC_KEY.longest)
      expect(mic.muted()).toBe(true)
      expect(mic.clock.pending()).toBe(0)
    })
  }

  test("lost while it held the microphone open lets go of it", async () => {
    const mic = microphone(true)
    mic.key.down()
    await mic.clock.advance(500)
    mic.key.lost()
    expect(mic.done).toEqual(["unmute", "held open", "stops", "mute", "let go"])
  })

  test("is not muted by a window left with no key down", () => {
    const mic = microphone(false)
    mic.key.lost()
    expect(mic.done).toEqual([])
  })

  test("given up with the call ends as it was before the press", async () => {
    for (const muted of [true, false]) {
      const mic = microphone(muted)
      mic.key.down()
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await mic.clock.advance(500)
      mic.key.end()
      expect(mic.muted()).toBe(muted)
      // Nothing is let go of: a call that is ending sends nothing for it.
      expect(mic.done).not.toContain("let go")
      // The key may still be down: not pressed again until it has been seen up.
      expect(mic.key.awaiting).toBe(true)
      expect(mic.key.down()).toBe(false)
      mic.key.up()
      expect(mic.key.down()).toBe(true)
    }
  })

  test("ended with no key down changes nothing", () => {
    const mic = microphone(false)
    mic.key.end()
    expect(mic.done).toEqual([])
    expect(mic.key.awaiting).toBe(false)
  })

  test("that heard speech while it was short is a hold, so the microphone does not stay open", async () => {
    const mic = microphone(true)
    mic.key.down()
    for (const level of [0.1, 0.5, 0.6]) mic.key.level(level)
    await mic.clock.advance(MIC_KEY.tap - 100)
    mic.key.up()
    expect(mic.muted()).toBe(true)
    expect(mic.done).toEqual(["unmute", "held open", "stops", "mute", "let go"])
  })

  test("is still a tap after a click, or when it was muting", async () => {
    const click = microphone(true)
    click.key.down()
    for (const level of [0.6, 0.1, 0.6, 0.1]) click.key.level(level)
    click.key.up()
    expect(click.muted()).toBe(false)
    const talking = microphone(false)
    talking.key.down()
    for (const level of [0.6, 0.6, 0.6]) talking.key.level(level)
    talking.key.up()
    expect(talking.muted()).toBe(true)
  })

  test("overruled by the button does nothing more, and lets go of what it held open", async () => {
    const mic = microphone(true)
    mic.key.down()
    await mic.clock.advance(500)
    mic.key.drop()
    mic.key.up()
    expect(mic.done).toEqual(["unmute", "held open", "stops", "let go"])
    expect(mic.clock.pending()).toBe(0)
  })
})

/** What the microphone picks up, report after report, with the key just down. */
function pressed(levels: number[]) {
  const mic = microphone(true)
  mic.speaker.sounding = true
  mic.key.down()
  for (const level of levels) mic.key.level(level)
  return mic
}

describe("the microphone key while the call is reading", () => {
  test("does not take what is left of its own voice for the user's", () => {
    const mic = pressed(Array<number>(8).fill(MIC_KEY.speech + 0.1))
    mic.key.up()
    expect(mic.done).toEqual(["unmute", "held open", "tapped"])
    expect(mic.muted()).toBe(false)
  })

  test("takes a short word said over it for a hold", () => {
    const mic = pressed(Array<number>(MIC_KEY.over.heard).fill(MIC_KEY.over.speech))
    mic.key.up()
    expect(mic.done).toEqual(["unmute", "held open", "stops", "mute", "let go"])
  })
})

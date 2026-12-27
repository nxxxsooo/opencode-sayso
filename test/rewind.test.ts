import { describe, expect, test } from "bun:test"

import type { GrokEvent } from "../src/server/realtime"
import { REWIND } from "../src/server/rewind"
import { Tape } from "../src/server/tape"
import { Wire } from "../src/server/wire"
import { FakeClock } from "./support/clock"

const FRAME = 20
const BYTES_PER_MS = 48
const T0 = 1_000_000

/** A piece of microphone audio, loud enough to be speech or silent. */
function frame(loud: boolean) {
  const pcm = new Uint8Array(FRAME * BYTES_PER_MS)
  if (loud) new Int16Array(pcm.buffer).fill(4_000)
  return pcm
}

/**
 * A call as the speech service sees it: a microphone that is loud or quiet, and Grok's events,
 * in the order and at the distances a real call had them (25 December, see docs/architecture.md).
 */
function harness() {
  const clock = new FakeClock()
  const tape = new Tape(() => clock.now())
  const hearing: string[] = []
  /** Audio sent to Grok a second time, in milliseconds per piece. */
  const again: number[] = []
  const wire = new Wire(
    {
      send: () => {},
      play: () => true,
      clear: () => {},
      micTime: (position) => tape.at(position),
      tape,
      again: (pcm) => again.push(pcm.length / BYTES_PER_MS),
      error: () => {},
    },
    {
      began: (id, at) => hearing.push(`began ${id} ${at! - T0}`),
      partial: (id, text) => hearing.push(`partial ${id} ${text}`),
      paused: (id) => hearing.push(`paused ${id}`),
      heard: (id, text) => hearing.push(`heard ${id} ${text}`),
      gone: (id) => hearing.push(`gone ${id}`),
    },
    { playEnd: 0 },
    clock,
  )
  /** The microphone for this long, as it reaches Grok. */
  const mic = (milliseconds: number, loud = false, masked = false) => {
    for (let passed = 0; passed < milliseconds; passed += FRAME) {
      clock.advance(FRAME)
      tape.add(frame(loud), masked)
      wire.tick()
    }
  }
  const grok = (event: GrokEvent) => wire.handle(event)
  let responses = 0
  /** A sentence Grok hears whole, and takes in a third of a second after it reports it over. */
  const sentence = (item: string, text: string) => {
    mic(300)
    const from = tape.length
    mic(200, true)
    grok({ kind: "speech-started", itemID: item, audioStartMs: from + 200 })
    mic(1_800, true)
    mic(1_340)
    grok({ kind: "speech-stopped", itemID: item, audioEndMs: tape.length })
    return {
      /** Grok takes it in. Its own answer follows with `answer()`. */
      commit() {
        grok({ kind: "committed", itemID: item })
        grok({ kind: "user-transcript", itemID: item, text })
      },
    }
  }
  /** Grok's own answer starts, and ends this much later. */
  const answer = () => {
    const id = `own_${++responses}`
    grok({ kind: "response-created", responseID: id })
    return () => grok({ kind: "response-done", responseID: id, status: "completed" })
  }
  return {
    clock,
    tape,
    hearing,
    again,
    mic,
    grok,
    sentence,
    answer,
    now: () => clock.now() - T0,
    /** The microphone stays quiet until audio is sent again, or this long. Returns where in the stream it was put. */
    untilSent(most = 10_000) {
      const before = again.length
      for (let passed = 0; passed < most && again.length === before; passed += FRAME) mic(FRAME)
      return tape.length - again.slice(before).reduce((sum, ms) => sum + ms, 0)
    },
    /** Milliseconds of audio sent to Grok a second time. */
    sent: () => again.reduce((sum, ms) => sum + ms, 0),
    /** What the listener was told since `from`. */
    since: (from: number) => hearing.slice(from),
  }
}

describe("a word said as Grok starts its own answer", () => {
  test("is sent again when Grok does not report it, and is one stretch that began when it was said", () => {
    const h = harness()
    const first = h.sentence("a", "用一句话告诉我一周有几天。")
    // "发送", 580 ms long, begins 40 ms before Grok takes the sentence in.
    h.mic(300)
    const onset = h.now() + FRAME
    h.mic(40, true)
    first.commit()
    const told = h.hearing.length
    h.mic(460, true)
    // It has been heard here by now, and the listener knows somebody is speaking.
    expect(h.since(told)).toEqual([`began again_1 ${onset}`])
    // Grok's answer starts 460 ms after it took the sentence in, and ends 180 ms later.
    const done = h.answer()
    h.mic(80, true)
    h.mic(100)
    done()
    // Grok is given the time it would take to report the word once it was over. It does not.
    h.mic(REWIND.quiet - 100 - 2 * FRAME)
    expect(h.sent()).toBe(0)
    const replayed = h.untilSent(3 * FRAME)
    const sent = h.sent()
    expect(sent).toBeGreaterThanOrEqual(REWIND.lead + 580 + REWIND.tail)
    expect(sent).toBeLessThan(REWIND.lead + 580 + REWIND.tail + 2 * FRAME)
    expect(h.since(told)).toEqual([`began again_1 ${onset}`, "paused again_1"])
    // Grok hears it the second time, at its new place in the stream.
    h.mic(300)
    h.grok({ kind: "speech-started", itemID: "b", audioStartMs: replayed + REWIND.lead + 200 })
    h.grok({ kind: "user-partial", itemID: "b", text: "发送。" })
    h.mic(1_300)
    h.grok({ kind: "speech-stopped", itemID: "b", audioEndMs: h.tape.length })
    h.grok({ kind: "committed", itemID: "b" })
    h.grok({ kind: "user-transcript", itemID: "b", text: "发送。" })
    expect(h.since(told + 2)).toEqual([
      // Begun when it was said, not when it was sent again.
      `began again_1 ${onset}`,
      "partial again_1 发送。",
      "paused again_1",
      "heard again_1 发送。",
    ])
    // And that is the end of it: nothing more is sent.
    h.answer()()
    h.mic(3_000)
    expect(h.sent()).toBe(sent)
  })

  test("is reported as missed when Grok reports it neither time: loud sound never goes without a word", () => {
    const h = harness()
    h.sentence("a", "好。").commit()
    const told = h.hearing.length
    h.mic(400, true)
    h.answer()()
    h.untilSent()
    expect(h.sent()).toBeGreaterThan(0)
    h.mic(REWIND.answer + FRAME)
    const said = h.since(told)
    expect(said[0]).toStartWith("began again_1 ")
    expect(said.at(-1)).toBe("gone again_1")
    expect(said.some((line) => line.startsWith("heard"))).toBe(false)
  })

  test("is left alone when Grok reports it from where it began", () => {
    const h = harness()
    h.sentence("a", "给我讲一个很长的笑话。").commit()
    const told = h.hearing.length
    // A word begins 220 ms before Grok's answer, and Grok reports it 300 ms after its start: late, as always.
    const onset = h.tape.length
    h.mic(220, true)
    h.answer()
    h.mic(300, true)
    h.grok({ kind: "speech-started", itemID: "b", audioStartMs: onset + 300 })
    h.mic(1_340)
    h.grok({ kind: "speech-stopped", itemID: "b", audioEndMs: h.tape.length })
    h.mic(1_800)
    h.grok({ kind: "committed", itemID: "b" })
    h.grok({ kind: "user-transcript", itemID: "b", text: "撤回。" })
    h.answer()()
    h.mic(3_000)
    expect(h.sent()).toBe(0)
    expect(h.since(told).filter((line) => !line.startsWith("began"))).toEqual([
      "paused again_1",
      "heard again_1 撤回。",
    ])
    // One stretch, under one name, from its first sound.
    expect(new Set(h.since(told).map((line) => line.split(" ")[1]))).toEqual(new Set(["again_1"]))
  })

  test("is not looked for once Grok's answer has started: what begins then is heard as it comes", () => {
    const h = harness()
    h.sentence("a", "好。").commit()
    h.answer()()
    const told = h.hearing.length
    h.mic(100)
    h.mic(600, true)
    h.mic(3_000)
    expect(h.since(told)).toEqual([])
    expect(h.sent()).toBe(0)
  })

  test("is not looked for in the call's own voice", () => {
    const h = harness()
    h.sentence("a", "好。").commit()
    const told = h.hearing.length
    h.mic(300, true, true)
    h.answer()()
    h.mic(3_000)
    expect(h.since(told)).toEqual([])
    expect(h.sent()).toBe(0)
  })
})

/**
 * The call of 25 December, 05:31 UTC, in the order its events came. "小猫在沙发上睡觉。" began
 * 90 ms before Grok took the two sentences before it in, and went on for two seconds, past the
 * end of Grok's answer. Nothing was reported while it was said.
 */
function live() {
  const h = harness()
  h.mic(2_000)
  // 2.62 s: speech reported from 2320 ms. 5.33 s: over. 5.67 s: on again. 8.62 s: over, at 8320 ms.
  h.mic(320, true)
  h.grok({ kind: "speech-started", itemID: "a", audioStartMs: 2_320 })
  h.mic(1_380, true)
  h.mic(1_600)
  h.grok({ kind: "speech-stopped", itemID: "a", audioEndMs: 5_040 })
  h.mic(60, true)
  h.grok({ kind: "speech-started", itemID: "a", audioStartMs: 5_360 })
  h.mic(1_600, true)
  h.mic(1_660)
  h.grok({ kind: "speech-stopped", itemID: "a", audioEndMs: 8_320 })
  // The third sentence begins at 8860 ms of the stream. 8.95 s: the stretch is taken in.
  h.mic(240)
  const onset = h.now() + FRAME
  h.mic(80, true)
  h.grok({ kind: "committed", itemID: "a" })
  const told = h.hearing.length
  // 9.18 s: its words, and Grok's own answer starts. 9.96 s: the answer is over.
  h.mic(240, true)
  h.grok({ kind: "user-transcript", itemID: "a", text: "今天天气很好。我想喝一杯咖啡。" })
  h.grok({ kind: "response-created", responseID: "own_1" })
  h.mic(780, true)
  h.grok({ kind: "response-done", responseID: "own_1", status: "completed" })
  // The sentence ends at 10940 ms.
  h.mic(980, true)
  return { h, told, onset }
}

describe("the live call on which a sentence was lost", () => {
  test("Grok reports the sentence only once it is over, whole: it is waited for, not sent again", () => {
    const { h, told, onset } = live()
    // The listener knows they are speaking from when the microphone heard it.
    expect(h.since(told)).toEqual([`began again_1 ${onset}`, "heard a 今天天气很好。我想喝一杯咖啡。"])
    // A second and a third of quiet, and Grok says both at once: begun at 9040 ms, and over.
    h.mic(1_640)
    expect(h.sent()).toBe(0)
    h.grok({ kind: "speech-started", itemID: "b", audioStartMs: 9_040 })
    h.grok({ kind: "speech-stopped", itemID: "b", audioEndMs: 12_280 })
    h.mic(340)
    h.grok({ kind: "committed", itemID: "b" })
    h.grok({ kind: "user-transcript", itemID: "b", text: "小猫在沙发上睡觉。" })
    h.answer()()
    h.mic(5_000)
    expect(h.sent()).toBe(0)
    expect(h.since(told + 2)).toEqual([`began again_1 ${onset}`, "paused again_1", "heard again_1 小猫在沙发上睡觉。"])
  })

  test("its words are passed on once when Grok takes audio that was sent again for more of the same speech", () => {
    const { h, told, onset } = live()
    // Grok is slower to report it than it has ever been, and the sentence is sent again.
    const replayed = h.untilSent()
    expect(h.sent()).toBeGreaterThan(2_000)
    // 12.92 s on that call: begun at 9040 ms, and over at 15140 ms, past what was sent again.
    h.mic(1_800)
    h.grok({ kind: "speech-started", itemID: "b", audioStartMs: 9_040 })
    h.grok({ kind: "speech-stopped", itemID: "b", audioEndMs: replayed + h.sent() + 1_500 })
    h.mic(340)
    h.grok({ kind: "committed", itemID: "b" })
    h.grok({ kind: "user-transcript", itemID: "b", text: "小猫在沙发上睡觉。小猫在沙发上睡觉。" })
    h.answer()()
    h.mic(5_000)
    const said = h.since(told + 2)
    expect(said.filter((line) => line.startsWith("heard"))).toEqual(["heard again_1 小猫在沙发上睡觉。"])
    expect(said.some((line) => line.startsWith("gone"))).toBe(false)
    expect(new Set(said.filter((line) => line.startsWith("began")))).toEqual(new Set([`began again_1 ${onset}`]))
  })

  test("what they say next is not taken for the sentence that was sent again", () => {
    const { h, told } = live()
    const replayed = h.untilSent()
    const end = replayed + h.sent()
    // Grok hears nothing in what was sent again. They go on speaking a quarter of a second after it.
    h.mic(250)
    h.mic(200, true)
    h.grok({ kind: "speech-started", itemID: "c", audioStartMs: end + 250 + 200 })
    h.mic(1_500, true)
    h.mic(1_340)
    h.grok({ kind: "speech-stopped", itemID: "c", audioEndMs: h.tape.length })
    h.grok({ kind: "committed", itemID: "c" })
    h.grok({ kind: "user-transcript", itemID: "c", text: "火车马上就要出发。" })
    const said = h.since(told + 2)
    // The new sentence is a stretch of its own, and the lost one is reported as missed.
    expect(said).toContain("heard c 火车马上就要出发。")
    expect(said).toContain("gone again_1")
    expect(said.some((line) => line.startsWith("heard again_1"))).toBe(false)
  })

  test("the user is told when the sentence is in no transcript at all", () => {
    const { h, told } = live()
    h.untilSent()
    h.mic(REWIND.answer + FRAME)
    expect(h.since(told).at(-1)).toBe("gone again_1")
  })
})

/** "是谁发的那条消息" begins 100 ms before Grok's answer and is reported from 700 ms in, as "发的那条消息。" */
function clipped() {
  const h = harness()
  h.sentence("a", "帮我看一下日志。").commit()
  const told = h.hearing.length
  const onset = h.tape.length
  const began = h.now() + FRAME
  h.mic(100, true)
  const done = h.answer()
  h.mic(180, true)
  done()
  h.mic(420, true)
  expect(h.sent()).toBe(0)
  h.grok({ kind: "speech-started", itemID: "b", audioStartMs: onset + 700 })
  h.grok({ kind: "user-partial", itemID: "b", text: "发的" })
  h.mic(1_300, true)
  h.mic(1_340)
  h.grok({ kind: "speech-stopped", itemID: "b", audioEndMs: h.tape.length })
  return { h, told, onset, began, spoken: 2_000 }
}

describe("a sentence whose start Grok lost", () => {
  test("is sent again whole once they have stopped, and only the second hearing is passed on", () => {
    const { h, told, began, spoken } = clipped()
    // Not while Grok may still take the first hearing in and answer it.
    h.mic(300)
    expect(h.sent()).toBe(0)
    h.grok({ kind: "committed", itemID: "b" })
    h.grok({ kind: "user-transcript", itemID: "b", text: "发的那条消息。" })
    const done = h.answer()
    h.mic(100)
    expect(h.sent()).toBe(0)
    done()
    const replayed = h.untilSent(400)
    const sent = h.sent()
    expect(sent).toBeGreaterThanOrEqual(REWIND.lead + spoken + REWIND.tail)
    expect(sent).toBeLessThan(REWIND.lead + spoken + REWIND.tail + 2 * FRAME)
    h.mic(300)
    h.grok({ kind: "speech-started", itemID: "c", audioStartMs: replayed + REWIND.lead + 200 })
    h.mic(1_500)
    h.grok({ kind: "speech-stopped", itemID: "c", audioEndMs: h.tape.length })
    h.grok({ kind: "committed", itemID: "c" })
    h.grok({ kind: "user-transcript", itemID: "c", text: "是谁发的那条消息？" })
    const said = h.since(told)
    // One stretch for the listener, begun when the microphone heard it begin, each time it is reported.
    expect(new Set(said.filter((line) => line.startsWith("began")))).toEqual(new Set([`began again_1 ${began}`]))
    expect(new Set(said.map((line) => line.split(" ")[1]))).toEqual(new Set(["again_1"]))
    // The words of the first hearing, which lack the start, are never passed on: nothing is doubled.
    expect(said.filter((line) => line.startsWith("heard"))).toEqual(["heard again_1 是谁发的那条消息？"])
    h.answer()()
    h.mic(3_000)
    expect(h.sent()).toBe(sent)
  })

  test("is reported as missed when the second hearing brings nothing", () => {
    const { h, told } = clipped()
    h.grok({ kind: "committed", itemID: "b" })
    h.grok({ kind: "user-transcript", itemID: "b", text: "发的那条消息。" })
    h.answer()()
    h.untilSent(1_000)
    expect(h.sent()).toBeGreaterThan(0)
    h.mic(REWIND.answer + FRAME)
    expect(h.since(told).at(-1)).toBe("gone again_1")
    expect(h.since(told).some((line) => line.startsWith("heard"))).toBe(false)
  })

  test("waits for them to finish when they go on speaking", () => {
    const { h } = clipped()
    h.grok({ kind: "committed", itemID: "b" })
    h.grok({ kind: "user-transcript", itemID: "b", text: "发的那条消息。" })
    const done = h.answer()
    // They are speaking again as Grok's answer ends.
    h.mic(100, true)
    done()
    h.mic(1_900, true)
    expect(h.sent()).toBe(0)
    h.mic(REWIND.quiet + FRAME)
    expect(h.sent()).toBeGreaterThan(0)
  })
})

describe("the microphone's tape", () => {
  test("places audio that was sent again when it was first captured", () => {
    const clock = new FakeClock()
    const tape = new Tape(() => clock.now())
    const loud = new Uint8Array(FRAME * BYTES_PER_MS)
    new Int16Array(loud.buffer).fill(4_000)
    const add = (milliseconds: number, pcm = new Uint8Array(FRAME * BYTES_PER_MS)) => {
      for (let passed = 0; passed < milliseconds; passed += FRAME) {
        clock.advance(FRAME)
        tape.add(pcm)
      }
    }
    add(1_000)
    add(500, loud)
    add(3_000)
    const sent = tape.again(800, 1_700, 600)
    expect(sent.start).toBe(4_500)
    expect(sent.end - sent.start).toBe(900)
    // Speech Grok reports inside it began when it was said, three seconds earlier.
    expect(tape.at(sent.start + 250)! - T0).toBeLessThanOrEqual(1_060)
    expect(tape.at(sent.start + 250)! - T0).toBeGreaterThan(900)
    add(1_000)
    // And what comes after it is placed by when it came.
    expect(tape.at(tape.length)! - T0).toBeGreaterThan(5_400)
    // Audio that was sent again is not the microphone: it is not found as speech a second time.
    expect(tape.runs(0)).toHaveLength(1)
  })

  test("places a position by the capture of the audio that is there, not of what came before", () => {
    const clock = new FakeClock()
    const tape = new Tape(() => clock.now())
    for (let passed = 0; passed < 2_000; passed += FRAME) {
      clock.advance(FRAME)
      tape.add(new Uint8Array(FRAME * BYTES_PER_MS))
    }
    // A position where one frame ends and the next begins is the beginning of the next.
    for (const position of [0, 100, 1_000, 1_010, 1_999]) expect(tape.at(position)).toBe(T0 + position)
    expect(tape.at(tape.length)).toBe(T0 + 2_000)
    expect(tape.at(tape.length + 1)).toBeUndefined()
  })

  test("cuts long quiet out of what is sent again, and does not take the call's own voice for speech", () => {
    const clock = new FakeClock()
    const tape = new Tape(() => clock.now())
    const loud = new Uint8Array(FRAME * BYTES_PER_MS)
    new Int16Array(loud.buffer).fill(4_000)
    const add = (milliseconds: number, pcm: Uint8Array, masked = false) => {
      for (let passed = 0; passed < milliseconds; passed += FRAME) {
        clock.advance(FRAME)
        tape.add(pcm, masked)
      }
    }
    const quiet = new Uint8Array(FRAME * BYTES_PER_MS)
    add(400, loud)
    add(2_000, quiet)
    add(400, loud)
    add(1_000, loud, true)
    expect(tape.runs(0).map((run) => [run.start, run.end])).toEqual([
      [0, 400],
      [2_400, 2_800],
    ])
    const sent = tape.again(0, 2_800, 600)
    expect(sent.end - sent.start).toBe(400 + 600 + 400)
  })
})

import { describe, expect, test } from "bun:test"

import type { GrokEvent } from "../src/server/realtime"
import type { Spoken } from "../src/server/speech"
import { Tape } from "../src/server/tape"
import { WIRE, Wire, type Speaker } from "../src/server/wire"
import { FakeClock, flush } from "./support/clock"

type Sent = Record<string, unknown> & { item?: Record<string, unknown> }

function harness(clock = new FakeClock(), speaker: Speaker = { playEnd: 0 }) {
  const sent: Sent[] = []
  const hearing: string[] = []
  const errors: string[] = []
  /** Positions in the microphone stream, in milliseconds, and when that audio was received. */
  const mic = new Map<number, number>()
  let played = 0
  let clears = 0
  /** The speaker takes no audio: no helper is connected, or it has fallen too far behind. */
  const deaf = { on: false }
  const logged: Record<string, unknown>[] = []
  const wire = new Wire(
    {
      send: (message) => sent.push(message as Sent),
      play: (pcm) => {
        if (deaf.on) return false
        played += pcm.length
        return true
      },
      clear: () => {
        clears++
      },
      micTime: (position) => mic.get(position),
      error: (message) => errors.push(message),
      log: (entry) => logged.push(entry),
    },
    {
      began: (id, at) => hearing.push(`began ${id} ${at === undefined ? "unknown" : at - 1_000_000}`),
      partial: (id, text) => hearing.push(`partial ${id} ${text}`),
      paused: (id) => hearing.push(`paused ${id}`),
      heard: (id, text) => hearing.push(`heard ${id} ${text}`),
      gone: (id) => hearing.push(`gone ${id}`),
    },
    speaker,
    clock,
  )
  let responses = 0
  const grok = {
    event: (event: GrokEvent) => wire.handle(event),
    /** A stretch of speech from its first sound to its words, the way Grok reports one. */
    says(id: string, text: string) {
      wire.handle({ kind: "speech-started", itemID: id })
      wire.handle({ kind: "speech-stopped", itemID: id })
      wire.handle({ kind: "committed", itemID: id })
      wire.handle({ kind: "user-transcript", itemID: id, text })
    },
    created() {
      const id = `resp_${++responses}`
      wire.handle({ kind: "response-created", responseID: id })
      return id
    },
    words: (id: string, text: string) => wire.handle({ kind: "assistant-delta", responseID: id, itemID: id, text }),
    sound: (id: string, seconds: number) =>
      wire.handle({
        kind: "audio",
        responseID: id,
        itemID: id,
        audio: Buffer.alloc(seconds * 48_000).toString("base64"),
      }),
    done: (id: string, status = "completed") => wire.handle({ kind: "response-done", responseID: id, status }),
  }
  /** Says a text and keeps how it ended. */
  const say = (text: string) => {
    const result: { spoken?: Spoken } = {}
    const keep = async () => {
      result.spoken = await wire.say(text)
    }
    void keep()
    return result
  }
  return {
    logged,
    wire,
    clock,
    sent,
    hearing,
    errors,
    mic,
    grok,
    say,
    speaker,
    deaf,
    played: () => played / 48_000,
    clears: () => clears,
    forced: () =>
      sent.filter((message) => message.item?.type === "force_message").map((message) => message.item?.content),
    cancelled: () => sent.filter((message) => message.type === "response.cancel").map((message) => message.response_id),
  }
}

const PASSAGE = "测试都通过了，一共三百六十四个。接下来我会更新文档。"

describe("the ears", () => {
  test("report a stretch of speech from its first sound to its words", () => {
    const h = harness()
    h.mic.set(880, 1_000_000 - 400)
    h.grok.event({ kind: "speech-started", itemID: "a", audioStartMs: 880 })
    h.grok.event({ kind: "user-partial", itemID: "a", text: "帮我看一下" })
    h.grok.event({ kind: "speech-stopped", itemID: "a" })
    h.grok.event({ kind: "committed", itemID: "a" })
    h.grok.event({ kind: "user-transcript", itemID: "a", text: " 帮我看一下测试。 " })
    // It began when the microphone heard it, not when Grok said so.
    expect(h.hearing).toEqual(["began a -400", "partial a 帮我看一下", "paused a", "heard a 帮我看一下测试。"])
  })

  test("report a pause within a stretch as the speech going on, with one set of words", () => {
    const h = harness()
    h.grok.event({ kind: "speech-started", itemID: "a" })
    h.grok.event({ kind: "speech-stopped", itemID: "a" })
    h.clock.advance(600)
    h.grok.event({ kind: "speech-started", itemID: "a" })
    h.grok.event({ kind: "speech-stopped", itemID: "a" })
    h.grok.event({ kind: "user-transcript", itemID: "a", text: "再看一下，这段代码。" })
    expect(h.hearing).toEqual([
      "began a unknown",
      "paused a",
      "began a unknown",
      "paused a",
      "heard a 再看一下，这段代码。",
    ])
  })

  test("pass on a sound that was no words as nothing said", () => {
    const h = harness()
    h.grok.says("a", "")
    expect(h.hearing.at(-1)).toBe("heard a ")
  })
})

describe("Grok's own answer", () => {
  test("is stopped as it starts and never played", () => {
    const h = harness()
    h.grok.says("a", "帮我看一下测试。")
    const own = h.grok.created()
    expect(h.cancelled()).toEqual([own])
    h.grok.sound(own, 2)
    h.grok.words(own, "我没法访问你的会话。")
    h.grok.done(own, "cancelled")
    expect(h.played()).toBe(0)
    expect(h.errors).toEqual([])
  })

  test("is the first response after the speech is taken in, however late, and whatever it says", () => {
    const h = harness()
    h.grok.says("a", "一周有几天？")
    // Seen on a call: 460 ms after the speech was taken in, with the very words of the session's answer.
    h.clock.advance(460)
    const said = h.say("一周有七天。")
    // The text is not asked for until Grok's answer has shown up, so that the two cannot be confused.
    expect(h.forced()).toHaveLength(0)
    const own = h.grok.created()
    h.grok.words(own, "一周有七天。")
    h.grok.sound(own, 2)
    h.grok.words(own, " 一周有七天。")
    h.grok.done(own)
    expect(h.cancelled()).toEqual([own])
    expect(h.played()).toBe(0)
    expect(h.forced()).toHaveLength(1)
    const ours = h.grok.created()
    h.grok.words(ours, "一周有七天。")
    h.grok.sound(ours, 1)
    expect(h.played()).toBe(1)
    expect(said.spoken).toBeUndefined()
  })

  test("is not waited for longer than it has ever taken", () => {
    const h = harness()
    h.grok.says("a", "嗯。")
    h.say(PASSAGE)
    h.clock.advance(WIRE.answer - 1)
    expect(h.forced()).toHaveLength(0)
    h.clock.advance(1)
    expect(h.forced()).toHaveLength(1)
    const ours = h.grok.created()
    h.grok.words(ours, "测试都通过了，")
    h.grok.sound(ours, 2)
    expect(h.played()).toBe(2)
    expect(h.cancelled()).toEqual([])
  })

  test("is one for each stretch of speech taken in", () => {
    const h = harness()
    h.grok.says("a", "嗯。")
    h.grok.says("b", "好。")
    h.say(PASSAGE)
    const first = h.grok.created()
    expect(h.forced()).toHaveLength(0)
    const second = h.grok.created()
    expect(h.cancelled()).toEqual([first, second])
    expect(h.forced()).toHaveLength(1)
  })

  test("is not played either when it comes with no speech before it", () => {
    const h = harness()
    const own = h.grok.created()
    h.grok.sound(own, 1)
    expect(h.cancelled()).toEqual([own])
    expect(h.played()).toBe(0)
  })

  test("does not count as a failure when Grok says there was nothing to stop", () => {
    const h = harness()
    h.grok.says("a", "好。")
    h.grok.created()
    h.grok.event({ kind: "error", message: "Cancellation failed: no active response found" })
    expect(h.errors).toEqual([])
    h.grok.event({ kind: "error", message: "Internal server error" })
    expect(h.errors).toEqual(["Internal server error"])
  })
})

describe("the mouth", () => {
  test("has a text said as it is written, and reports it heard when its sound has played", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    expect(h.forced()).toEqual([[{ type: "output_text", text: PASSAGE }]])
    expect(h.sent.some((message) => message.type === "response.create")).toBe(false)
    const id = h.grok.created()
    h.grok.words(id, "测试都通过了，")
    h.grok.sound(id, 3)
    h.grok.words(id, "一共三百六十四个。接下来我会更新文档。")
    h.grok.sound(id, 4)
    h.grok.done(id)
    expect(h.played()).toBe(7)
    expect(h.cancelled()).toEqual([])
    h.clock.advance(6_900)
    await flush()
    expect(said.spoken).toBeUndefined()
    h.clock.advance(100)
    await flush()
    expect(said.spoken).toMatchObject({ how: "heard", text: PASSAGE })
  })

  test("a text of which any sound did not reach the speaker was not heard", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.words(id, "测试都通过了，")
    h.grok.sound(id, 3)
    // The helper falls behind, and this piece is dropped.
    h.deaf.on = true
    h.grok.words(id, "一共三百六十四个。接下来我会更新文档。")
    h.grok.sound(id, 4)
    h.deaf.on = false
    h.grok.done(id)
    h.clock.advance(7_000)
    await flush()
    expect(said.spoken).toEqual({ how: "lost", text: "", silence: 0 })
    // What was dropped took no time on the speaker.
    expect(h.played()).toBe(3)
  })

  test("a text none of which reached the speaker is lost as soon as it has all come", async () => {
    const h = harness()
    h.deaf.on = true
    const said = h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.words(id, PASSAGE)
    h.grok.sound(id, 7)
    h.grok.done(id)
    await flush()
    expect(said.spoken).toEqual({ how: "lost", text: "" })
    expect(h.speaker.playEnd).toBe(0)
  })

  test("holds sound back until the words show whose it is", () => {
    const h = harness()
    h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.sound(id, 1)
    expect(h.played()).toBe(0)
    h.grok.words(id, "测试都通过了，")
    expect(h.played()).toBe(1)
    h.grok.sound(id, 2)
    expect(h.played()).toBe(3)
  })

  test("never plays a response whose words are not the text, and still says the text", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    const other = h.grok.created()
    h.grok.sound(other, 2)
    h.grok.words(other, "好，停了。")
    expect(h.played()).toBe(0)
    expect(h.cancelled()).toEqual([other])
    expect(h.logged).toEqual([{ type: "other-words", id: other, text: "好，停了。" }])
    h.grok.sound(other, 2)
    h.grok.done(other, "cancelled")
    const ours = h.grok.created()
    h.grok.words(ours, PASSAGE)
    h.grok.sound(ours, 5)
    h.grok.done(ours)
    expect(h.played()).toBe(5)
    h.clock.advance(5_000)
    await flush()
    expect(said.spoken?.how).toBe("heard")
  })

  test("knows its text by the words, though Grok leaves out the quotation marks", () => {
    const h = harness()
    h.say("“讲”和“练”的新版也还在跑。")
    const ours = h.grok.created()
    h.grok.sound(ours, 1)
    h.grok.words(ours, "“")
    expect(h.cancelled()).toEqual([])
    expect(h.played()).toBe(0)
    h.grok.words(ours, "讲和练的新版")
    h.grok.sound(ours, 2)
    expect(h.cancelled()).toEqual([])
    expect(h.logged).toEqual([])
    expect(h.played()).toBe(3)
  })

  test("tells Grok's answer to what was just said from the text it asked for, by which came first", () => {
    const h = harness()
    h.grok.event({ kind: "speech-started", itemID: "a" })
    h.grok.event({ kind: "speech-stopped", itemID: "a" })
    h.say(PASSAGE)
    // The speech is taken in after the text was sent: Grok's own answer to it comes first.
    h.grok.event({ kind: "committed", itemID: "a" })
    h.grok.event({ kind: "user-transcript", itemID: "a", text: "嗯。" })
    const own = h.grok.created()
    expect(h.cancelled()).toEqual([own])
    h.grok.sound(own, 1)
    const ours = h.grok.created()
    h.grok.words(ours, "测试都通过了，")
    h.grok.sound(ours, 2)
    expect(h.played()).toBe(2)
  })

  test("has not said a text the user spoke before a sound of, and plays none of it afterwards", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    h.grok.event({ kind: "speech-started", itemID: "a" })
    await flush()
    // Not said, so it is whoever asked who says it again.
    expect(said.spoken).toEqual({ how: "lost", text: "" })
    const late = h.grok.created()
    h.grok.words(late, PASSAGE)
    h.grok.sound(late, 5)
    expect(h.played()).toBe(0)
    expect(h.cancelled()).toEqual([late])
    expect(h.clears()).toBe(0)
  })

  test("asks again when its own text was taken for Grok's answer and stopped", () => {
    const h = harness()
    h.say(PASSAGE)
    h.grok.event({ kind: "committed", itemID: "a" })
    // The text's response comes before Grok's answer to the speech, and is taken for it.
    const ours = h.grok.created()
    expect(h.cancelled()).toEqual([ours])
    h.grok.words(ours, "测试都通过了，")
    h.grok.sound(ours, 2)
    expect(h.played()).toBe(0)
    expect(h.forced()).toHaveLength(1)
    h.grok.done(ours, "cancelled")
    expect(h.forced()).toHaveLength(2)
    const again = h.grok.created()
    h.grok.words(again, "测试都通过了，")
    h.grok.sound(again, 2)
    expect(h.played()).toBe(2)
  })

  test("stops when the user speaks over it, and reports what they had heard", async () => {
    const h = harness()
    const said = h.say("一二三四五六七八九十")
    const id = h.grok.created()
    h.grok.words(id, "一二三四五六七八九十")
    h.grok.sound(id, 10)
    h.clock.advance(4_000)
    h.grok.event({ kind: "speech-started", itemID: "a" })
    await flush()
    expect(said.spoken).toEqual({ how: "cut", text: "一二三四", silence: 0 })
    expect(h.clears()).toBe(1)
    expect(h.cancelled()).toEqual([id])
    // What still arrives of it is not played.
    h.grok.sound(id, 3)
    expect(h.played()).toBe(10)
    expect(h.speaker.playEnd).toBe(h.clock.now())
  })

  test("stops when hushed", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.words(id, PASSAGE)
    h.grok.sound(id, 8)
    h.grok.done(id)
    h.clock.advance(2_000)
    h.wire.hush()
    await flush()
    expect(said.spoken?.how).toBe("cut")
    expect(h.clears()).toBe(1)
  })

  test("asks once more when nothing comes of a text, then reports it lost", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    h.clock.advance(WIRE.start)
    expect(h.forced()).toHaveLength(2)
    h.clock.advance(WIRE.start)
    await flush()
    expect(h.forced()).toHaveLength(2)
    expect(said.spoken).toEqual({ how: "lost", text: "", unanswered: true })
  })

  test("says one text at a time", () => {
    const h = harness()
    h.say(PASSAGE)
    expect(() => h.wire.say("再说一句。")).toThrow("one text at a time")
  })
})

describe("a response that is late", () => {
  test("is waited for while its sound arrives, though its words come seven seconds after", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    h.clock.advance(300)
    const id = h.grok.created()
    h.clock.advance(2_200)
    h.grok.sound(id, 3)
    h.clock.advance(7_000)
    h.grok.words(id, PASSAGE)
    h.grok.done(id)
    h.clock.advance(3_000)
    await flush()
    expect(h.forced()).toHaveLength(1)
    expect(h.cancelled()).toEqual([])
    expect(said.spoken).toMatchObject({ how: "heard", text: PASSAGE, silence: 9_500 })
  })

  test("is not asked for again while Grok is still speaking what it was told to stop", async () => {
    const h = harness()
    h.say("第一段，说到一半被打断。")
    const old = h.grok.created()
    h.grok.words(old, "第一段，说到一半被打断。")
    h.grok.sound(old, 1)
    h.wire.hush()
    await flush()
    const said = h.say(PASSAGE)
    // Grok goes on with the one that was stopped, and only then begins the next.
    for (let second = 0; second < 26; second += 2) {
      h.clock.advance(2_000)
      h.grok.sound(old, 2)
    }
    h.grok.done(old)
    const ours = h.grok.created()
    h.grok.words(ours, PASSAGE)
    h.grok.sound(ours, 1)
    h.grok.done(ours)
    h.clock.advance(1_000)
    await flush()
    expect(h.forced()).toHaveLength(2)
    expect(said.spoken?.how).toBe("heard")
  })

  test("that shows nothing of its words is given up in time, and not asked for twice", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.sound(id, 3)
    h.clock.advance(WIRE.late)
    await flush()
    expect(WIRE.late).toBeLessThan(30_000)
    expect(h.forced()).toHaveLength(1)
    expect(h.cancelled()).toEqual([id])
    expect(h.played()).toBe(0)
    expect(said.spoken).toEqual({ how: "lost", text: "", unanswered: true })
  })
})

/** Two texts, the second given as soon as all of the first one's sound is here. */
const two = () => {
  const h = harness()
  const results: Spoken[] = []
  const give = (text: string, arrived?: () => void) =>
    void h.wire.say(text, undefined, undefined, arrived).then((spoken) => results.push(spoken))
  const answer = (text: string, seconds: number) => {
    const id = h.grok.created()
    h.grok.words(id, text)
    h.grok.sound(id, seconds)
    h.grok.done(id)
    return id
  }
  let arrived = 0
  give("第一段。", () => arrived++)
  answer("第一段。", 4)
  give("第二段。")
  answer("第二段。", 5)
  return { ...h, results, answer, arrived: () => arrived }
}

describe("a text given to be heard after another", () => {
  test("goes to the speaker as the first ends, and each is heard at its own end", async () => {
    const h = two()
    expect([h.arrived(), h.played()]).toEqual([1, 4])
    h.clock.advance(4_000 - WIRE.lead)
    expect(h.played()).toBe(9)
    h.clock.advance(WIRE.lead)
    await flush()
    expect(h.results.map((each) => [each.text, each.silence])).toEqual([["第一段。", 0]])
    h.clock.advance(5_000)
    await flush()
    expect(h.results.map((each) => [each.how, each.text, each.silence])).toEqual([
      ["heard", "第一段。", 0],
      ["heard", "第二段。", 0],
    ])
  })

  test("can be taken back before its turn, leaving the first as it was", async () => {
    const h = two()
    expect(h.wire.drop()).toBe(true)
    h.clock.advance(4_000)
    await flush()
    expect(h.results.map((each) => each.how)).toEqual(["lost", "heard"])
    expect([h.played(), h.clears()]).toEqual([4, 0])
  })

  test("is stopped with the first, unheard", async () => {
    const h = two()
    h.clock.advance(2_000)
    h.wire.hush()
    await flush()
    expect(h.results).toEqual([
      { how: "cut", text: "第一", silence: 0 },
      { how: "lost", text: "" },
    ])
    h.clock.advance(10_000)
    expect([h.played(), h.clears()]).toEqual([4, 1])
  })

  test("is stopped by its own part when the user speaks during it", async () => {
    const h = two()
    h.clock.advance(6_500)
    await flush()
    h.grok.event({ kind: "speech-started", itemID: "a" })
    await flush()
    expect(h.results.map((each) => [each.how, each.text])).toEqual([
      ["heard", "第一段。"],
      ["cut", "第二"],
    ])
  })
})

describe("speech whose words could not be taken down", () => {
  test("is reported as gone", () => {
    const { grok, hearing } = harness()
    grok.event({ kind: "speech-started", itemID: "local_1" })
    grok.event({ kind: "speech-stopped", itemID: "local_1" })
    grok.event({ kind: "user-unheard", itemID: "local_1" })
    expect(hearing.map((line) => line.split(" ").slice(0, 2).join(" "))).toEqual([
      "began local_1",
      "paused local_1",
      "gone local_1",
    ])
  })
})

describe("a connection that drops", () => {
  test("loses a text whose sound had not all arrived, and leaves what had arrived playing", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.words(id, "测试都通过了，")
    h.grok.sound(id, 3)
    h.clock.advance(1_000)
    h.wire.close()
    await flush()
    expect(said.spoken).toEqual({ how: "lost", text: "测试都通过了，", short: true, silence: 0 })
    expect(h.clears()).toBe(0)
    // The next connection speaks after it.
    expect(h.speaker.playEnd).toBe(h.clock.now() + 2_000)
  })

  test("does not lose a text whose sound was all there", async () => {
    const h = harness()
    const said = h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.words(id, PASSAGE)
    h.grok.sound(id, 6)
    h.grok.done(id)
    h.wire.close()
    h.clock.advance(6_000)
    await flush()
    expect(said.spoken).toMatchObject({ how: "heard", text: PASSAGE })
  })

  test("starts the next connection's speech after what is still playing", () => {
    const clock = new FakeClock()
    const speaker = { playEnd: clock.now() + 2_000 }
    const h = harness(clock, speaker)
    h.say(PASSAGE)
    const id = h.grok.created()
    h.grok.words(id, PASSAGE)
    h.grok.sound(id, 5)
    expect(speaker.playEnd).toBe(clock.now() + 7_000)
  })
})

describe("what a permission answer rests on", () => {
  test("speech with no place in the microphone stream has no known beginning", () => {
    const h = harness()
    h.grok.event({ kind: "speech-started", itemID: "placeless" })
    h.grok.event({ kind: "speech-started", itemID: "lost", audioStartMs: 4_000 })
    expect(h.hearing).toEqual(["began placeless unknown", "began lost unknown"])
  })

  test("says how much sound of a text reached the speaker", async () => {
    const h = harness()
    const silent = h.say("允许吗？")
    const first = h.grok.created()
    h.grok.words(first, "允许吗？")
    h.grok.done(first)
    h.clock.advance(1)
    await flush()
    expect(silent.spoken).toMatchObject({ ms: 0 })
    const voiced = h.say("允许吗？")
    const second = h.grok.created()
    h.grok.words(second, "允许吗？")
    h.grok.sound(second, 2)
    h.grok.done(second)
    h.clock.advance(2_001)
    await flush()
    expect(voiced.spoken).toMatchObject({ how: "heard", ms: 2_000 })
  })
})

/** 100 ms of microphone audio at the wire rate, silent or as loud as speech. */
const sound = (loud: boolean) => {
  const samples = new Int16Array(2_400)
  if (loud) for (let index = 0; index < samples.length; index++) samples[index] = index % 2 ? 8_000 : -8_000
  return new Uint8Array(samples.buffer)
}

const listening = (busy?: () => boolean) => {
  const clock = new FakeClock()
  const tape = new Tape(() => clock.now())
  const wire = new Wire(
    { send: () => {}, play: () => true, clear: () => {}, error: () => {}, tape, ...(busy ? { busy } : {}) },
    { began: () => {}, partial: () => {}, paused: () => {}, heard: () => {}, gone: () => {} },
    { playEnd: 0 },
    clock,
  )
  const add = (share: number, count: number) => {
    for (let index = 0; index < count; index++) {
      clock.advance(100)
      tape.add(sound(share > 0))
    }
  }
  return { wire, add, since: clock.now() }
}

describe("how far recognition has got with the microphone", () => {
  test("is behind only for speech captured since a time that no finished stretch covers", () => {
    const clock = new FakeClock()
    const tape = new Tape(() => clock.now())
    const wire = new Wire(
      { send: () => {}, play: () => true, clear: () => {}, error: () => {}, tape },
      { began: () => {}, partial: () => {}, paused: () => {}, heard: () => {}, gone: () => {} },
      { playEnd: 0 },
      clock,
    )
    const add = (loud: boolean, count: number) => {
      for (let index = 0; index < count; index++) {
        clock.advance(100)
        tape.add(sound(loud))
      }
    }
    // The room before anyone speaks.
    add(false, 10)
    const since = clock.now()
    expect(wire.behind(since)).toBe(false)
    add(true, 5)
    expect(wire.behind(since)).toBe(true)
    add(false, 10)
    wire.handle({ kind: "speech-stopped", itemID: "a", audioEndMs: 2_500 })
    expect(wire.behind(since)).toBe(false)
    add(true, 3)
    expect(wire.behind(since)).toBe(true)
    // Sound from before that time is not waited for.
    expect(wire.behind(clock.now() + 1)).toBe(false)
  })

  test("asks the local voice's detector, however loud the noise", () => {
    let open = false
    const { wire, add, since } = listening(() => open)
    add(0.2, 3)
    expect(wire.behind(since)).toBe(false)
    open = true
    expect(wire.behind(since)).toBe(true)
  })
})

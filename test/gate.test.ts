import { describe, expect, test } from "bun:test"

import { loudness } from "../src/server/detector"
import type { Judgement } from "../src/server/ears"
import { gated, GATE } from "../src/server/gate"
import type { GrokEvent, Upstream } from "../src/server/realtime"
import { eventually } from "./support/grok"

const BYTES_PER_MS = 48

/** `ms` of microphone audio at this share of full scale. */
function sound(ms: number, share: number) {
  const pcm = Buffer.alloc(ms * BYTES_PER_MS)
  for (let at = 0; at < pcm.length; at += 2) pcm.writeInt16LE(Math.round(share * 32_767) * (at % 4 ? -1 : 1), at)
  return pcm
}

function gate(silence = 1_000, judge?: (pcm: Uint8Array) => Promise<Judgement | undefined>) {
  const sent: Buffer[] = []
  const messages: Record<string, unknown>[] = []
  const events: GrokEvent[] = []
  let receive: ((event: GrokEvent) => void) | undefined
  const up: Upstream = {
    voice: "claudia",
    send: (message) => void messages.push(message),
    tune: () => {},
    audio: (pcm) => void sent.push(Buffer.from(pcm)),
    close: () => {},
    listen: (handlers) => void (receive = handlers.event),
  }
  const call = gated(up, { detector: loudness(), silence, over: 0.01, judge })
  call.listen({ event: (event) => void events.push(event), closed: () => {} })
  /** As the helper gives it: 20 ms at a time. */
  const hear = (pcm: Buffer, own = false) => {
    for (let at = 0; at < pcm.length; at += 20 * BYTES_PER_MS) call.audio(pcm.subarray(at, at + 20 * BYTES_PER_MS), own)
  }
  return {
    call,
    hear,
    messages,
    events,
    sent: () => Buffer.concat(sent),
    longest: () => Math.max(...sent.map((piece) => piece.length)),
    commits: () => messages.filter((message) => message.type === "input_audio_buffer.commit").length,
    kinds: () => events.map((event) => event.kind),
    server: (event: GrokEvent) => receive?.(event),
  }
}

describe("what Grok is sent of the microphone", () => {
  test("is nothing while nobody speaks", () => {
    const { hear, sent, messages, events } = gate()
    hear(sound(20_000, 0))
    hear(sound(5_000, 0.002))
    expect(sent().length).toBe(0)
    expect(messages).toEqual([])
    expect(events).toEqual([])
  })

  test("goes in small pieces after a long quiet, for a gateway that takes no large message", () => {
    const { hear, sent, longest } = gate()
    hear(sound(30_000, 0))
    hear(sound(1_000, 0.3))
    expect(sent().length).toBeGreaterThan(1_000 * BYTES_PER_MS)
    expect(longest()).toBeLessThanOrEqual(GATE.piece)
  })

  test("ends a stretch where the microphone changes, and takes nothing from before it", () => {
    const { call, hear, sent, commits } = gate()
    hear(sound(500, 0))
    hear(sound(600, 0.3))
    call.switched!()
    expect(commits()).toBe(1)
    const before = sent().length
    hear(sound(100, 0))
    hear(sound(600, 0.1))
    // What goes first is the pre-roll of the new one: the 100 ms it has had.
    expect(sent().subarray(before).indexOf(sound(100, 0.1))).toBe(100 * BYTES_PER_MS)
  })

  test("begins before the first syllable, and has all of the speech", () => {
    const { hear, sent, events } = gate()
    hear(sound(2_000, 0))
    const soft = sound(100, 0.02)
    const speech = Buffer.concat([soft, sound(600, 0.1)])
    hear(speech)
    const audio = sent()
    expect(audio.indexOf(speech.subarray(0, 960))).toBe(300 * BYTES_PER_MS)
    expect(audio.subarray(300 * BYTES_PER_MS).equals(speech)).toBe(true)
    expect(events).toEqual([{ kind: "speech-started", itemID: expect.any(String), audioStartMs: 2_000 }])
  })

  test("goes on through a pause, and the turn is committed when Grok would have ended it", () => {
    const { hear, sent, commits, kinds } = gate()
    const quiet = 1_000 + GATE.judged
    hear(sound(500, 0.1))
    hear(sound(quiet - 20, 0))
    hear(sound(500, 0.1))
    hear(sound(quiet - 20, 0))
    expect(commits()).toBe(0)
    hear(sound(20, 0))
    expect(commits()).toBe(1)
    expect(kinds()).toEqual(["speech-started", "speech-stopped"])
    expect(sent().length).toBe((1_000 + 2 * quiet - 20) * BYTES_PER_MS)
    hear(sound(10_000, 0))
    expect(sent().length).toBe((1_000 + 2 * quiet - 20) * BYTES_PER_MS)
    expect(commits()).toBe(1)
  })

  test("tells at once of speech over the call's own voice", () => {
    const { hear, kinds } = gate()
    hear(sound(3_000, 0.004), true)
    hear(sound(240, 0.1), true)
    expect(kinds()).toEqual([])
    hear(sound(20, 0.1), true)
    expect(kinds()).toEqual(["speech-started"])
  })

  test("tells of speech in the quiet after a sixth of a second", () => {
    const { hear, kinds } = gate()
    hear(sound(160, 0.1))
    expect(kinds()).toEqual(["speech-started"])
  })

  test("ends the turn as the microphone closes", async () => {
    const { call, hear, commits } = gate()
    hear(sound(500, 0.1))
    expect(call.busy!()).toBe(true)
    call.cut!()
    await eventually(() => commits() === 1, "the commit")
    expect(call.busy!()).toBe(false)
  })

  test("gives the words the name their stretch began with", () => {
    const { hear, events, server } = gate()
    hear(sound(500, 0.1))
    server({ kind: "user-partial", itemID: "item_a", text: "帮" })
    hear(sound(1_300, 0))
    hear(sound(500, 0.1))
    server({ kind: "committed", itemID: "item_a" })
    server({ kind: "user-transcript", itemID: "item_a", text: "帮我跑测试。" })
    hear(sound(1_300, 0))
    server({ kind: "committed", itemID: "item_b" })
    server({ kind: "user-transcript", itemID: "item_b", text: "好。" })
    const named = events.flatMap((event) => ("itemID" in event ? [`${event.kind} ${event.itemID}`] : []))
    const [first, second] = events.flatMap((event) => (event.kind === "speech-started" ? [event.itemID] : []))
    expect(named).toEqual([
      `speech-started ${first}`,
      `user-partial ${first}`,
      `speech-stopped ${first}`,
      `speech-started ${second}`,
      `user-transcript ${first}`,
      `speech-stopped ${second}`,
      `user-transcript ${second}`,
    ])
  })
})

/** Two seconds of speech, taken in by Grok as this item. */
const say = (h: ReturnType<typeof gate>, item: string) => {
  h.hear(sound(2_000, 0.1))
  h.hear(sound(1_300, 0))
  h.server({ kind: "committed", itemID: item })
}

describe("with only the user's voice taken", () => {
  const other: Judgement = { score: 0.1, seconds: 2, other: true }
  const mine: Judgement = { score: 0.7, seconds: 2, other: false }
  test("someone else's stretch is told of before its words, which carry the judgement", async () => {
    const h = gate(1_000, async () => other)
    say(h, "item_a")
    await eventually(() => h.kinds().includes("user-other"), "whose voice it was")
    h.server({ kind: "user-transcript", itemID: "item_a", text: "那边上午。" })
    await eventually(() => h.kinds().includes("user-transcript"), "the words")
    const itemID = expect.stringMatching(/^turn_/)
    expect(h.events.slice(-2)).toEqual([
      { kind: "user-other", itemID },
      { kind: "user-transcript", itemID, text: "那边上午。", voice: other },
    ])
  })

  test("the user's own words go through, in the order they were said", async () => {
    const answers = [Promise.withResolvers<Judgement>(), Promise.withResolvers<Judgement>()]
    let asked = 0
    const h = gate(1_000, () => answers[asked++].promise)
    say(h, "item_a")
    say(h, "item_b")
    h.server({ kind: "user-transcript", itemID: "item_a", text: "一" })
    h.server({ kind: "user-transcript", itemID: "item_b", text: "二" })
    answers[1].resolve(mine)
    await Bun.sleep(20)
    expect(h.kinds()).not.toContain("user-transcript")
    answers[0].resolve(mine)
    const words = () => h.events.flatMap((event) => (event.kind === "user-transcript" ? [event.text] : []))
    await eventually(() => words().length === 2, "the words")
    expect(words()).toEqual(["一", "二"])
    expect(h.kinds()).not.toContain("user-other")
  })

  test("words do not wait for a judgement that takes too long, nor are they taken back by it", async () => {
    const late = Promise.withResolvers<Judgement>()
    const h = gate(1_000, () => late.promise)
    say(h, "item_a")
    h.server({ kind: "user-transcript", itemID: "item_a", text: "好" })
    await eventually(() => h.kinds().includes("user-transcript"), "the words")
    expect(h.events.at(-1)).not.toHaveProperty("voice")
    late.resolve(other)
    await Bun.sleep(20)
    expect(h.kinds()).not.toContain("user-other")
  })
})

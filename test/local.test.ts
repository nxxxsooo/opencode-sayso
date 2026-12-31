import { afterEach, describe, expect, test } from "bun:test"

import { level, type Detector } from "../src/server/detector"
import { judgement } from "../src/server/ears"
import { LOCAL, connectLocal, echoes, firstSpeaker, words, type LocalConfig } from "../src/server/local"
import type { GrokEvent, Upstream } from "../src/server/realtime"
import { notHeard, whisper } from "../src/server/recognize"
import { SPEAK, type Speaker } from "../src/server/speak"
import { VAD, Vad } from "../src/server/vad"
import { Wire } from "../src/server/wire"
import { eventually } from "./support/grok"
import { fakeLocal, quiet, sound } from "./support/local"

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

/** Feeds audio in the 20 ms pieces the helper sends. */
function feed(to: (pcm: Uint8Array) => void, pcm: Buffer) {
  for (let at = 0; at < pcm.length; at += 960) to(pcm.subarray(at, at + 960))
}

async function connected(behaviour = "ok", silence = 500) {
  const local = fakeLocal(behaviour)
  cleanups.push(local.stop)
  const events: GrokEvent[] = []
  const closed: string[] = []
  const up = await connectLocal({ config: local.config, silence, settings: { language: "auto" } })
  cleanups.push(() => up.close())
  up.listen({ event: (event) => events.push(event), closed: (reason) => closed.push(reason) })
  return { local, up, events, closed, kinds: () => events.map((event) => event.kind) }
}

const say = (up: Upstream, text: string) =>
  up.send({
    type: "conversation.item.create",
    item: { type: "force_message", role: "assistant", content: [{ type: "output_text", text }] },
  })

function vad(silence = 500, detector?: Detector) {
  const heard: string[] = []
  const turns = new Vad(
    silence,
    {
      started: (at, own) => heard.push(`started ${at}${own ? " under its own voice" : ""}`),
      stopped: (pcm, at) => heard.push(`stopped ${at} with ${pcm.length / 48}`),
      failed: (cause) => heard.push(`failed: ${String(cause)}`),
    },
    detector,
  )
  return {
    heard,
    add: (pcm: Buffer) => feed((piece) => turns.add(piece), pcm),
    /** Audio taken while the call's own voice sounds from the speaker. */
    under: (pcm: Buffer) => feed((piece) => turns.add(piece, true), pcm),
  }
}

/** Lets the detector get through what it was given. */
const settle = () => Bun.sleep(20)

describe("turn boundaries", () => {
  test("speech begins where it was first heard and ends after the silence, with pre-roll and a tail", () => {
    const { heard, add } = vad()
    add(quiet(1_000))
    add(sound(600))
    add(quiet(480))
    expect(heard).toEqual(["started 1000"])
    add(quiet(20))
    // 300 ms before it, the 600 ms of it, and 200 ms after.
    expect(heard).toEqual(["started 1000", "stopped 2100 with 1100"])
  })

  test("a pause shorter than the silence stays in one stretch", () => {
    const { heard, add } = vad()
    add(sound(400))
    add(quiet(400))
    add(sound(400))
    add(quiet(600))
    expect(heard.map((line) => line.split(" ")[0])).toEqual(["started", "stopped"])
  })

  test("a click and a steady low noise are not speech", () => {
    const { heard, add } = vad()
    add(quiet(500))
    add(sound(100))
    add(quiet(500))
    add(sound(3_000, 0.008))
    expect(heard).toEqual([])
  })
})

describe("under the call's own voice", () => {
  test("a faint sound, however long, is not the user", () => {
    const { heard, under } = vad()
    under(sound(3_000, 0.007))
    under(quiet(600))
    expect(heard).toEqual([])
  })

  test("with automatic gain it takes a louder one, and without it a quieter one will do", async () => {
    const started: boolean[] = []
    for (const autoGain of [false, true]) {
      const local = fakeLocal()
      cleanups.push(local.stop)
      const events: GrokEvent[] = []
      // oxlint-disable-next-line no-await-in-loop -- one case after another
      const up = await connectLocal({ config: local.config, silence: 300, settings: { language: "auto", autoGain } })
      cleanups.push(() => up.close())
      up.listen({ event: (event) => events.push(event), closed: () => {} })
      feed((pcm) => up.audio(pcm, true), Buffer.concat([sound(1_000, 0.02), quiet(600)]))
      // oxlint-disable-next-line no-await-in-loop
      await settle()
      started.push(events.some((event) => event.kind === "speech-started"))
    }
    expect(started).toEqual([true, false])
  })

  test("a short loud one is not either", () => {
    const { heard, under } = vad()
    under(sound(200))
    under(quiet(600))
    expect(heard).toEqual([])
  })

  test("a clear voice is, a quarter of a second in, and is taken from where it became clear", () => {
    const { heard, under } = vad()
    under(sound(1_000, 0.007))
    under(sound(240))
    expect(heard).toEqual([])
    under(sound(20))
    expect(heard).toEqual(["started 1000 under its own voice"])
    under(sound(340))
    under(quiet(500))
    // The 300 ms before it became clear, the 600 ms of it, and 200 ms after.
    expect(heard[1]).toBe("stopped 2100 with 1100")
  })

  test("what is clear is measured against how loud the user has been", () => {
    const { heard, add, under } = vad()
    add(sound(600, 0.5))
    add(quiet(600))
    expect(heard).toHaveLength(2)
    // A tenth as loud as they speak: more than the least that counts, and still not them.
    under(sound(1_000, 0.07))
    under(quiet(600))
    expect(heard).toHaveLength(2)
    under(sound(600, 0.5))
    expect(heard).toHaveLength(3)
  })

  test("speech that began in the quiet needs no more than ever, whatever is read meanwhile", () => {
    const { heard, add, under } = vad()
    add(sound(100, 0.02))
    under(sound(60, 0.02))
    expect(heard).toEqual(["started 0"])
  })
})

/** How long the audio handed to the recognizer was, in milliseconds. */
const handed = (line: string) => Number(line.split(" ").at(-1))

describe("what was said before it was taken for speech", () => {
  test("goes to the recognizer when a first short word was followed by a pause", () => {
    const { heard, add } = vad()
    add(quiet(1_000))
    add(sound(100))
    add(quiet(400))
    add(sound(600))
    add(quiet(600))
    expect(handed(heard[1])).toBe(300 + 100 + 400 + 600 + 200)
  })

  test("reaches no further back than a little, however long there was sound", () => {
    const { heard, add } = vad()
    for (let word = 0; word < 12; word++) {
      add(sound(100))
      add(quiet(400))
    }
    add(sound(600))
    add(quiet(600))
    expect(handed(heard.at(-1)!)).toBeGreaterThan(VAD.lead.most)
    expect(handed(heard.at(-1)!)).toBeLessThan(VAD.lead.most + 1_000)
  })
})

/** Silero takes faint speech for speech too: here anything above a canceller's hiss is. */
const eager = (): Detector => ({ name: "eager", frame: 20, judge: (pcm) => (level(pcm) > 0.001 ? 1 : 0) })

/** A stretch that begins under the call's own voice is handed over with its pre-roll and no more. */
describe("what is left of the call's own voice", () => {
  test("louder than what counts as loud at all, but not as loud as the user, is not handed over", async () => {
    const { heard, add, under } = vad(500, eager())
    add(sound(600, 0.5))
    add(quiet(1_200))
    await settle()
    heard.length = 0
    // Above 0.01 of full scale, below the share of how loud they have been.
    under(sound(3_000, 0.07))
    under(sound(600, 0.5))
    under(quiet(600))
    // 300 ms before they began, their 600 ms, and 200 ms after.
    expect(handed(heard[1])).toBe(1_100)
  })

  test("with short loud peaks in the first reading of a call, is not handed over", () => {
    const { heard, under } = vad(500, eager())
    for (let peak = 0; peak < 20; peak++) {
      under(sound(40, 0.03))
      under(sound(100, 0.007))
    }
    under(sound(600, 0.5))
    under(quiet(600))
    // No further back than the loud part that was counted, and its pre-roll: not the 2.3 s.
    expect(handed(heard[1])).toBeLessThanOrEqual(1_700)
  })

  test("is not handed over with what they say just after it, but for the pre-roll", () => {
    const { heard, add, under } = vad(500, eager())
    under(sound(2_000, 0.007))
    add(quiet(100))
    add(sound(600, 0.5))
    add(quiet(600))
    expect(handed(heard[1])).toBeLessThanOrEqual(1_100)
  })
})

describe("a long stretch", () => {
  test("is ended at a short pause once it has gone on for a while, and the rest is a stretch of its own", () => {
    const { heard, add } = vad(1_000)
    add(sound(21_000))
    add(quiet(300))
    add(sound(1_000))
    add(quiet(1_000))
    expect(heard.map((line) => line.split(" with")[0])).toEqual([
      "started 0",
      "stopped 21260",
      "started 21300",
      "stopped 23300",
    ])
  })

  test("is cut at its greatest length when there is no pause, and nothing of it is left out", () => {
    const { heard, add } = vad(1_000)
    add(sound(30_000))
    add(quiet(1_000))
    expect(heard).toEqual(["started 0", "stopped 28000 with 28000", "started 28000", "stopped 31000 with 2200"])
  })
})

describe("the detector", () => {
  test("is asked about one piece at a time, in order, however the audio comes in", async () => {
    const asked: number[] = []
    let open = 0
    const slow: Detector = {
      name: "slow",
      frame: 32,
      async judge(pcm) {
        expect(open++).toBe(0)
        asked.push(pcm.length)
        await Bun.sleep(1)
        open--
        return pcm.some((byte) => byte !== 0) ? 0.9 : 0.1
      },
    }
    const { heard, add } = vad(320, slow)
    add(Buffer.concat([quiet(320), sound(320), quiet(640)]))
    await eventually(() => heard.length === 2, "the stretch")
    expect(asked.every((length) => length === 32 * 48)).toBe(true)
    expect(heard).toEqual(["started 320", "stopped 960 with 832"])
  })

  test("that fails is stood in for by loudness, and says so once", async () => {
    let calls = 0
    const broken: Detector = {
      name: "broken",
      frame: 32,
      judge: () => (calls++ < 3 ? Promise.resolve(0) : Promise.reject(new Error("no session"))),
    }
    const { heard, add } = vad(320, broken)
    add(Buffer.concat([quiet(160), sound(640), quiet(640)]))
    await eventually(() => heard.length === 3, "the stretch")
    expect(heard[0]).toBe("failed: Error: no session")
    expect(heard.slice(1).map((line) => line.split(" ")[0])).toEqual(["started", "stopped"])
    expect(calls).toBe(4)
  })
})

describe("the call's own words", () => {
  const reading = "rebase 会把你的提交挪到目标分支的最新提交之后，历史是一条直线。要不要提交？"
  test("are known by most of them being in what it was saying, in the same order", () => {
    for (const heard of [
      "会把你的提交挪到目标分支",
      "Rebase会把你的题交挪到目标分支的最新提交之后。",
      "历史是一条直线",
    ])
      expect(echoes(heard, reading)).toBe(true)
  })

  test("are not what the user says of it, nor one word alone", () => {
    for (const heard of ["这个提交不对，先别动。", "停。", "stop", "好", "那历史会不会乱？", "不要 rebase，用 merge。"])
      expect(echoes(heard, reading)).toBe(false)
  })
})

/** One whose preparing never ends. */
const stuck = (name: string) => ({
  name,
  prepare: () => new Promise<void>(() => {}),
  async *speak() {},
  close() {},
})

describe("readying a speech output", () => {
  const works = { ...stuck("Works"), prepare: async () => {} }

  test("has one time for all of them, and each its turn in it", async () => {
    const began = Date.now()
    const never = firstSpeaker([stuck("A"), stuck("B"), stuck("C")], new AbortController().signal, began + 300)
    await expect(never).rejects.toThrow(/A: .*B: .*C: /)
    expect(Date.now() - began).toBeLessThan(1_000)
    const speakers = [stuck("A"), works]
    expect(await firstSpeaker(speakers, new AbortController().signal, Date.now() + 300)).toMatchObject([
      { from: "A", to: "Works" },
    ])
  })

  test("stops at once when the call is cancelled", async () => {
    const cancel = new AbortController()
    setTimeout(() => cancel.abort(), 20)
    const began = Date.now()
    await expect(firstSpeaker([stuck("A"), works], cancel.signal, began + 5_000)).rejects.toThrow()
    expect(Date.now() - began).toBeLessThan(500)
  })
})

/** One that gives a little sound, and then gives out if it `breaks`. */
const speaker = (name: string, breaks: boolean) => ({
  name,
  prepare: async () => {},
  async *speak() {
    yield sound(10)
    if (breaks) throw new Error("it gave out")
  },
  close() {},
})

/** A recognizer that can be had, and then answers or does not. */
const answering = (name: string, works: boolean) => ({
  name,
  check: () => Promise.resolve(),
  recognize: () => (works ? Promise.resolve(`heard by ${name}`) : Promise.reject(new Error("no answer"))),
})

describe("the local voice", () => {
  test("reports a stretch of speech the way Grok does, without ever taking it in", async () => {
    const { local, up, events, kinds } = await connected()
    local.transcripts.push("跑一遍测试\n。")
    feed((pcm) => up.audio(pcm), Buffer.concat([quiet(500), sound(600), quiet(600)]))
    await eventually(() => kinds().includes("user-transcript"), "the words")
    expect(events).toEqual([
      { kind: "speech-started", itemID: "local_1", audioStartMs: 500 },
      { kind: "speech-stopped", itemID: "local_1", audioEndMs: 1_600 },
      { kind: "user-transcript", itemID: "local_1", text: "跑一遍测试。" },
    ])
    // The stretch with its pre-roll and tail, as a WAV file.
    expect(local.state.bytes).toBe(44 + 1_100 * 48)
  })

  test("sound that is no words comes as an empty transcript", async () => {
    expect(["", " .", "。\n", "…"].map(words)).toEqual(["", "", "", ""])
    // What whisper writes for silence is left out of whisper's answers, and of nobody else's.
    expect(["[BLANK_AUDIO]", " Thank you. ", "(音乐)", "请不吝点赞 订阅", " you"].map(notHeard)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ])
    for (const said of [" Thank you, now run it. ", "把页面上的感谢观看删掉。", "字幕组的脚本跑一下。"])
      expect(notHeard(said)).toBe(false)
    const { local, up, events, kinds } = await connected()
    local.transcripts.push(" Thank you.")
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(600), quiet(600)]))
    await eventually(() => kinds().includes("user-transcript"), "the transcript")
    expect(events.at(-1)).toMatchObject({ kind: "user-transcript", text: "" })
  })

  test("words that whisper invents for silence are his when another recognizer heard them", async () => {
    const local = fakeLocal()
    cleanups.push(local.stop)
    const events: GrokEvent[] = []
    const heard = ["Thank you.", "you"]
    const up = await connectLocal({
      config: {
        ...local.config,
        recognizers: () => [{ name: "Hex", check: async () => {}, recognize: async () => heard.shift() ?? "" }],
      },
      silence: 300,
      settings: { language: "auto" },
    })
    cleanups.push(() => up.close())
    up.listen({ event: (event) => events.push(event), closed: () => {} })
    for (const _ of [1, 2]) feed((pcm) => up.audio(pcm), Buffer.concat([sound(400), quiet(400)]))
    await eventually(() => events.filter((event) => event.kind === "user-transcript").length === 2, "the words")
    expect(events.flatMap((event) => (event.kind === "user-transcript" ? [event.text] : []))).toEqual([
      "Thank you.",
      "you",
    ])
  })

  test("the language set is the one spoken to it: what it reads is told from the text", async () => {
    const local = fakeLocal()
    cleanups.push(local.stop)
    const heard: string[] = []
    const recognizer = {
      name: "Hex",
      check: () => Promise.resolve(),
      recognize: async (_: Uint8Array, input: { language: string }) => (heard.push(input.language), "好的。"),
    }
    const events: GrokEvent[] = []
    const up = await connectLocal({
      config: { ...local.config, recognizers: () => [recognizer] },
      silence: 300,
      settings: { language: "zh-CN" },
    })
    cleanups.push(() => up.close())
    up.listen({ event: (event) => events.push(event), closed: () => {} })
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(400), quiet(400)]))
    await eventually(() => heard.length === 1, "the words")
    say(up, "All three tests pass.")
    await eventually(() => events.some((event) => event.kind === "response-done"), "the end of it")
    expect(heard).toEqual(["zh"])
    expect(JSON.parse(local.asked()[0])).toEqual({ text: "All three tests pass.", language: "auto" })
  })

  test("a text is reported as Grok reports one it was given to say, in whole samples", async () => {
    const { local, up, events, kinds } = await connected()
    say(up, "一共三个测试通过了。")
    await eventually(() => kinds().includes("response-done"), "the end of it")
    expect(kinds()[0]).toBe("response-created")
    expect(events.at(-1)).toMatchObject({ kind: "response-done", status: "completed" })
    const said = events.flatMap((event) => (event.kind === "assistant-delta" ? [event.text] : []))
    expect(said.join("")).toBe("一共三个测试通过了。")
    expect(events.find((event) => event.kind === "assistant-done")).toMatchObject({ text: "一共三个测试通过了。" })
    const pieces = events.flatMap((event) => (event.kind === "audio" ? [Buffer.from(event.audio, "base64")] : []))
    expect(pieces.every((piece) => piece.length % 2 === 0)).toBe(true)
    expect(Buffer.concat(pieces).length).toBe(9_600)
    expect(JSON.parse(local.asked()[0])).toEqual({ text: "一共三个测试通过了。", language: "auto" })
  })

  test("speech over a reading stops it: the request is closed and nothing more of it arrives", async () => {
    const { local, up, events } = await connected("endless")
    const played: number[] = []
    let cleared = 0
    const wire = new Wire(
      {
        send: (message) => up.send(message),
        play: (pcm) => played.push(pcm.length) > 0,
        clear: () => cleared++,
        error: () => undefined,
      },
      { began: () => {}, partial: () => {}, paused: () => {}, heard: () => {}, gone: () => {} },
      { playEnd: 0 },
    )
    up.listen({ event: (event) => (events.push(event), wire.handle(event)), closed: () => {} })
    const spoken = wire.say("一段很长很长很长很长的话。")
    await eventually(() => played.length > 3, "sound")
    feed((pcm) => up.audio(pcm), sound(400))
    expect((await spoken).how).toBe("cut")
    expect(cleared).toBe(1)
    const heard = played.length
    await eventually(() => local.asked().includes("closed"), "the request to be closed")
    expect(played.length).toBe(heard)
    expect(events.some((event) => event.kind === "response-done")).toBe(false)
  })

  test("a stretch that cannot be taken down is tried again, then reported as not heard, and the call goes on", async () => {
    const { local, up, events, closed, kinds } = await connected()
    local.state.down = true
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(600), quiet(600)]))
    await eventually(() => kinds().includes("user-unheard"), "the report")
    expect(local.state.attempts).toBe(2)
    expect(events.slice(2)).toEqual([
      {
        kind: "error",
        message: expect.stringMatching(/^Speech recognition failed: whisper at 127\.0\.0\.1:\d+: HTTP 500$/),
        code: "hearingUnavailable",
      },
      { kind: "user-unheard", itemID: "local_1" },
    ])
    expect(closed).toEqual([])
    // The next stretch is taken down as ever.
    local.state.down = false
    local.transcripts.push("再说一遍。")
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(600), quiet(600)]))
    await eventually(() => kinds().includes("user-transcript"), "the words")
    expect(events.at(-1)).toEqual({ kind: "user-transcript", itemID: "local_2", text: "再说一遍。" })
    expect(local.running()).toBe(true)
  })

  test("a stretch that is taken down at the second try is heard, and nothing is said of the first", async () => {
    const { local, up, events, kinds } = await connected()
    local.state.failing = 1
    local.transcripts.push("跑一遍测试。")
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(600), quiet(600)]))
    await eventually(() => kinds().includes("user-transcript"), "the words")
    expect(local.state.attempts).toBe(2)
    expect(kinds()).toEqual(["speech-started", "speech-stopped", "user-transcript"])
    expect(events.at(-1)).toMatchObject({ text: "跑一遍测试。" })
  })

  for (const [behaviour, why, status] of [
    ["refuse", "generation failed", "unread"],
    ["break", "socket connection was closed", "broken"],
    ["crash", "exit code 3", "unread"],
  ]) {
    test(`the call goes on when the service fails, and the next text tries again: ${behaviour}`, async () => {
      const local = fakeLocal(behaviour)
      cleanups.push(local.stop)
      const events: GrokEvent[] = []
      const closed: string[] = []
      const logged: Record<string, unknown>[] = []
      const up = await connectLocal({
        config: local.config,
        silence: 500,
        settings: { language: "auto" },
        log: (entry) => logged.push(entry),
      })
      cleanups.push(() => up.close())
      up.listen({ event: (event) => events.push(event), closed: (reason) => closed.push(reason) })
      const ended = () => events.filter((event) => event.kind === "response-done")
      say(up, "好了。")
      await eventually(() => ended().length === 1, "the first failure")
      say(up, "还在。")
      await eventually(() => ended().length === 2, "the second try")
      expect(ended()).toMatchObject([{ status }, { status }])
      expect(logged).toContainEqual({ type: "local", unread: expect.stringContaining(why) })
      // A text that broke off is said to have; one that never sounded is for whoever asked to say.
      expect(events.filter((event) => event.kind === "error")).toMatchObject(
        status === "broken" ? [{ code: "readUnavailable" }, { code: "readUnavailable" }] : [],
      )
      expect(local.asked().join(" ")).toContain("还在")
      expect(closed).toEqual([])
    })
  }

  test("a text no speech output can make is reported as unread", async () => {
    const local = fakeLocal("refuse")
    cleanups.push(local.stop)
    const up = await connectLocal({ config: local.config, silence: 500, settings: { language: "auto" } })
    cleanups.push(() => up.close())
    const wire = new Wire(
      { send: (message) => up.send(message), play: () => true, clear: () => {}, error: () => {} },
      { began: () => {}, partial: () => {}, paused: () => {}, heard: () => {}, gone: () => {} },
      { playEnd: 0 },
    )
    up.listen({ event: (event) => wire.handle(event), closed: () => {} })
    expect(await wire.say("好了。")).toEqual({ how: "unread", text: "" })
  })

  test("connects without a voice that cannot be had, and says so by name of the message", async () => {
    /* oxlint-disable no-await-in-loop -- one case after another */
    for (const fail of ["load-error", "none"]) {
      const local = fakeLocal(fail)
      cleanups.push(local.stop)
      const up = await connectLocal({
        config: fail === "none" ? { ...local.config, speakers: () => [] } : local.config,
        silence: 500,
        settings: { language: "auto" },
      })
      cleanups.push(() => up.close())
      expect(up.told).toMatchObject([{ code: "readUnavailable" }])
      const events: GrokEvent[] = []
      up.listen({ event: (event) => events.push(event), closed: () => {} })
      say(up, "好了。")
      await eventually(() => events.some((event) => event.kind === "response-done"), "the text")
      expect(events.at(-1)).toMatchObject({ status: "unread" })
    }
    /* oxlint-enable no-await-in-loop */
  })

  test("says which recognizer cannot be used, and takes speech down with the other from the start", async () => {
    const local = fakeLocal()
    cleanups.push(local.stop)
    const events: GrokEvent[] = []
    const asked: string[] = []
    const recognizer = (name: string, works: boolean) => ({
      name,
      check: () => (works ? Promise.resolve() : Promise.reject(new Error("its model is not there"))),
      recognize: async () => (asked.push(name), `heard by ${name}`),
    })
    const up = await connectLocal({
      config: { ...local.config, recognizers: () => [recognizer("Hex", false), recognizer("whisper", true)] },
      silence: 300,
      settings: { language: "auto" },
    })
    cleanups.push(() => up.close())
    up.listen({ event: (event) => events.push(event), closed: () => {} })
    expect(up.told).toEqual([
      { message: "Hex cannot take speech down (its model is not there), so whisper does.", code: "hearingInstead" },
    ])
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(400), quiet(400)]))
    await eventually(() => events.some((event) => event.kind === "user-transcript"), "the words")
    expect(asked).toEqual(["whisper"])
  })

  test("names it when another recognizer steps in during a call", async () => {
    const local = fakeLocal()
    cleanups.push(local.stop)
    const events: GrokEvent[] = []
    const up = await connectLocal({
      config: { ...local.config, recognizers: () => [answering("Hex", false), answering("whisper", true)] },
      silence: 300,
      settings: { language: "auto" },
    })
    cleanups.push(() => up.close())
    up.listen({ event: (event) => events.push(event), closed: () => {} })
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(400), quiet(400)]))
    await eventually(() => events.some((event) => event.kind === "user-transcript"), "the words")
    expect(events).toContainEqual({
      kind: "error",
      message: "whisper is taking speech down now.",
      code: "hearingInstead",
    })
  })

  test("a text that breaks off part way is reported as cut, not as said", async () => {
    const local = fakeLocal()
    cleanups.push(local.stop)
    const changes: string[] = []
    const up = await connectLocal({
      config: {
        ...local.config,
        speakers: () => [speaker("First", true), { ...speaker("Second", false), system: true }],
      },
      silence: 500,
      settings: { language: "auto" },
      changed: (change) => changes.push(`${change.from} > ${change.to}`),
    })
    cleanups.push(() => up.close())
    const wire = new Wire(
      { send: (message) => up.send(message), play: () => true, clear: () => {}, error: () => {} },
      { began: () => {}, partial: () => {}, paused: () => {}, heard: () => {}, gone: () => {} },
      { playEnd: 0 },
    )
    up.listen({ event: (event) => wire.handle(event), closed: () => {} })
    expect(await wire.say("一段很长很长的话。")).toMatchObject({ how: "cut", short: true })
    // Once is not yet given up on.
    expect(changes).toEqual([])
    expect(await wire.say("又一段很长很长的话。")).toMatchObject({ how: "cut", short: true })
    expect(changes).toEqual(["First > Second"])
    expect(await wire.say("下一段。")).toMatchObject({ how: "heard", text: "下一段。" })
  })

  test("closing it ends the service", async () => {
    const { local, up, closed } = await connected()
    expect(local.running()).toBe(true)
    up.close()
    await eventually(() => !local.running(), "the service to be gone")
    expect(closed).toEqual([])
  })

  test("it is not set up when the recognizer cannot be had", async () => {
    const local = fakeLocal()
    cleanups.push(local.stop)
    await expect(
      connectLocal({
        config: { ...local.config, recognizers: () => [whisper("http://127.0.0.1:1/inference")] },
        silence: 500,
        settings: { language: "auto" },
      }),
    ).rejects.toThrow("No speech recognition can be used: whisper at 127.0.0.1:1")
  })
})

describe("what another voice was still saying", () => {
  test("is not taken for the user's words, however many texts it was", async () => {
    const { local, up, events } = await connected()
    up.recall?.("测试都通过了，一共三百六十四个。")
    up.recall?.("登录页的按钮挪到了右边。")
    say(up, "文档已经更新好了。")
    say(up, "还有一件事情要说。")
    await eventually(() => events.filter((event) => event.kind === "response-done").length === 2, "both read")
    local.transcripts.push("测试都通过了，一共三百六十四个。")
    feed((pcm) => up.audio(pcm, true), Buffer.concat([quiet(400), sound(800), quiet(900)]))
    await eventually(() => events.some((event) => event.kind === "user-transcript"), "the words")
    expect(events.find((event) => event.kind === "user-transcript")).toMatchObject({ text: "" })
  })
})

describe("a text given to be heard after another", () => {
  test("is made once the one before is all here, and follows it at the speaker", async () => {
    const { up, events } = await connected()
    const played: { start: number; end: number }[] = []
    const loudspeaker = { playEnd: 0 }
    const wire = new Wire(
      {
        send: (message) => up.send(message),
        play: (pcm) => {
          const start = Math.max(Date.now(), loudspeaker.playEnd)
          played.push({ start, end: start + pcm.length / 48 })
          return true
        },
        clear: () => {},
        error: () => {},
        local: true,
      },
      { began: () => {}, partial: () => {}, paused: () => {}, heard: () => {}, gone: () => {} },
      loudspeaker,
    )
    up.listen({ event: (event) => (events.push(event), wire.handle(event)), closed: () => {} })
    let second: Promise<{ how: string; silence?: number }> | undefined
    const first = await wire.say("测试都通过了。", undefined, undefined, () => {
      second = wire.say("接下来我会更新文档。")
    })
    expect([first.how, (await second!).how, (await second!).silence]).toEqual(["heard", "heard", 0])
    const kinds = events.map((event) => event.kind).filter((kind) => kind.startsWith("response-"))
    expect(kinds).toEqual(["response-created", "response-done", "response-created", "response-done"])
    expect(played.slice(1).every((each, index) => each.start === played[index].end)).toBe(true)
  })
})

describe("whose voice a stretch is in", () => {
  test("is told with its words", async () => {
    const local = fakeLocal("ok")
    local.transcripts.push("帮我跑一遍测试。")
    const events: GrokEvent[] = []
    const judged: number[] = []
    const up = await connectLocal({
      config: local.config,
      silence: 500,
      settings: { language: "auto" },
      judge: async (pcm) => {
        judged.push(pcm.length / 48)
        return { other: true, seconds: 1.1 }
      },
    })
    cleanups.push(local.stop, () => up.close())
    up.listen({ event: (event) => events.push(event), closed: () => {} })
    feed((pcm) => up.audio(pcm), Buffer.concat([quiet(1_000), sound(600), quiet(600)]))
    await eventually(() => events.some((event) => event.kind === "user-transcript"), "the words")
    expect(events.find((event) => event.kind === "user-transcript")).toMatchObject({
      text: "帮我跑一遍测试。",
      voice: { other: true },
    })
    expect(judged).toEqual([1100])
  })
})

describe("whether something is still to be recognised", () => {
  test("is so from a stretch's first sound until its words", async () => {
    const { local, up, kinds } = await connected()
    local.transcripts.push("跑一遍测试。")
    expect(up.busy?.()).toBe(false)
    feed((pcm) => up.audio(pcm), Buffer.concat([quiet(500), sound(600)]))
    await eventually(() => kinds().includes("speech-started"), "the speech")
    expect(up.busy?.()).toBe(true)
    feed((pcm) => up.audio(pcm), quiet(600))
    await eventually(() => kinds().includes("user-transcript"), "the words")
    expect(up.busy?.()).toBe(false)
  })
})

describe("a check of the voice that is slow", () => {
  test("does not hold the words back, and what it says later changes nothing", async () => {
    const local = fakeLocal("ok")
    local.transcripts.push("帮我跑一遍测试。")
    const events: GrokEvent[] = []
    let judged!: (voice: { other: boolean; seconds: number }) => void
    const up = await connectLocal({
      config: local.config,
      silence: 500,
      settings: { language: "auto" },
      judge: () => new Promise((resolve) => (judged = resolve)),
    })
    cleanups.push(local.stop, () => up.close())
    up.listen({ event: (event) => events.push(event), closed: () => {} })
    feed((pcm) => up.audio(pcm), Buffer.concat([quiet(500), sound(600), quiet(600)]))
    await eventually(() => events.some((event) => event.kind === "user-transcript"), "the words", 2_000)
    expect(events.at(-1)).toEqual({ kind: "user-transcript", itemID: "local_1", text: "帮我跑一遍测试。" })
    expect(up.busy?.()).toBe(false)
    judged({ other: true, seconds: 0.6 })
    await Bun.sleep(20)
    expect(events.some((event) => event.kind === "user-other")).toBe(false)
  })
})

describe("the key let go in the middle of a stretch", () => {
  test("ends it at once with what was captured, without waiting for the silence", async () => {
    const { local, up, events } = await connected("ok", 5_000)
    local.transcripts.push("只看一下表结构。")
    feed((pcm) => up.audio(pcm), Buffer.concat([quiet(500), sound(600)]))
    up.cut!()
    // What was still on its way counts, and the muted silence after it.
    feed((pcm) => up.audio(pcm), Buffer.concat([sound(40), quiet(100)]))
    await eventually(() => events.some((event) => event.kind === "user-transcript"), "the words", 1_000)
    expect(events.map((event) => event.kind)).toContain("speech-stopped")
    expect(up.busy?.()).toBe(false)
  })

  test("leaves nothing open when too little was said to be speech", async () => {
    const { up, events } = await connected("ok", 5_000)
    feed((pcm) => up.audio(pcm), Buffer.concat([quiet(500), sound(40)]))
    up.cut!()
    await eventually(() => !up.busy?.(), "it to be given up", 1_000)
    expect(events).toEqual([])
  })
})

/** A voice that sounds as many bytes as it is told, or none at all. */
const stub = (id: string | undefined, bytes: number, more: Partial<Speaker> = {}): Speaker => ({
  id,
  name: id ? "Aria" : "System",
  prepare: async () => {},
  async *speak() {
    if (!bytes) throw new Error("it is broken")
    yield new Uint8Array(bytes)
  },
  close: () => {},
  ...more,
})

async function withVoices(config: Partial<LocalConfig>, failed: string[] = []) {
  const local = fakeLocal()
  cleanups.push(local.stop)
  const events: GrokEvent[] = []
  const up = await connectLocal({
    config: { ...local.config, ...config },
    silence: 500,
    settings: { language: "auto" },
    failed: (voice) => failed.push(voice),
  })
  cleanups.push(() => up.close())
  up.listen({ event: (event) => events.push(event), closed: () => {} })
  const over = () => events.filter((event) => event.kind === "response-done").length
  const sounds = () =>
    events.flatMap((event) => (event.kind === "audio" ? [Buffer.from(event.audio, "base64").length] : []))
  return { up, events, over, sounds }
}

describe("two voices of one name", () => {
  test("are told apart: the other one is tried afresh after this one has failed", async () => {
    let chosen = stub("a", 0)
    const failed: string[] = []
    const system = stub(undefined, 200, { system: true })
    const { up, over, sounds } = await withVoices({ speakers: () => [chosen, system] }, failed)
    for (const [count, text] of ["one", "two"].entries()) {
      say(up, text)
      // oxlint-disable-next-line no-await-in-loop -- one text after another
      await eventually(() => over() === count + 1, "the text")
    }
    chosen = stub("b", 400)
    say(up, "three")
    await eventually(() => over() === 3, "the text")
    expect(sounds()).toEqual([200, 200, 400])
    expect(failed).toEqual(["a", "a"])
  })
})

describe("a voice tried in a call, whose model has to be loaded", () => {
  test("has the time a load takes, keeps the call waiting for it, and is held until it is over", async () => {
    const { first } = SPEAK
    const { keepalive } = LOCAL
    SPEAK.first = 40
    LOCAL.keepalive = 20
    try {
      const held: string[] = []
      const slow = stub("b", 400, { service: {}, prepare: async () => void (await Bun.sleep(150)) })
      const { up, events, over, sounds } = await withVoices({
        speaker: () => slow,
        hold: (preview) => {
          held.push(`held ${preview}`)
          return () => held.push("released")
        },
      })
      up.send({
        type: "conversation.item.create",
        item: { type: "force_message", role: "assistant", content: [{ type: "output_text", text: "Hi", voice: "b" }] },
      })
      await eventually(() => over() === 1, "the preview")
      expect(sounds()).toEqual([400])
      expect(events.filter((event) => event.kind === "assistant-delta" && !event.text).length).toBeGreaterThan(2)
      expect(held).toEqual(["held b", "released"])
    } finally {
      SPEAK.first = first
      LOCAL.keepalive = keepalive
    }
  })
})

/** A connection whose recognizer says these, and a sound of this long while its voice sounds. */
async function shortly(transcripts: string[], more: Partial<Parameters<typeof connectLocal>[0]> = {}) {
  const local = fakeLocal()
  cleanups.push(local.stop)
  local.transcripts.push(...transcripts)
  const events: GrokEvent[] = []
  const log: Record<string, unknown>[] = []
  const up = await connectLocal({
    config: local.config,
    silence: 500,
    settings: { language: "auto" },
    log: (entry) => log.push(entry),
    ...more,
  })
  cleanups.push(() => up.close())
  up.listen({ event: (event) => events.push(event), closed: () => {} })
  return {
    local,
    up,
    events,
    /** A sound of this long under the call's own voice, and the quiet after it. */
    under: (milliseconds: number) =>
      feed((pcm) => up.audio(pcm, true), Buffer.concat([sound(milliseconds), quiet(500)])),
    outcomes: () => log.flatMap((entry) => (entry.outcome ? [entry.outcome] : [])),
    rejected: () => log.flatMap((entry) => (entry.rejected ? [entry.rejected] : [])),
    log,
  }
}

/** The voice says this now, so that it is what is being read. */
async function sounding(f: Awaited<ReturnType<typeof shortly>>, text: string) {
  say(f.up, text)
  await eventually(() => f.events.some((event) => event.kind === "response-done"), "the end of it")
  f.events.splice(0)
}

describe("a sound under the call's own voice too short to stop it", () => {
  for (const [said, heard] of [
    ["停。", "停。"],
    ["Stop.", "Stop."],
    ["挂了", "挂了"],
  ])
    test(`that is all "${said}" is told of, and is no stretch of speech`, async () => {
      const f = await shortly([heard])
      f.under(180)
      await eventually(() => f.events.length > 0, "the phrase")
      expect(f.events).toEqual([{ kind: "user-phrase", itemID: "local_short_1", text: heard }])
    })

  test("that is anything else does nothing: not the words, and not another phrase", async () => {
    const f = await shortly(["好的", "静音", "stop the server"])
    for (const _ of [1, 2, 3]) {
      f.under(180)
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await eventually(() => f.outcomes().length === _, "what became of it")
    }
    expect(f.outcomes()).toEqual(["no phrase", "no phrase", "no phrase"])
    expect(f.events).toEqual([])
  })

  test("is not obeyed when the phrase is in what is being read", async () => {
    const f = await shortly(["stop", "停"])
    await sounding(f, "Press Stop to end the run. 先停一下服务。")
    for (const count of [1, 2]) {
      f.under(180)
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await eventually(() => f.outcomes().length === count, "what became of it")
    }
    expect(f.outcomes()).toEqual(["in what was read", "in what was read"])
    expect(f.events).toEqual([])
  })

  test("as short as a keystroke is not taken down at all, and its length and loudness are written", async () => {
    const f = await shortly(["stop"])
    f.under(40)
    await settle()
    expect(f.local.state.attempts).toBe(0)
    expect(f.events).toEqual([])
    expect(f.rejected()).toEqual([{ voiced: 40, loud: 40, level: expect.any(Number), peak: expect.any(Number) }])
    expect(JSON.stringify(f.log.filter((entry) => entry.rejected))).not.toContain("stop")
  })

  test("as long as a cough does not stop or cut the reading", async () => {
    const f = await shortly([""])
    f.under(220)
    await eventually(() => f.outcomes().length === 1, "what became of it")
    expect(f.events).toEqual([])
  })

  test("is taken down one at a time: what comes meanwhile is dropped", async () => {
    let asked = 0
    let answer!: (text: string) => void
    const f = await shortly([], {})
    f.local.config.recognizers = () => [
      { name: "Hex", check: async () => {}, recognize: () => (asked++, new Promise((resolve) => (answer = resolve))) },
    ]
    for (let count = 0; count < 5; count++) f.under(180)
    await eventually(() => f.outcomes().length === 4, "the rest dropped")
    expect(asked).toBe(1)
    expect(f.outcomes()).toEqual(["dropped", "dropped", "dropped", "dropped"])
    answer("stop")
    await eventually(() => f.events.length === 1, "the phrase")
  })

  test("is given up when they really start to speak", async () => {
    const signals: AbortSignal[] = []
    const f = await shortly([])
    f.local.config.recognizers = () => [
      {
        name: "Hex",
        check: async () => {},
        recognize: (_, { signal }) => (signals.push(signal), new Promise(() => {})),
      },
    ]
    f.under(180)
    await eventually(() => signals.length === 1, "it asked")
    feed((pcm) => f.up.audio(pcm, true), sound(400))
    await eventually(() => f.events.some((event) => event.kind === "speech-started"), "the speech")
    expect(signals[0].aborted).toBe(true)
  })

  test("is not obeyed with only the user's voice taken, and says that it is too short to tell", async () => {
    const f = await shortly(["停"], { onlyMine: () => true, judge: async () => judgement(undefined, 0.2) })
    f.under(180)
    await eventually(() => f.events.length > 0, "what is said of it")
    expect(f.events).toEqual([
      { kind: "error", message: "Too short to tell whose voice it was, so it was not acted on: 停" },
    ])
  })

  test("in a stranger's voice is not even taken down, and in the user's own is obeyed", async () => {
    let other = true
    const f = await shortly(["停"], {
      onlyMine: () => true,
      judge: async () => ({ score: other ? 0.1 : 0.9, seconds: 0.3, other }),
    })
    f.under(180)
    await eventually(() => f.outcomes().length === 1, "what became of it")
    expect(f.local.state.attempts).toBe(0)
    expect(f.events).toEqual([])
    other = false
    f.under(180)
    await eventually(() => f.events.length > 0, "the phrase")
    expect(f.events[0]).toMatchObject({ kind: "user-phrase", text: "停" })
  })
})

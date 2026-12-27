import { afterEach, describe, expect, test } from "bun:test"

import { keyOf, loadLists, resetLists, saveLists } from "../src/server/lists"
import { openaiRecognizer, openaiSpeaker } from "../src/server/openai"
import { readOptions } from "../src/server/options"
import { fromWav, wav } from "../src/server/pcm"
import { CutShort, SPEAK, speakWith, type Speaker } from "../src/server/speak"
import { filled } from "../src/shared/entries"
import { sound } from "./support/local"

const cleanups: (() => unknown)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** A speaker that does what it is told. */
function fake(name: string, does: "works" | "unready" | "fails" | "hangs" | "cut" | "silent") {
  const speaker: Speaker & { said: string[] } = {
    name,
    said: [],
    prepare: async () => {
      if (does === "unready") throw new Error("not there")
    },
    async *speak(text) {
      speaker.said.push(text)
      if (does === "fails") throw new Error("it broke")
      if (does === "silent") return
      if (does === "hangs") await new Promise(() => {})
      yield new Uint8Array([1, 2])
      if (does === "cut") throw new Error("it stopped")
    },
    close() {},
  }
  return speaker
}

async function heard(speakers: Speaker[], budget?: number) {
  const took: string[] = []
  const pieces: Uint8Array[] = []
  const signal = new AbortController().signal
  const reading = speakWith(speakers, "Hello.", {
    signal,
    call: signal,
    budget,
    took: (speaker, why) => took.push(`${speaker.name} after ${why}`),
  })
  for await (const piece of reading) pieces.push(piece)
  return { took, pieces: pieces.length }
}

const names = (speakers: Speaker[]) => speakers.map((speaker) => speaker.name)

describe("speech outputs in order", () => {
  test("the first that works is the only one asked", async () => {
    const second = fake("b", "works")
    expect(await heard([fake("a", "works"), second])).toEqual({ took: [], pieces: 1 })
    expect(second.said).toEqual([])
  })

  for (const [does, why] of [
    ["unready", "not there"],
    ["fails", "it broke"],
    ["silent", "it sent no sound"],
    ["hangs", "no sound after"],
  ] as const) {
    test(`the next reads for one that is ${does}, is told, and is asked first from then on`, async () => {
      const speakers = [fake("a", does), fake("b", "works")]
      const { took, pieces } = await heard(speakers, 200)
      expect(took).toHaveLength(1)
      expect(took[0]).toStartWith(`b after a: ${why}`)
      expect(pieces).toBe(1)
      expect(names(speakers)).toEqual(["b", "a"])
    })
  }

  test("a text that has begun to sound is never started again by another", async () => {
    const next = fake("b", "works")
    const speakers = [fake("a", "cut"), next]
    await expect(heard(speakers)).rejects.toBeInstanceOf(CutShort)
    expect(next.said).toEqual([])
    expect(names(speakers)).toEqual(["b", "a"])
  })

  test("when none can, every reason is given", async () => {
    await expect(heard([fake("a", "fails"), fake("b", "unready")])).rejects.toThrow("a: it broke; b: not there")
  })
})

function context(connections: Record<string, string> = {}) {
  const kept = new Map<string, unknown>()
  const all = Object.keys(connections).map((label) => ({ type: "credential", id: label, label }))
  return {
    kept,
    storage: {
      get: async (key: string) => kept.get(key),
      set: async (key: string, value: unknown) => {
        // As the app's own does: its column takes no null.
        if (value === null || value === undefined) throw new Error("NOT NULL constraint failed: kv.value")
        kept.set(key, value)
      },
      remove: async (key: string) => void kept.delete(key),
    },
    integration: {
      get: async () => ({ data: { connections: all } }),
      connection: {
        active: async () => all[0],
        resolve: async (connection: { label: string }) => ({ type: "key", key: connections[connection.label] }),
      },
    },
  }
}

describe("the lists", () => {
  test("give every entry an id of its own, a name and a switch", () => {
    const { engines, speech } = filled({
      engines: [{ kind: "grok" }, { kind: "grok", id: "grok" }, { kind: "local", enabled: false }],
      recognition: [],
      speech: [{ kind: "openai", url: "http://x/v1", model: "tts-1", voice: "a" }],
    })
    expect(engines.map((each) => [each.id, each.name, each.enabled])).toEqual([
      ["grok-2", "Grok", true],
      ["grok", "Grok", true],
      ["local", "Local", false],
    ])
    expect(speech[0]?.name).toBe("tts-1")
  })

  test("a broken entry in the options is named, and no key can be written in one", () => {
    expect(readOptions({ speech: [{ kind: "remote" }] }).problem).toContain("speech.0.url")
    expect(readOptions({ recognition: [{ kind: "siri" }] }).problem).toContain("recognition.0.kind")
    const keyed = { kind: "openai", url: "http://x/v1", model: "m", apiKey: "sk-1" }
    expect(readOptions({ recognition: [keyed] }).problem).toContain("apiKey")
  })

  test("are the plugin options until stored, then what is stored, until dropped", async () => {
    const ctx = context()
    const { options } = readOptions({ engines: [{ kind: "local" }] })
    const before = await loadLists(ctx as never, options)
    expect([before.stored, before.lists.engines.map((each) => each.kind)]).toEqual([false, ["local"]])
    await saveLists(ctx as never, { engines: [{ kind: "grok" }], recognition: [], speech: [] })
    const after = await loadLists(ctx as never, options)
    expect([after.stored, after.lists.engines.map((each) => each.kind)]).toEqual([true, ["grok"]])
    await resetLists(ctx as never)
    expect((await loadLists(ctx as never, options)).stored).toBe(false)
  })

  test("that cannot be read are said to be, and the options are used", async () => {
    const ctx = context()
    ctx.kept.set("lists", { engines: [{ kind: "nothing" }] })
    const read = await loadLists(ctx as never, readOptions({}).options)
    expect(read.problem).toContain("cannot be read")
    expect(read.lists.engines.map((each) => each.kind)).toEqual(["grok", "local"])
  })

  test("are not stored when an entry is broken", async () => {
    const ctx = context()
    const broken = { engines: [], recognition: [{ kind: "whisper", url: "nowhere" }], speech: [] }
    await expect(saveLists(ctx as never, broken)).rejects.toThrow()
    expect(ctx.kept.size).toBe(0)
  })

  test("take a key from a connection by its label or from the environment, and say what is missing", async () => {
    const ctx = context({ Work: "sk-work" }) as never
    expect(await keyOf(ctx, {})).toBeUndefined()
    expect(await keyOf(ctx, { connection: "Work" })).toBe("sk-work")
    expect(await keyOf(ctx, { integration: "openai" })).toBe("sk-work")
    await expect(keyOf(ctx, { connection: "Home" })).rejects.toThrow('named "Home" for openai')
    await expect(keyOf(ctx, { keyEnv: "OPENCODE_SAYSO_NO_SUCH_KEY" })).rejects.toThrow("is not set")
  })
})

/** A WAV file of one tone at some rate, in one or two channels. */
function recording(rate: number, channels: number, milliseconds: number) {
  const frames = (rate * milliseconds) / 1000
  const pcm = Buffer.alloc(frames * channels * 2)
  for (let index = 0; index < frames * channels; index++) pcm.writeInt16LE(1_000, index * 2)
  const file = Buffer.from(wav(pcm))
  file.writeUInt16LE(channels, 22)
  file.writeUInt32LE(rate, 24)
  return file
}

async function converted(file: Buffer) {
  const pieces: Uint8Array[] = []
  // In pieces that end in the middle of the header and of samples.
  async function* stream() {
    for (let at = 0; at < file.length; at += 1_001) yield file.subarray(at, at + 1_001)
  }
  for await (const piece of fromWav(stream())) pieces.push(piece)
  return Buffer.concat(pieces)
}

describe("sound at another rate", () => {
  for (const [rate, channels] of [
    [24_000, 1],
    [48_000, 2],
    [16_000, 1],
    [22_050, 1],
  ] as const) {
    test(`${rate} Hz in ${channels} is made 24 kHz mono of the same length`, async () => {
      const out = await converted(recording(rate, channels, 500))
      expect(Math.abs(out.length - 24_000)).toBeLessThanOrEqual(8)
      expect(out.readInt16LE(1_000)).toBe(1_000)
    })
  }

  test("what is no WAV is refused", async () => {
    await expect(converted(Buffer.from("ID3 this is an mp3 file, not a wave"))).rejects.toThrow("no WAV sound")
  })
})

function server(status = 200) {
  const asked: { path: string; key: string | null; body?: unknown }[] = []
  const running = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      const entry: (typeof asked)[number] = { path: pathname, key: request.headers.get("authorization") }
      asked.push(entry)
      if (status !== 200) return new Response("bad key sk-secret", { status })
      if (pathname === "/v1/models") return new Response("no list", { status: 404 })
      if (pathname === "/v1/audio/speech") {
        entry.body = await request.json()
        return new Response(recording(48_000, 1, 100))
      }
      const form = await request.formData()
      entry.body = { model: form.get("model"), language: form.get("language") }
      return Response.json({ text: "run the tests" })
    },
  })
  cleanups.push(() => running.stop(true))
  return { url: `http://127.0.0.1:${running.port}/v1`, asked }
}
const signal = new AbortController().signal
const key = async () => "sk-secret"

describe("an OpenAI-compatible server", () => {
  test("takes speech down and speaks, with the key when there is one", async () => {
    const { url, asked } = server()
    const recognizer = openaiRecognizer("x", { url, model: "stt", key })
    await recognizer.check(signal)
    expect(await recognizer.recognize(wav(sound(100)), { language: "en", signal })).toBe("run the tests")
    const speaker = openaiSpeaker("x", { url, model: "tts", voice: "nova", key: async () => undefined })
    await speaker.prepare(signal)
    let bytes = 0
    for await (const piece of speaker.speak("Hello.", { signal })) bytes += piece.length
    expect(Math.abs(bytes - 4_800)).toBeLessThanOrEqual(8)
    expect(asked.map((each) => [each.path, each.key])).toEqual([
      ["/v1/models", "Bearer sk-secret"],
      ["/v1/audio/transcriptions", "Bearer sk-secret"],
      ["/v1/models", null],
      ["/v1/audio/speech", null],
    ])
    expect(asked[1]?.body).toEqual({ model: "stt", language: "en" })
    expect(asked[3]?.body).toMatchObject({ model: "tts", voice: "nova", input: "Hello.", response_format: "wav" })
  })

  test("says that it rejected the key without repeating what it wrote", async () => {
    const { url } = server(401)
    const recognizer = openaiRecognizer("x", { url, model: "stt", key })
    const failure = await recognizer.check(signal).catch((cause: Error) => cause.message)
    expect(failure).toBe("it rejected the key (401)")
  })
})

test("the time a voice has for its next sound does not run while the last is being taken", async () => {
  const { idle } = SPEAK
  SPEAK.idle = 20
  cleanups.push(() => void (SPEAK.idle = idle))
  const stop = new AbortController()
  const two: Speaker = {
    name: "a",
    prepare: async () => {},
    async *speak() {
      yield new Uint8Array([1, 2])
      yield new Uint8Array([3, 4])
    },
    close() {},
  }
  let pieces = 0
  for await (const _ of speakWith([two], "Hello.", { signal: stop.signal, call: stop.signal, took: () => {} })) {
    pieces++
    await Bun.sleep(60)
  }
  expect(pieces).toBe(2)
})

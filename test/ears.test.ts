import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import {
  Ears,
  EARS,
  callsIn,
  stopReadings,
  enrol,
  judge,
  judgement,
  SPEAKER_MODEL,
  speakerModel,
  voiceprint,
} from "../src/server/ears"
import { unit, type Embedder } from "../src/server/voice"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((clean) => clean()))
})

/** A speaker model that hears the voice given by the first byte, and a second of speech in each 48,000 bytes. */
const speaker: Embedder = {
  async embed(pcm) {
    const seconds = pcm.length / 48_000
    return { seconds, vector: unit(Float32Array.from(pcm[0] === 1 ? [1, 0] : [0, 1])) }
  },
  close() {},
}

const audio = (seconds: number, voice: number) => new Uint8Array(seconds * 48_000).fill(voice)

describe("only my voice", () => {
  test("holds back what is clearly someone else, by how much speech there is", () => {
    expect(judgement(0.05, 3).other).toBe(true)
    expect(judgement(0.29, 3).other).toBe(true)
    expect(judgement(0.3, 3).other).toBe(false)
    expect(judgement(0.29, 1.5).other).toBe(true)
    expect(judgement(0.29, 1.4).other).toBe(false)
    expect(judgement(0.24, 1.2).other).toBe(true)
    expect(judgement(0.25, 1.2).other).toBe(false)
    expect(judgement(-0.1, 0.8).other).toBe(false)
    expect(judgement(undefined, 0.2).other).toBe(false)
  })

  test("knows a voice from a reading and compares what is said with it", async () => {
    const print = await enrol(speaker, audio(15, 1))
    expect(print).toEqual({ model: SPEAKER_MODEL.sha256, vector: [1, 0] })
    expect((await judge(speaker, print, audio(3, 1))).other).toBe(false)
    expect((await judge(speaker, print, audio(3, 2))).other).toBe(true)
  })

  test("asks for more when too little was said", async () => {
    expect(enrol(speaker, audio(EARS.enrol - 1, 1))).rejects.toThrow("read on for longer")
  })

  test("takes only a stored voice of the model in use", () => {
    const print = { model: SPEAKER_MODEL.sha256, vector: [1, 0] }
    expect(voiceprint(print)).toEqual(print)
    expect(voiceprint({ ...print, model: "another" })).toBeUndefined()
    expect(voiceprint({ ...print, vector: [] })).toBeUndefined()
    expect(voiceprint(undefined)).toBeUndefined()
  })

  test("keeps no model that is not the expected one", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ears-"))
    const wrong = (async () => new Response("something else")) as unknown as typeof fetch
    await expect(speakerModel(directory, { fetcher: wrong })).rejects.toThrow("not the expected file")
    expect(await Bun.file(path.join(directory, SPEAKER_MODEL.file)).exists()).toBe(false)
    await rm(directory, { recursive: true })
  })
})

async function kept(load: () => Promise<Embedder> = async () => speaker) {
  const directory = await mkdtemp(path.join(tmpdir(), "ears-"))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return { directory, ears: new Ears({ directory, load }) }
}

/** Sends a reading as the audio helper does, a second to a frame. */
async function read(ears: Ears, seconds: number) {
  const link = await ears.start()
  const socket = new WebSocket(link.url!, { headers: { Authorization: `Bearer ${link.token}` } } as never)
  await new Promise((resolve) => socket.addEventListener("open", resolve))
  for (let second = 0; second < seconds; second++) socket.send(audio(1, 1))
  socket.send("sent")
  // The relay answers this in its turn: it has had them all then.
  const pong = new Promise((resolve) => socket.addEventListener("pong" as never, resolve))
  ;(socket as unknown as { ping(): void }).ping()
  await pong
  return socket
}

describe("the enrolled voice", () => {
  test("is off until a voice is read in, and off again once it is removed", async () => {
    const { ears, directory } = await kept()
    expect(await ears.judge(audio(3, 2))).toBeUndefined()
    const socket = await read(ears, 15)
    await ears.finish()
    socket.close()
    const file = path.join(directory, "voice.json")
    expect(await Bun.file(file).json()).toEqual({ model: SPEAKER_MODEL.sha256, vector: [1, 0] })
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await ears.judge(audio(3, 2)))?.other).toBe(true)
    await ears.remove()
    expect(await ears.enrolled()).toBe(false)
    ears.close()
  })

  test("is not kept from a reading that was too short", async () => {
    const { ears } = await kept()
    const socket = await read(ears, 3)
    await expect(ears.finish()).rejects.toThrow("read on for longer")
    socket.close()
    expect(await ears.enrolled()).toBe(false)
    ears.close()
  })

  test("lets through what it cannot judge", async () => {
    const { ears, directory } = await kept(() => Promise.reject(new Error("no model")))
    await Bun.write(path.join(directory, "voice.json"), JSON.stringify({ model: SPEAKER_MODEL.sha256, vector: [1, 0] }))
    const failures: string[] = []
    expect(await ears.judge(audio(3, 2), (reason) => failures.push(reason))).toMatchObject({ other: false })
    expect(failures).toEqual(["no model"])
    ears.close()
  })
})

describe("a reading that must not be kept", () => {
  test("is not begun while a call is on anywhere", async () => {
    const { ears } = await kept()
    let on = true
    const gone = callsIn(() => on)
    await expect(ears.start()).rejects.toThrow("A call is on")
    on = false
    const socket = await read(ears, 1)
    socket.close()
    gone()
    ears.close()
  })

  test("is held until a call takes it, which can be asked", async () => {
    const { ears } = await kept()
    expect(ears.holding()).toBe(false)
    const socket = await read(ears, 1)
    expect(ears.holding()).toBe(true)
    stopReadings()
    expect(ears.holding()).toBe(false)
    socket.close()
    ears.close()
  })

  test("is dropped when a call starts anywhere", async () => {
    const { ears } = await kept()
    const socket = await read(ears, 15)
    stopReadings()
    await expect(ears.finish()).rejects.toThrow("Nothing is being read in")
    socket.close()
    ears.close()
  })

  test("does not undo a Remove made in another window while it is being saved", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const { ears, directory } = await kept(async () => ({
      embed: async (pcm) => {
        await held
        return speaker.embed(pcm)
      },
      close() {},
    }))
    const other = new Ears({ directory, load: async () => speaker })
    const socket = await read(ears, 15)
    const saving = ears.finish()
    await other.remove()
    release()
    await expect(saving).rejects.toThrow("removed")
    expect(await other.enrolled()).toBe(false)
    socket.close()
    ears.close()
    other.close()
  })
})

describe("whether only the user's voice is taken, as asked at any moment", () => {
  test("is so from the moment the reading is being saved, and no longer once it is removed", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const { ears, directory } = await kept(async () => ({
      embed: async (pcm) => {
        await held
        return speaker.embed(pcm)
      },
      close() {},
    }))
    const other = new Ears({ directory, load: async () => speaker })
    expect(other.guarded()).toBe(false)
    const socket = await read(ears, 15)
    const saving = ears.finish()
    expect(other.guarded()).toBe(true)
    release()
    await saving
    expect(other.guarded()).toBe(true)
    await other.remove()
    expect(ears.guarded()).toBe(false)
    socket.close()
    ears.close()
    other.close()
  })
})

const BYTES = Uint8Array.from({ length: 1_000 }, (_, at) => at % 251)
const MODEL = { ...SPEAKER_MODEL, sha256: createHash("sha256").update(BYTES).digest("hex") }

/** A server of the model that sends what it is told to, when it is told to. */
function modelServer(options: { ranges?: boolean } = {}) {
  const asked: { range?: string; signal: AbortSignal }[] = []
  let out: ReadableStreamDefaultController<Uint8Array> | undefined
  let from = 0
  const fetcher = (async (_url: string, init: RequestInit) => {
    const range = (init.headers as Record<string, string> | undefined)?.Range
    asked.push({ range, signal: init.signal as AbortSignal })
    from = range && options.ranges !== false ? Number(/\d+/.exec(range)![0]) : 0
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (out = controller) })
    return new Response(body, {
      status: from ? 206 : 200,
      headers: {
        "content-length": String(BYTES.length - from),
        ...(from ? { "content-range": `bytes ${from}-${BYTES.length - 1}/${BYTES.length}` } : {}),
      },
    })
  }) as unknown as typeof fetch
  return {
    fetcher,
    asked,
    /** Sends the next `length` bytes of what was asked for. */
    send(length: number) {
      out!.enqueue(BYTES.slice(from, from + length))
      from += length
    },
    end: () => out!.close(),
  }
}

const soon = () => Bun.sleep(20)

/** Waits for what must come, however slow the computer is. */
async function until(met: () => boolean) {
  // oxlint-disable-next-line no-await-in-loop -- looks again until it is so
  for (let tries = 0; !met() && tries < 1_000; tries++) await Bun.sleep(5)
  expect(met()).toBe(true)
}

/** No proxy, without asking the system. */
const proxy = { env: {}, read: async () => "" }

async function empty() {
  const directory = await mkdtemp(path.join(tmpdir(), "ears-"))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return { directory, file: path.join(directory, SPEAKER_MODEL.file) }
}

/** Ears that have the model to fetch from `server` first. */
async function fetching(server: ReturnType<typeof modelServer>, stall = 5_000) {
  const { directory, file } = await empty()
  const ears = new Ears({
    directory,
    load: async () => speaker,
    fetch: { model: MODEL, fetcher: server.fetcher, stall, proxy },
  })
  cleanups.push(async () => ears.close())
  const enrolledBefore = () =>
    Bun.write(path.join(directory, "voice.json"), JSON.stringify({ model: SPEAKER_MODEL.sha256, vector: [1, 0] }))
  return { ears, file, enrolledBefore }
}

describe("the download of the speaker model", () => {
  for (const ranges of [true, false]) {
    test(`ends after silence, and goes on ${ranges ? "from where it was" : "from the start, without ranges"}`, async () => {
      const server = modelServer({ ranges })
      const { directory, file } = await empty()
      const options = { model: MODEL, fetcher: server.fetcher, stall: 500, proxy }
      const first = speakerModel(directory, options)
      first.catch(() => undefined)
      await until(() => server.asked.length === 1)
      await soon()
      server.send(400)
      await expect(first).rejects.toThrow("No data")
      expect(await Bun.file(file).exists()).toBe(false)
      const percent: number[] = []
      const second = speakerModel(directory, { ...options, progress: (value) => percent.push(value) })
      await until(() => server.asked.length === 2)
      expect(server.asked.at(-1)!.range).toBe("bytes=400-")
      await soon()
      server.send(ranges ? 300 : 500)
      await until(() => percent.includes(ranges ? 70 : 50))
      server.send(ranges ? 300 : 500)
      server.end()
      expect(await second).toBe(file)
      expect(await Bun.file(file).bytes()).toEqual(BYTES)
      expect(percent).toContain(ranges ? 70 : 50)
    })
  }

  test("is told of at once, with how far it is, and a reading is taken once it is there", async () => {
    const server = modelServer()
    const { ears } = await fetching(server)
    expect(await ears.start()).toEqual({ download: 0 })
    await until(() => server.asked.length === 1)
    await soon()
    server.send(420)
    await until(() => ears.downloading().download === 42)
    server.send(580)
    server.end()
    await until(() => ears.downloading().download === undefined)
    expect(ears.downloading()).toEqual({})
    expect(await ears.start()).toHaveProperty("url")
    expect(server.asked).toHaveLength(1)
  })

  test("is aborted by Cancel, and a new try begins a new one", async () => {
    const server = modelServer()
    const { ears } = await fetching(server)
    await ears.start()
    await until(() => server.asked.length === 1)
    ears.cancel()
    expect(server.asked[0].signal.aborted).toBe(true)
    expect(ears.downloading()).toEqual({})
    await ears.start()
    await until(() => server.asked.length === 2)
  })

  test("goes on through Cancel while a call needs it too", async () => {
    const server = modelServer()
    const { ears, enrolledBefore } = await fetching(server)
    await ears.start()
    await until(() => server.asked.length === 1)
    await enrolledBefore()
    void ears.ready().catch(() => undefined)
    ears.cancel()
    expect(server.asked[0].signal.aborted).toBe(false)
  })

  test("is not waited for by a call: what is said goes through unchecked", async () => {
    const server = modelServer()
    const { ears, enrolledBefore } = await fetching(server)
    await enrolledBefore()
    void ears.ready().catch(() => undefined)
    const failures: string[] = []
    expect(await ears.judge(audio(3, 2), (reason) => failures.push(reason))).toMatchObject({ other: false })
    expect(failures).toHaveLength(1)
    await until(() => server.asked.length === 1)
    await soon()
    server.send(1_000)
    server.end()
    await until(() => ears.downloading().download === undefined)
    await soon()
    expect((await ears.judge(audio(3, 2)))?.other).toBe(true)
  })

  test("says that it stalled", async () => {
    const server = modelServer()
    const { ears } = await fetching(server, 40)
    await ears.start()
    await until(() => ears.downloading().failure !== undefined)
    expect(ears.downloading()).toEqual({ failure: "stalled" })
  })
})

/** A voice read in, on a computer whose model counts how often it is loaded. */
async function enrolledVoice() {
  let loads = 0
  const { ears, directory } = await kept(async () => (loads++, speaker))
  await Bun.write(path.join(directory, "voice.json"), JSON.stringify({ model: SPEAKER_MODEL.sha256, vector: [1, 0] }))
  cleanups.push(async () => ears.close())
  return { ears, directory, loads: () => loads }
}

describe("the switch of only my voice", () => {
  test("off keeps the voice and judges nothing, with no model loaded", async () => {
    const { ears, loads } = await enrolledVoice()
    ears.setOn(false)
    await ears.ready()
    expect(await ears.judge(audio(3, 2))).toBeUndefined()
    expect(ears.guarded()).toBe(false)
    expect(await ears.enrolled()).toBe(true)
    expect(ears.on()).toBe(false)
    expect(loads()).toBe(0)
  })

  test("on again works at once, in a call that is running too", async () => {
    const { ears } = await enrolledVoice()
    expect((await ears.judge(audio(3, 2)))?.other).toBe(true)
    ears.setOn(false)
    expect(await ears.judge(audio(3, 2))).toBeUndefined()
    ears.setOn(true)
    expect((await ears.judge(audio(3, 2)))?.other).toBe(true)
    expect(ears.guarded()).toBe(true)
  })

  test("is on once a voice is read in again, and guards while that is saved", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const { ears, directory } = await kept(async () => ({
      embed: async (pcm) => {
        await held
        return speaker.embed(pcm)
      },
      close() {},
    }))
    await Bun.write(path.join(directory, "voice.json"), JSON.stringify({ model: SPEAKER_MODEL.sha256, vector: [1, 0] }))
    ears.setOn(false)
    const socket = await read(ears, 15)
    const saving = ears.finish()
    expect(ears.guarded()).toBe(true)
    release()
    await saving
    socket.close()
    expect(ears.on()).toBe(true)
    ears.close()
  })

  for (const [said, seconds, voice, match] of [
    ["his own sentence", 3, 1, "yes"],
    ["another voice", 3, 2, "no"],
    ["too little", 0.5, 1, "short"],
  ] as const) {
    test(`trying it says whether ${said} matches, and keeps nothing of it`, async () => {
      const { ears, directory } = await enrolledVoice()
      // Also with the switch off.
      ears.setOn(false)
      const before = await Bun.file(path.join(directory, "voice.json")).text()
      const link = await ears.start()
      const socket = new WebSocket(link.url!, { headers: { Authorization: `Bearer ${link.token}` } } as never)
      await new Promise((resolve) => socket.addEventListener("open", resolve))
      for (let sent = 0; sent < seconds; sent += 0.5) socket.send(new Uint8Array(24_000).fill(voice))
      socket.send("sent")
      await Bun.sleep(100)
      expect(await ears.check()).toBe(match)
      expect(ears.holding()).toBe(false)
      expect(await Bun.file(path.join(directory, "voice.json")).text()).toBe(before)
      socket.close()
    })
  }
})

test("a reading cancelled while the speaker model loads is not taken on afterwards", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ears-late-"))
  let loaded!: () => void
  const ears = new Ears({
    directory,
    load: () => new Promise((resolve) => (loaded = () => resolve({ embed: async () => ({ seconds: 0 }), close() {} }))),
  })
  const starting = ears.start().then(
    () => "taken on",
    () => "not taken on",
  )
  await Bun.sleep(5)
  ears.cancel()
  loaded()
  expect(await starting).toBe("not taken on")
  expect(ears.holding()).toBe(false)
  ears.close()
  await rm(directory, { recursive: true })
})

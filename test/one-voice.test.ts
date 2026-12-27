import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { voicesOf } from "../src/server/kinds"
import { kept } from "../src/server/preview"
import type { Speaker } from "../src/server/speak"
import { choose, chosen, filled, identified, type Speech } from "../src/shared/entries"
import { fakeLocal } from "./support/local"

const folders: string[] = []
afterEach(() => {
  for (const each of folders.splice(0)) rmSync(each, { recursive: true, force: true })
})

describe("one voice", () => {
  test("is the first that is switched on, and choosing keeps every entry in its place", () => {
    const list = [{ id: "a", enabled: false }, { id: "b" }, { id: "c", enabled: true }]
    expect(chosen(list)?.id).toBe("b")
    expect(choose(list, "c")).toEqual([
      { id: "a", enabled: false },
      { id: "b", enabled: false },
      { id: "c", enabled: true },
    ])
  })

  test("keeps a voice's character, and whether the system's voice stands in", () => {
    const lists = {
      engines: [],
      recognition: [],
      speech: [{ kind: "voice" as const, file: "Robin", about: "甜美、轻快" }],
      systemVoice: false,
    }
    expect(identified(lists).systemVoice).toBe(false)
    expect(filled(lists)).toMatchObject({ speech: [{ about: "甜美、轻快" }], systemVoice: false })
  })
})

const entry = (stamp: string) =>
  ({
    kind: "voice",
    file: "Robin",
    id: "voice:Robin",
    name: "Robin",
    enabled: false,
    found: { refAudio: "Robin.wav", refText: "Robin.txt", stamp },
  }) as Speech

function setup() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-previews-"))
  folders.push(directory)
  const state = { prepared: 0, said: 0 }
  const speaker: Speaker = {
    name: "Robin",
    prepare: async () => void state.prepared++,
    async *speak() {
      state.said++
      yield new Uint8Array([1, 2])
      yield new Uint8Array([3, 4])
    },
    close: () => {},
  }
  const voice = (stamp: string) => kept(speaker, entry(stamp), directory)
  const hear = async (stamp: string, text: string) => {
    const heard: number[] = []
    for await (const piece of voice(stamp).speak(text, { signal: new AbortController().signal })) heard.push(...piece)
    return heard
  }
  return { directory, state, hear, voice }
}

describe("a preview", () => {
  test("of a trained voice is kept too, and made again when its weights change", async () => {
    const { directory, state } = setup()
    const speaker: Speaker = {
      name: "Aria",
      prepare: async () => {},
      async *speak() {
        state.said++
        yield new Uint8Array([5, 6])
      },
      close: () => {},
    }
    const hear = async (stamp: string) => {
      const trained = {
        kind: "speaker",
        speaker: "aria",
        id: "speaker:aria",
        name: "Aria",
        found: { refAudio: "", refText: "", stamp, speaker: "aria", model: "/models/trained" },
      } as Speech
      const signal = new AbortController().signal
      for await (const piece of kept(speaker, trained, directory).speak("你好", { signal })) void piece
    }
    await hear("1")
    await hear("1")
    expect(state.said).toBe(1)
    await hear("2")
    expect(state.said).toBe(2)
    expect(readdirSync(directory)).toHaveLength(1)
  })

  test("is made once, and again when the recording or the text changes", async () => {
    const { directory, state, hear } = setup()
    expect(await hear("1", "你好")).toEqual([1, 2, 3, 4])
    expect(await hear("1", "你好")).toEqual([1, 2, 3, 4])
    expect(state.said).toBe(1)
    await hear("2", "你好")
    await hear("2", "hello")
    expect(state.said).toBe(3)
    // Only the last of a voice is kept.
    expect(readdirSync(directory)).toHaveLength(1)
  })

  test("that is kept needs nothing made ready", async () => {
    const { state, hear, voice } = setup()
    await hear("1", "你好")
    await voice("1").prepare(new AbortController().signal)
    expect(state.prepared).toBe(0)
    await voice("2").prepare(new AbortController().signal)
    expect(state.prepared).toBe(1)
  })
})

async function eventually(done: () => boolean, left = 100): Promise<void> {
  if (done() || !left) return
  await Bun.sleep(20)
  return eventually(done, left - 1)
}

describe("a voice that is changed while in use", () => {
  test("lets go of the service it had", async () => {
    const before = fakeLocal()
    const after = fakeLocal()
    const speech = (options: typeof before.options) =>
      filled({ engines: [], recognition: [], speech: identified({ ...none, speech: options.speech as never }).speech })
    const none = { engines: [], recognition: [], speech: [] }
    const voices = voicesOf({} as never, speech(before.options), () => undefined)
    try {
      await voices.speakers()[0].prepare(AbortSignal.timeout(5_000))
      expect(before.running()).toBe(true)
      const changed = speech(after.options)
      changed.speech[0].id = speech(before.options).speech[0].id
      voices.update(changed)
      voices.speakers()
      await eventually(() => !before.running())
      expect(before.running()).toBe(false)
    } finally {
      voices.close()
      before.stop()
      after.stop()
    }
  })
})

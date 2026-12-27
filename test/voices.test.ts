import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"

import { speakersOf } from "../src/server/kinds"
import { loadLists, saveLists } from "../src/server/lists"
import { readOptions } from "../src/server/options"
import { wav } from "../src/server/pcm"
import type { Speaker } from "../src/server/speak"
import { statesOf } from "../src/server/trial"
import { adoptVoices, saveModels, voicesDirectory, referenceOf, scanVoices } from "../src/server/voices"
import type { SpeechEntry } from "../src/shared/entries"
import { modelFolder } from "./support/model-folder"

let root: string
let folder: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-voices-"))
  folder = path.join(root, "voices")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** A recording of so many seconds: 48 000 bytes are one. */
const recording = (seconds: number) => wav(new Uint8Array(seconds * 48_000))

function voice(name: string, parts: { seconds?: number; text?: string } = {}, directory = folder) {
  mkdirSync(directory, { recursive: true })
  const { seconds = 5, text = "a reference" } = parts
  if (seconds) writeFileSync(path.join(directory, `${name}.wav`), recording(seconds))
  if (text) writeFileSync(path.join(directory, `${name}.txt`), text)
}

function host() {
  const storage = new Map<string, unknown>()
  return {
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => {
        // As the app's own does: its column takes no null.
        if (value === null || value === undefined) throw new Error("NOT NULL constraint failed: kv.value")
        storage.set(key, value)
      },
    },
  } as never
}

const optionsWith = (given: Record<string, unknown> = {}) =>
  readOptions({ voices: folder, voiceModel: "ok", ...given }).options

const listed = (speech: { name: string; enabled: boolean }[]) =>
  speech.map((entry) => `${entry.name}${entry.enabled ? "" : " (off)"}`)

/** What the stand-in wrote beside the text file of the first voice it was given. */
const lines = (suffix: string) =>
  readFileSync(path.join(folder, `a.txt${suffix}`), "utf8")
    .trim()
    .split("\n")

const qwen = (name: string, file: string, model = "m"): SpeechEntry => ({
  kind: "qwen",
  name,
  model,
  refAudio: path.join(root, "sources", `${file}.wav`),
  refText: path.join(root, "sources", `${file}.txt`),
})

async function say(speaker: Speaker) {
  const signal = new AbortController().signal
  await speaker.prepare(signal)
  for await (const piece of speaker.speak("Hello.", { signal })) void piece
}

describe("the folder of voices", () => {
  test("is in the config folder of the new name, unless another is named, with ~ for home", () => {
    expect(voicesDirectory({})).toBe(path.join(process.env.XDG_CONFIG_HOME!, "opencode-sayso", "voices"))
    expect(voicesDirectory({ voices: "~/my voices" })).toBe(path.join(os.homedir(), "my voices"))
  })

  test("is made when it is first looked at", async () => {
    await loadLists(host(), optionsWith())
    expect(existsSync(folder)).toBe(true)
  })

  test("lists what is found, switched off, and newly found ones after what was there", async () => {
    const ctx = host()
    voice("小雨")
    const first = await loadLists(ctx, optionsWith())
    expect(listed(first.lists.speech)).toEqual(["小雨 (off)"])
    await saveLists(ctx, {
      ...first.written,
      speech: [{ kind: "voice", file: "小雨", name: "小雨儿", enabled: true }],
    })
    voice("Aria")
    expect(listed((await loadLists(ctx, optionsWith())).lists.speech)).toEqual(["小雨儿", "Aria (off)"])
  })

  test("says why a voice cannot be spoken", async () => {
    voice("short", { seconds: 2 })
    voice("long", { seconds: 31 })
    voice("mute", { text: "" })
    voice("unsaid", { seconds: 0 })
    voice("fine")
    writeFileSync(path.join(folder, "other.wav"), "not a recording")
    writeFileSync(path.join(folder, "other.txt"), "text")
    const ctx = host()
    // Its Python is the one the voices are checked for: any program that is there.
    const speech = [{ kind: "qwen", model: "ok", python: process.execPath, refAudio: "a.wav", refText: "a.txt" }]
    const states = await statesOf(ctx, (await loadLists(ctx, optionsWith({ speech }))).lists)
    const why = (name: string) => states[`speech:voice:${name}`].reason
    expect(why("short")).toContain("2.0 s long")
    expect(why("long")).toContain("31.0 s long")
    expect(why("mute")).toBe("there is no text mute.txt")
    expect(why("unsaid")).toBe("there is no recording unsaid.wav")
    expect(why("other")).toBe("other.wav is not a WAV recording")
    expect(states["speech:voice:fine"]).toEqual({ ready: true })
  })

  test("keeps the entry of a voice that was removed, and says so", async () => {
    const ctx = host()
    voice("gone")
    const { written } = await loadLists(ctx, optionsWith())
    await saveLists(ctx, written)
    rmSync(path.join(folder, "gone.wav"))
    rmSync(path.join(folder, "gone.txt"))
    const { lists } = await loadLists(ctx, optionsWith())
    expect(lists.speech[0]).toMatchObject({ name: "gone", found: { problem: `its files are no longer in ${folder}` } })
  })

  test("speaks with the model of a qwen entry, also after the entry is gone", async () => {
    const ctx = host()
    voice("one")
    const speech = [{ kind: "qwen", model: "/models/qwen", refAudio: "a.wav", refText: "a.txt" }]
    await loadLists(ctx, readOptions({ voices: folder, speech }).options)
    const { lists } = await loadLists(ctx, readOptions({ voices: folder }).options)
    expect(lists.speech[0].found).toMatchObject({ model: "/models/qwen" })
    expect(lists.speech[0].found?.problem).toBeUndefined()
  })

  test("loads the model once for all the voices, and asks each by its own", async () => {
    voice("a")
    voice("b")
    const python = path.join(root, "python")
    const stand = path.join(import.meta.dir, "support", "fake-tts.ts")
    writeFileSync(python, `#!/bin/sh\nexec "${process.execPath}" "${stand}" "$@"\n`)
    chmodSync(python, 0o755)
    const ctx = host()
    const { written } = await loadLists(ctx, optionsWith())
    const full = (name: string) => ({
      kind: "qwen" as const,
      model: "ok",
      refAudio: path.join(folder, `${name}.wav`),
      refText: path.join(folder, `${name}.txt`),
      python,
    })
    await saveLists(ctx, {
      ...written,
      speech: [full("a"), { kind: "voice", file: "b", enabled: true }, { kind: "voice", file: "none" }],
    })
    const { lists } = await loadLists(ctx, optionsWith())
    const speakers = speakersOf(ctx, lists.speech.slice(0, 3))
    try {
      await say(speakers[0])
      await say(speakers[1])
      await expect(speakers[2].prepare(new AbortController().signal)).rejects.toThrow("no longer in")
    } finally {
      speakers.forEach((speaker) => speaker.close())
    }
    expect(lines(".loads")).toEqual(['["v1"]'])
    expect(lines(".log").map((line) => JSON.parse(line).voice)).toEqual([undefined, "v1"])
  })
})

const voiceEntry = (enabled: boolean): SpeechEntry => ({ kind: "voice", file: "a", id: "voice:a", enabled })

const movedInto = async (into: string, speech: SpeechEntry[]) =>
  (await adoptVoices(speech, into, { model: "m" })).speech.map((entry): unknown[] => [entry.kind, entry.enabled])

describe("moving the voices of qwen entries into the folder", () => {
  test("copies them under their names, in their places and order, and leaves the sources", async () => {
    voice("model-a", {}, path.join(root, "sources"))
    voice("model-b", { text: "another" }, path.join(root, "sources"))
    mkdirSync(folder, { recursive: true })
    const other: SpeechEntry = { kind: "remote", url: "http://127.0.0.1:1" }
    const moved = await adoptVoices(
      [qwen("Aria", "model-a"), other, qwen("阿哲 1", "model-b"), qwen("else", "model-a", "n")],
      folder,
      { model: "m" },
    )
    expect(moved.adopted).toEqual(["Aria", "阿哲 1", "else"])
    expect(moved.speech.map((entry) => (entry.kind === "voice" ? entry.file : entry.kind))).toEqual([
      "Aria",
      "remote",
      "阿哲 1",
      "else",
    ])
    expect(readFileSync(path.join(folder, "阿哲 1.txt"), "utf8")).toBe("another")
    expect(existsSync(path.join(root, "sources", "model-a.wav"))).toBe(true)
    expect(moved.skipped).toEqual([])
  })

  test("leaves every entry its slot, switch, shown name and own model, switched off ones too", async () => {
    voice("a", {}, path.join(root, "sources"))
    voice("b", { text: "another" }, path.join(root, "sources"))
    mkdirSync(folder, { recursive: true })
    const unnamed: SpeechEntry = { ...qwen("x", "b", "n"), name: undefined }
    const moved = await adoptVoices([{ ...qwen("小雨儿", "a"), enabled: false }, unnamed], folder, { model: "m" })
    expect(moved.speech).toEqual([
      { kind: "voice", file: "小雨儿", id: "voice:小雨儿", enabled: false },
      { kind: "voice", file: "b", name: "Qwen3-TTS", id: "voice:b", enabled: true, model: "n" },
    ])
  })

  test("takes the place of the same voice found in the folder before, and no other's", async () => {
    voice("a", {}, path.join(root, "sources"))
    voice("a")
    const found: SpeechEntry = { kind: "voice", file: "a", id: "voice:a", enabled: false }
    const moved = await adoptVoices([{ ...qwen("a", "a"), enabled: false }, found], folder, { model: "m" })
    expect(moved.speech).toEqual([{ kind: "voice", file: "a", id: "voice:a", enabled: false }])
  })

  test("makes one entry of two that is on if either was, at the earlier place", async () => {
    voice("a", {}, path.join(root, "sources"))
    voice("a")
    const other: SpeechEntry = { kind: "remote", url: "http://127.0.0.1:1" }
    const off: SpeechEntry = { ...qwen("a", "a"), enabled: false }
    const one = [
      ["voice", true],
      ["remote", undefined],
    ]
    expect(await movedInto(folder, [off, other, voiceEntry(true)])).toEqual(one)
    expect(await movedInto(folder, [voiceEntry(true), other, off])).toEqual(one)
    expect(await movedInto(folder, [voiceEntry(false), other, qwen("a", "a")])).toEqual(one)
  })

  test("keeps the bundled environment of an entry that has none of its own", async () => {
    voice("model-a", {}, path.join(root, "sources"))
    mkdirSync(folder, { recursive: true })
    const common = { model: "m", python: "/custom/python" }
    const moved = await adoptVoices([qwen("Aria", "model-a")], folder, common)
    const [entry] = moved.speech
    if (entry.kind !== "voice") throw new Error("not moved")
    const reference = referenceOf(entry, folder, await scanVoices(folder), common)
    expect(reference.model).toBe("m")
    expect(reference.python).toBeUndefined()
  })

  test("finishes a copy that was cut off before", async () => {
    voice("model-a", {}, path.join(root, "sources"))
    mkdirSync(folder, { recursive: true })
    const whole = readFileSync(path.join(root, "sources", "model-a.wav"))
    writeFileSync(path.join(folder, "Aria.wav"), whole.subarray(0, 1_000))
    const moved = await adoptVoices([qwen("Aria", "model-a")], folder, { model: "m" })
    expect(moved.adopted).toEqual(["Aria"])
    expect(readFileSync(path.join(folder, "Aria.wav")).equals(whole)).toBe(true)
    expect(readdirSync(folder).toSorted()).toEqual(["Aria.txt", "Aria.wav"])
  })

  test("copies nothing of a pair of which one file is another's", async () => {
    voice("model-a", {}, path.join(root, "sources"))
    voice("Aria", { seconds: 0, text: "someone else" })
    await adoptVoices([qwen("Aria", "model-a")], folder, { model: "m" })
    expect(readdirSync(folder)).toEqual(["Aria.txt"])
  })

  test("writes nothing on a dry run", async () => {
    voice("model-a", {}, path.join(root, "sources"))
    mkdirSync(folder, { recursive: true })
    const moved = await adoptVoices([qwen("Aria", "model-a")], folder, { model: "m" }, { dryRun: true })
    expect(moved.adopted).toEqual(["Aria"])
    expect(readdirSync(folder)).toEqual([])
  })

  test("writes over nothing that is there", async () => {
    voice("model-a", {}, path.join(root, "sources"))
    voice("Aria", { text: "someone else" })
    const moved = await adoptVoices([qwen("Aria", "model-a")], folder, { model: "m" })
    expect(moved.adopted).toEqual([])
    expect(moved.speech[0].kind).toBe("qwen")
    expect(readFileSync(path.join(folder, "Aria.txt"), "utf8")).toBe("someone else")
  })
})

function trained(speakers: Record<string, number>) {
  return modelFolder(path.join(root, "trained"), "custom_voice", speakers)
}

describe("a trained model and the voices that read by reference", () => {
  test("each speaker appears by itself, switched off, and the others keep their model", async () => {
    const ctx = host()
    voice("mine")
    const custom = trained({ aria: 3067 })
    await saveModels(ctx, { custom })
    const { lists } = await loadLists(ctx, optionsWith({ voiceModel: modelFolder(path.join(root, "base"), "base") }))
    expect(listed(lists.speech)).toEqual(["mine (off)", "Aria (off)"])
    expect(lists.speech[0].found).toMatchObject({ model: path.join(root, "base") })
    expect(lists.speech[1]).toMatchObject({ kind: "speaker", speaker: "aria" })
    expect(lists.speech[1].found).toMatchObject({ model: custom, speaker: "aria" })
  })

  test("an option that names no model is said, and another model is used", async () => {
    voice("mine")
    const missing = path.join(root, "moved")
    const { models } = await loadLists(host(), optionsWith({ voiceModel: missing }))
    expect(models.problem).toEqual({ code: "notFolder", path: missing })
    expect(models.base?.model).not.toBe(missing)
  })

  test("a chosen Base folder that now holds a trained model is said", async () => {
    const ctx = host()
    const chosen = modelFolder(path.join(root, "replaced"), "custom_voice", { aria: 1 })
    await saveModels(ctx, { base: chosen })
    const { models } = await loadLists(ctx, optionsWith())
    expect(models.problem).toEqual({ code: "notBase", path: chosen })
  })

  test("one named by the option adds its speakers and is not taken for the references", async () => {
    const ctx = host()
    voice("mine")
    const { lists, models } = await loadLists(ctx, optionsWith({ voiceModel: trained({ aria: 1 }) }))
    expect(listed(lists.speech)).toEqual(["mine (off)", "Aria (off)"])
    expect(lists.speech[0].found?.model).toBeUndefined()
    expect(models.custom?.speakers).toEqual(["aria"])
  })

  test("a speaker whose model is gone stays listed and says so", async () => {
    const ctx = host()
    await saveModels(ctx, { custom: trained({ aria: 1 }) })
    const { written } = await loadLists(ctx, optionsWith())
    await saveLists(ctx, written)
    await saveModels(ctx, {})
    const { lists } = await loadLists(ctx, optionsWith())
    expect(lists.speech[0].found).toMatchObject({ code: "noSpeaker" })
  })

  test("is spoken with no recording, on a process of its own that starts only when it is needed", async () => {
    voice("a")
    const python = path.join(root, "python")
    const stand = path.join(import.meta.dir, "support", "fake-tts.ts")
    writeFileSync(python, `#!/bin/sh\nexec "${process.execPath}" "${stand}" "$@"\n`)
    chmodSync(python, 0o755)
    const reference = {
      kind: "qwen" as const,
      id: "a",
      name: "a",
      enabled: true,
      model: "ok",
      refAudio: path.join(folder, "a.wav"),
      refText: path.join(folder, "a.txt"),
      python,
    }
    const speaker = {
      kind: "speaker" as const,
      id: "c",
      name: "Aria",
      enabled: true,
      speaker: "aria",
      found: { refAudio: "", refText: "", stamp: "", model: path.join(root, "trained"), speaker: "aria", python },
    }
    const speakers = speakersOf(host(), [reference, speaker])
    try {
      await say(speakers[0])
      // The second model is not loaded for being in the list.
      expect(lines(".loads")).toEqual(["[]"])
      await say(speakers[1])
    } finally {
      speakers.forEach((each) => each.close())
    }
    expect(readFileSync(path.join(root, "trained.args"), "utf8")).toContain('"--speaker","default","aria"')
  })
})

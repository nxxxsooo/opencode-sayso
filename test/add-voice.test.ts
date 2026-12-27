import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { factsOf } from "../src/server/model"
import { wav } from "../src/server/pcm"
import { addRecording, scanVoices } from "../src/server/voices"
import { modelFolder } from "./support/model-folder"

let home: string
let voices: string
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "sayso-add-"))
  voices = path.join(home, "voices")
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const recording = (name: string, seconds = 5) => {
  const file = path.join(home, name)
  writeFileSync(file, wav(new Uint8Array(seconds * 48_000)))
  return file
}

describe("a recording added on the settings page", () => {
  test("is copied with its words, and is a voice of the folder", async () => {
    const source = recording("Robin.wav")
    expect(await addRecording(voices, source, "  hello there \n")).toEqual({ added: "Robin" })
    expect(readdirSync(voices).toSorted()).toEqual(["Robin.txt", "Robin.wav"])
    expect(readFileSync(path.join(voices, "Robin.txt"), "utf8")).toBe("hello there\n")
    expect(readFileSync(path.join(voices, "Robin.wav"))).toEqual(readFileSync(source))
    expect((await scanVoices(voices)).voices.get("Robin")?.code).toBeUndefined()
  })

  test("is refused, with nothing written, when it cannot be one", async () => {
    const cases = [
      [recording("short.wav", 1), "hi", "length"],
      [recording("long.wav", 31), "hi", "length"],
      [recording("sound.mp3"), "hi", "notWav"],
      [recording(".hidden.wav"), "hi", "name"],
      [recording("a:b.wav"), "hi", "name"],
      [recording("Robin.wav"), "   ", "emptyText"],
      [path.join(home, "gone.wav"), "hi", "unreadable"],
    ] as const
    const answers = await Promise.all(cases.map(([file, words]) => addRecording(voices, file, words)))
    expect(answers).toMatchObject(cases.map(([, , refused]) => ({ refused })))
    expect((await scanVoices(voices)).voices.size).toBe(0)
  })

  test("never writes over a name that is there, in either of its files", async () => {
    await addRecording(voices, recording("Robin.wav"), "first")
    expect(await addRecording(voices, recording("robin.wav", 6), "second")).toMatchObject({ refused: "taken" })
    writeFileSync(path.join(voices, "Kim.txt"), "kept")
    expect(await addRecording(voices, recording("Kim.wav"), "new")).toMatchObject({ refused: "taken" })
    expect(readdirSync(voices).toSorted()).toEqual(["Kim.txt", "Robin.txt", "Robin.wav"])
    expect(readFileSync(path.join(voices, "Robin.txt"), "utf8")).toBe("first\n")
  })
})

test("a model's folder says how much its weights are, and how they are kept", () => {
  const folder = modelFolder(path.join(home, "model"), "base")
  const config = { model_type: "qwen3_tts", quantization: { bits: 8 } }
  writeFileSync(path.join(folder, "config.json"), JSON.stringify(config))
  expect(factsOf(folder)).toMatchObject({ precision: "8-bit" })
  expect(factsOf(folder).bytes).toBeGreaterThan(0)
  expect(factsOf(path.join(home, "none"))).toEqual({})
})

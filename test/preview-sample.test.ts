import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { sampleOf } from "../src/server/preview"
import type { Speech } from "../src/shared/entries"

const directory = await mkdtemp(path.join(tmpdir(), "sayso-sample-"))
afterAll(() => rm(directory, { recursive: true, force: true }))

async function voice(said: string) {
  const refText = path.join(directory, `${Bun.hash(said)}.txt`)
  await writeFile(refText, said)
  const found = { refAudio: path.join(directory, "a.wav"), refText, stamp: "" }
  return { kind: "voice", id: "voice:a", name: "a", file: "a", enabled: true, found } as Speech
}

describe("what a voice says when it is tried", () => {
  const english = "Hi, this is how I sound."

  test("one recorded in Chinese says it in Chinese", async () => {
    expect(await sampleOf(await voice("你好呀，今天过得怎么样？"), english)).toMatch(/^你好/)
  })

  test("one recorded in another language says what was asked", async () => {
    expect(await sampleOf(await voice("Good evening."), english)).toBe(english)
    expect(await sampleOf(await voice("今日はいい天気ですね。"), english)).toBe(english)
  })

  test("a text already in Chinese is left as it is", async () => {
    expect(await sampleOf(await voice("你好呀。"), "你好，这是我的声音。")).toBe("你好，这是我的声音。")
  })

  test("a voice without a recording that can be read says what was asked", async () => {
    const lost = await voice("没有了。")
    await rm(path.join(directory, `${Bun.hash("没有了。")}.txt`))
    expect(await sampleOf(lost, english)).toBe(english)
    expect(await sampleOf({ ...lost, kind: "speaker", speaker: "a" } as Speech, english)).toBe(english)
  })
})

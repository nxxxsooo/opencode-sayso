import { describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { localeOf, samplesOf, systemSpeaker, voiceFor } from "../src/server/system-voice"
import { fakeSay } from "./support/local"

const LISTING = `Albert              en_US    # Hello! My name is Albert.
Eddy (Chinese (China mainland)) zh_CN    # 你好！我叫Eddy。
Samantha            en_US    # Hello! My name is Samantha.
Tingting            zh_CN    # 你好！我叫婷婷。
Anna                de_DE    # Hallo! Ich heiße Anna.`

const folders = () => readdirSync(os.tmpdir()).filter((name) => /^opencode-sayso-say-(?!test-)/.test(name))

describe("the system's voice", () => {
  test("reads a text in the language it is written in", () => {
    expect(localeOf("测试通过了，commit 也做了。")).toBe("zh_CN")
    expect(localeOf("テストは通りました。")).toBe("ja_JP")
    expect(localeOf("The tests pass.")).toBe("en_US")
  })

  test("takes the ordinary voice of the language, or the first there is", () => {
    expect(voiceFor(LISTING, "zh_CN")).toBe("Tingting")
    expect(voiceFor(LISTING, "en_US")).toBe("Samantha")
    expect(voiceFor(LISTING, "de_DE")).toBe("Anna")
    expect(voiceFor(LISTING, "ko_KR")).toBeUndefined()
  })

  test("is not there on other systems, or without its program", () => {
    expect(systemSpeaker({ program: "say", platform: "linux" })).toBeUndefined()
    expect(systemSpeaker({ program: "no-such-program", platform: "darwin" })).toBeUndefined()
  })

  test.skipIf(process.platform !== "darwin")("gives the samples of what was written, in pieces", async () => {
    const restore = fakeSay(12_000)
    const pieces: number[] = []
    for await (const piece of systemSpeaker()!.speak("好了。", { signal: AbortSignal.timeout(5_000) }))
      pieces.push(piece.length)
    restore()
    expect(pieces).toEqual([4_800, 4_800, 2_400])
  })

  test.skipIf(process.platform !== "darwin")("leaves no file behind when what it says is cut off", async () => {
    const restore = fakeSay(12_000)
    const before = folders()
    const spoken = systemSpeaker()!.speak("好了。", { signal: AbortSignal.timeout(5_000) })
    const pieces = spoken[Symbol.asyncIterator]()
    // Whoever is cut off takes no more, and may not say so.
    await pieces.next()
    expect(folders()).toEqual(before)
    restore()
  })

  test.skipIf(process.platform !== "darwin")("asks for the voices again after it could not", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-say-test-"))
    const program = path.join(directory, "say")
    const asked = path.join(directory, "asked")
    // Fails to list the first time; says the voice it was given by writing it beside itself.
    writeFileSync(
      program,
      `#!/bin/sh
if [ "$2" = "?" ]; then
  [ -f "${asked}" ] || { touch "${asked}"; exit 1; }
  echo "Tingting            zh_CN    # 你好"
  exit 0
fi
echo "$@" >> "${directory}/said"
exit 1
`,
    )
    chmodSync(program, 0o755)
    const speaker = systemSpeaker({ program })!
    const say = async () => {
      for await (const _ of speaker.speak("好了。", { signal: AbortSignal.timeout(5_000) })) continue
    }
    await expect(say()).rejects.toThrow()
    await expect(say()).rejects.toThrow()
    const said = readFileSync(path.join(directory, "said"), "utf8").trim().split("\n")
    expect(said[0]).toStartWith("-o ")
    expect(said[1]).toStartWith("-v Tingting ")
    rmSync(directory, { recursive: true, force: true })
  })

  test("says so of a file without sound", () => {
    expect(() => samplesOf(new Uint8Array(44))).toThrow("no sound")
  })
})

import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { findHex, hex } from "../src/server/hex"
import { recognizerOf } from "../src/server/kinds"
import { recognize } from "../src/server/recognize"

const scratch = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-hex-test-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

let programs = 0
/** A stand-in for `hex`: a shell script that notes its arguments and keeps a copy of the file it was given. */
function stand(body: string) {
  const directory = path.join(scratch, String(++programs))
  const program = `${directory}.sh`
  writeFileSync(
    program,
    `#!/bin/sh
echo "$@" >> "${directory}.args"
if [ "$1" = transcribe ]; then for file; do :; done; cp "$file" "${directory}.wav"; fi
${body}
`,
  )
  chmodSync(program, 0o755)
  return {
    program,
    args: () => readFileSync(`${directory}.args`, "utf8").trim().split("\n"),
    given: () => readFileSync(`${directory}.wav`),
  }
}

const SOUND = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])
const heard = `echo '{"version":6,"status":"transcript","text":"帮我看一下 build。"}'`
const silent = `echo '{"version":6,"status":"error","code":"no-speech","message":"no speech"}'; exit 4`
const ask = (language = "auto", signal = new AbortController().signal) => ({ language, signal })
/** The file it was given is gone when the call is over. */
const gone = (args: string) => !existsSync(args.split(" ").at(-1)!)

describe.skipIf(process.platform === "win32")("hex", () => {
  test("gives Hex the sound in a file, returns its words and removes the file", async () => {
    const fake = stand(heard)
    expect(await hex({ program: fake.program }).recognize(SOUND, ask())).toBe("帮我看一下 build。")
    expect(fake.args()[0]).toStartWith("transcribe --json /")
    expect(new Uint8Array(fake.given())).toEqual(SOUND)
    expect(gone(fake.args()[0])).toBe(true)
  })

  test("takes exit code 4 for a sound with no speech in it", async () => {
    expect(await hex({ program: stand(silent).program }).recognize(SOUND, ask())).toBe("")
  })

  test("passes a language on, and leaves one the model does not know to Hex", async () => {
    const fake = stand(`case "$*" in *--language*)
  echo '{"status":"error","code":"invalid-value","message":"unsupported transcription language: bn"}'; exit 1;;
esac
${heard}`)
    expect(await hex({ program: fake.program }).recognize(SOUND, ask("bn"))).toBe("帮我看一下 build。")
    expect(fake.args()).toHaveLength(2)
    expect(fake.args()[0]).toContain("--language bn")
    expect(fake.args()[1]).not.toContain("--language")
  })

  test("says why Hex failed, and removes the file", async () => {
    const fake = stand(`echo '{"status":"error","code":"failed","message":"the model is not installed"}'; exit 1`)
    await expect(hex({ program: fake.program }).recognize(SOUND, ask())).rejects.toThrow("the model is not installed")
    expect(gone(fake.args()[0])).toBe(true)
    const broken = stand("echo 'panicked at main' >&2; exit 101")
    await expect(hex({ program: broken.program }).recognize(SOUND, ask())).rejects.toThrow("panicked at main")
  })

  test("kills a run that outlasts the limit", async () => {
    const fake = stand("exec sleep 30")
    await expect(hex({ program: fake.program, limit: 2_000 }).recognize(SOUND, ask())).rejects.toThrow("no words after")
    expect(gone(fake.args()[0])).toBe(true)
  })

  test("that hangs leaves the recognizer after it its time", async () => {
    const slow = hex({ program: stand("exec sleep 30").program })
    const next = { name: "next", check: async () => {}, recognize: async () => "heard" }
    const started = Date.now()
    const input = { language: "auto", signal: new AbortController().signal, budget: 2_000 }
    expect(await recognize([slow, next], new Uint8Array(44), input)).toBe("heard")
    expect(Date.now() - started).toBeLessThan(1_800)
  })

  test("stops when it is told to", async () => {
    const fake = stand("exec sleep 30")
    const cancel = new AbortController()
    const result = hex({ program: fake.program }).recognize(SOUND, ask("auto", cancel.signal))
    setTimeout(() => cancel.abort(new Error("hung up")), 100)
    await expect(result).rejects.toThrow("hung up")
  })

  test("is what a recognition entry of its kind makes, under the entry's name", () => {
    const entry = { id: "hex", name: "Dictation", enabled: true, kind: "hex" } as const
    expect(recognizerOf({} as never, entry).name).toBe("Dictation")
  })

  test("checks that Hex is there and that its model can take speech down, with a moment of silence", async () => {
    const signal = new AbortController().signal
    const fake = stand(silent)
    await hex({ program: fake.program }).check(signal)
    expect(fake.args()[0]).toStartWith("transcribe --json /")
    await hex({ program: stand(heard).program }).check(signal)
    const unready = `echo '{"version":6,"status":"error","code":"model-missing","message":"the model is not downloaded"}'; exit 1`
    await expect(hex({ program: stand(unready).program }).check(signal)).rejects.toThrow("the model is not downloaded")
    await expect(hex({ program: stand("exit 3").program }).check(signal)).rejects.toThrow("ended with code 3")
    await expect(hex({ program: path.join(scratch, "nowhere") }).check(signal)).rejects.toThrow("there is no hex")
    expect(findHex(path.join(scratch, "nowhere"))).toBeUndefined()
  })

  test("is the program the entry names", async () => {
    const fake = stand(heard)
    const entry = { id: "hex", name: "Hex", enabled: true, kind: "hex", program: fake.program } as const
    expect(await recognizerOf({} as never, entry).recognize(SOUND, ask())).toBe("帮我看一下 build。")
  })
})

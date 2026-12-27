/** Changing between voices of different models while a call is on: which speaks, and what is in memory. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { speakerAmong, voicesOf, type VoiceState } from "../src/server/kinds"
import type { Speaker } from "../src/server/speak"
import type { Speech } from "../src/shared/entries"

let root: string
let python: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-switching-"))
  python = path.join(root, "python")
  const stand = path.join(import.meta.dir, "support", "fake-tts.ts")
  writeFileSync(python, `#!/bin/sh\nexec "${process.execPath}" "${stand}" "$@"\n`)
  chmodSync(python, 0o755)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const model = (name: string) => path.join(root, name)

/** A voice on the model of this name; all are called Aria, so that only the id tells them apart. */
const voice = (id: string, name: string): Speech => ({
  kind: "speaker",
  speaker: "aria",
  id,
  name: "Aria",
  enabled: false,
  found: { refAudio: "", refText: "", stamp: "", model: model(name), speaker: "aria", python },
})

const lists = (chosen: string, ...speech: Speech[]) => ({
  engines: [],
  recognition: [],
  speech: speech.map((entry) => Object.assign({}, entry, { enabled: entry.id === chosen })),
  systemVoice: false,
})

const alive = (name: string) => {
  if (!existsSync(`${model(name)}.pid`)) return false
  try {
    process.kill(Number(readFileSync(`${model(name)}.pid`, "utf8")), 0)
    return true
  } catch {
    return false
  }
}
const loads = (name: string) =>
  readFileSync(`${model(name)}.loads`, "utf8")
    .trim()
    .split("\n").length

async function until(what: () => boolean) {
  for (let tries = 0; tries < 500; tries++) {
    if (what()) return
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(10)
  }
  throw new Error("it did not happen")
}

async function say(speaker: Speaker) {
  const signal = new AbortController().signal
  await speaker.prepare(signal)
  let bytes = 0
  for await (const piece of speaker.speak("Hello.", { signal })) bytes += piece.length
  return bytes
}

/** A call on voice "a", which has said something. */
async function call(...others: Speech[]) {
  const all = [voice("a", "ok"), ...others]
  const states: VoiceState[] = []
  const voices = voicesOf(
    {} as never,
    lists("a", ...all),
    () => undefined,
    (state) => states.push(state),
  )
  const now = () => voices.speakers()[0]
  await say(now())
  return { voices, states, now, choose: (id: string) => voices.update(lists(id, ...all)) }
}

describe("changing to a voice of another model during a call", () => {
  test("lets the old one speak until the new one is loaded, then closes the old at once", async () => {
    const { voices, states, now, choose } = await call(voice("b", "slow"))
    choose("b")
    expect(now().id).toBe("a")
    expect(states.at(-1)).toMatchObject({ id: "a", loading: { id: "b" } })
    expect(await say(now())).toBeGreaterThan(0)
    await until(() => now().id === "b")
    expect(states.at(-1)).toMatchObject({ id: "b" })
    expect(states.at(-1)!.loading).toBeUndefined()
    await until(() => !alive("ok"))
    expect(alive("slow")).toBe(true)
    voices.close()
    await until(() => !alive("slow"))
  })

  test("closes the old one only when the sentence it is saying is over", async () => {
    const { voices, now, choose } = await call(voice("b", "slow"))
    const over = voices.hold()
    const old = now()
    choose("b")
    await until(() => now().id === "b")
    expect(await say(old)).toBeGreaterThan(0)
    expect(alive("ok")).toBe(true)
    over()
    await until(() => !alive("ok"))
    voices.close()
  })

  test("keeps the old one when the new one does not load, and says so", async () => {
    const { voices, states, now, choose } = await call(voice("b", "slow-load-error"))
    choose("b")
    await until(() => !!states.at(-1)?.failed)
    expect(states.at(-1)).toMatchObject({ id: "a", failed: { id: "b" } })
    expect(now().id).toBe("a")
    expect(alive("ok")).toBe(true)
    await until(() => !alive("slow-load-error"))
    voices.close()
  })

  for (const [what, other] of [
    ["another model", "no-voice"],
    ["the same model", "one-bad"],
  ] as const) {
    test(`keeps the old one when the new one, of ${what}, is refused as it is made ready`, async () => {
      const first = what === "the same model" ? "one-bad" : "ok"
      const all = [voice("a", first), voice("b", other)]
      const states: VoiceState[] = []
      const voices = voicesOf(
        {} as never,
        lists("a", ...all),
        () => undefined,
        (state) => states.push(state),
      )
      await say(voices.speakers()[0])
      voices.update(lists("b", ...all))
      await until(() => !!states.at(-1)?.failed)
      expect(states.at(-1)).toMatchObject({ id: "a", failed: { id: "b", reason: "unknown voice" } })
      expect(voices.speakers()[0].id).toBe("a")
      expect(await say(voices.speakers()[0])).toBeGreaterThan(0)
      expect(alive(first)).toBe(true)
      voices.close()
    })
  }

  test("tries a voice of another model with the time its model takes to load", async () => {
    const { voices } = await call(voice("b", "slow"))
    const over = voices.hold("b")
    expect(voices.preview("b")!.service).toBe(voices.speaker("b")!.service!)
    over()
    voices.close()
  })

  test("drops a load that another choice has overtaken", async () => {
    const { voices, states, now, choose } = await call(voice("b", "slow"), voice("c", "slower"))
    choose("b")
    await until(() => existsSync(`${model("slow")}.pid`))
    choose("c")
    await until(() => !alive("slow"))
    await until(() => now().id === "c")
    await until(() => !alive("ok"))
    expect(states.some((each) => each.failed || each.id === "b")).toBe(false)
    voices.close()
    await until(() => !alive("slower"))
  })

  test("drops it too when the voice in use is chosen again", async () => {
    const { voices, states, now, choose } = await call(voice("b", "slow"))
    choose("b")
    await until(() => existsSync(`${model("slow")}.pid`))
    choose("a")
    expect(states.at(-1)!.loading).toBeUndefined()
    await until(() => !alive("slow"))
    expect(now().id).toBe("a")
    expect(alive("ok")).toBe(true)
    voices.close()
  })

  test("closes the model of a preview when the preview is over", async () => {
    const { voices } = await call(voice("b", "slow"))
    const over = voices.hold("b")
    await say(voices.speaker("b")!)
    expect(alive("slow")).toBe(true)
    over()
    await until(() => !alive("slow"))
    expect(alive("ok")).toBe(true)
    voices.close()
  })

  test("takes over what was loaded for a preview before the call, without loading it again", async () => {
    const all = lists("a", voice("a", "ok"))
    const preview = speakerAmong({} as never, all, "a")
    await say(preview)
    const voices = voicesOf({} as never, all, () => undefined)
    voices.claim()
    preview.close()
    await say(voices.speakers()[0])
    expect(loads("ok")).toBe(1)
    voices.close()
    await until(() => !alive("ok"))
  })
})

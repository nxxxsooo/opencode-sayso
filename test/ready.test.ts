import { describe, expect, test } from "bun:test"

import en from "../gui/locales/en.json"
import { entryState, type PageData } from "../gui/page"
import { hearingLack, listeners } from "../src/server/kinds"
import { statesOf } from "../src/server/trial"
import { filled } from "../src/shared/entries"

/** A program path at which there is no Hex, whatever this computer has. */
const NO_HEX = { kind: "hex", program: "/nowhere/hex" }
/** Only a try would tell of one, so it counts as able. */
const SERVER = { kind: "openai", baseURL: "http://127.0.0.1:1/v1", model: "whisper-1" }
const NO_FILES = {
  kind: "qwen",
  model: "m",
  python: process.execPath,
  refAudio: "/nowhere.wav",
  refText: "/nowhere.txt",
}

const lists = (parts: { recognition?: unknown[]; speech?: unknown[]; systemVoice?: boolean } = {}) =>
  filled({ engines: [{ kind: "local" }], recognition: [], speech: [], ...parts } as never)

async function local(parts: Parameters<typeof lists>[0], system: () => unknown = () => ({})) {
  const made = lists(parts)
  const states = await statesOf({} as never, made, system)
  return states[`engines:${made.engines[0].id}`]
}

describe("whether the local engine is ready", () => {
  test("is when something can listen and something can read", async () => {
    expect(await local({ recognition: [SERVER] })).toEqual({ ready: true })
  })

  test("is not without a recognizer that can run, and says which step is missing", async () => {
    expect(await local({})).toMatchObject({ ready: false, lack: "noRecognizer" })
    expect(await local({ recognition: [NO_HEX] })).toMatchObject({ ready: false, lack: "hexPath" })
    expect(await local({ recognition: [{ ...NO_HEX, program: process.execPath }] })).toMatchObject({
      ready: false,
      lack: "hexFailed",
    })
  })

  test("is not without a voice, where the system's may not stand in or there is none", async () => {
    const recognition = [SERVER]
    const noVoice = { ready: false, lack: "noVoice" as const }
    expect(await local({ recognition, systemVoice: false })).toEqual(noVoice)
    expect(await local({ recognition }, () => undefined)).toEqual(noVoice)
    expect(await local({ recognition, speech: [NO_FILES], systemVoice: false })).toEqual(noVoice)
    expect(await local({ recognition, speech: [NO_FILES] })).toEqual({ ready: true })
  })

  test("counts those that stand in for the Grok recognizer", () => {
    const made = lists({ recognition: [{ kind: "grok" }, NO_HEX] })
    expect(listeners(made.recognition).map((each) => each.kind)).toEqual(["grok", "hex"])
    expect(hearingLack(made)).toBe("grokHears")
  })

  test("is said on the row in the page's own words", () => {
    const made = lists()
    const data = { lists: made, names: {}, connections: {}, found: {} } as unknown as PageData
    const id = made.engines[0].id
    const state = entryState(
      {
        list: "engines",
        entry: made.engines[0],
        data,
        states: { [`engines:${id}`]: { ready: false, reason: "as the server has it", lack: "hexMissing" } },
      },
      (key) => (en as Record<string, string>)[key] ?? key,
    )
    expect(state).toEqual({ text: en["lack.hexMissing"], tone: "bad" })
  })
})

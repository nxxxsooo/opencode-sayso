import { afterEach, describe, expect, test } from "bun:test"

import { LIMITS } from "../src/server/limits"
import { Reader, type ReadingState } from "../src/server/reader"
import type { Speaker } from "../src/server/speak"
import { eventually } from "./support/grok"

const idle = LIMITS.readIdle
const readers: Reader[] = []
afterEach(() => {
  for (const reader of readers.splice(0)) reader.close()
  LIMITS.readIdle = idle
})

/** Takes the link as the helper would, and counts what arrives. */
async function listen(link: { url: string; token: string }) {
  const heard = { bytes: 0, clears: 0 }
  const socket = new WebSocket(link.url, { headers: { Authorization: `Bearer ${link.token}` } } as never)
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") heard.clears++
    else heard.bytes += (event.data as Blob).size ?? (event.data as ArrayBuffer).byteLength
  })
  return heard
}

function setup() {
  const state = { said: [] as string[], made: 0, closed: 0, endless: false }
  const speakers = (): Speaker[] => {
    state.made++
    return [
      {
        name: "Tone",
        prepare: async () => {},
        async *speak(text) {
          state.said.push(text)
          do {
            yield new Uint8Array(4_800)
            // oxlint-disable-next-line no-await-in-loop -- paced like a voice
            await Bun.sleep(5)
          } while (state.endless)
        },
        close: () => void state.closed++,
      },
    ]
  }
  const told: ReadingState[] = []
  const reader = new Reader((each) => each.state !== "playing" && told.push(each))
  readers.push(reader)
  return { reader, state, told, speakers }
}

describe("a reading with no call on", () => {
  test("is spoken to the helper piece by piece, and says when it has been heard", async () => {
    const { reader, state, told, speakers } = setup()
    const link = reader.start(["一。", "二。"], "a", speakers)
    expect(state.said).toEqual([])
    const heard = await listen(link)
    await eventually(() => told.length === 1, "the end of it")
    expect(told).toEqual([{ readID: link.readID, state: "done" }])
    expect(state.said).toEqual(["一。", "二。"])
    expect(heard.bytes).toBe(9_600)
  })

  test("is read at the speed asked for", async () => {
    const { reader, told, speakers } = setup()
    const heard = await listen(reader.start(["一。"], "a", speakers, 1.5))
    await eventually(() => told.length === 1, "the end of it")
    expect(heard.bytes).toBeLessThan(4_800)
  })

  test("keeps the speakers for the next, and lets them go after a while", async () => {
    LIMITS.readIdle = 30
    const { reader, state, told, speakers } = setup()
    for (const _ of [1, 2]) {
      // oxlint-disable-next-line no-await-in-loop -- one reading after the other
      await listen(reader.start(["一。"], "a", speakers))
      // oxlint-disable-next-line no-await-in-loop
      await eventually(() => told.length === state.said.length, "the end of it")
    }
    expect(state.made).toBe(1)
    await eventually(() => state.closed === 1, "the speakers to be let go")
  })

  test("is stopped at once, and by the start of another", async () => {
    const { reader, state, told, speakers } = setup()
    state.endless = true
    const first = reader.start(["一。"], "a", speakers)
    const heard = await listen(first)
    await eventually(() => heard.bytes > 0, "sound")
    const second = reader.start(["二。"], "a", speakers)
    expect(told).toEqual([{ readID: first.readID, state: "stopped" }])
    reader.stop()
    expect(told.at(-1)).toEqual({ readID: second.readID, state: "stopped" })
  })
})

test("a piece that broke off does not end a reading that has one voice", async () => {
  const said: string[] = []
  const only = (): Speaker[] => [
    {
      name: "Tone",
      prepare: async () => {},
      async *speak(text) {
        said.push(text)
        yield new Uint8Array(4_800)
        if (text === "二。") throw new Error("gave out")
      },
      close() {},
    },
  ]
  const told: ReadingState[] = []
  const reader = new Reader((each) => each.state !== "playing" && told.push(each))
  readers.push(reader)
  await listen(reader.start(["一。", "二。", "三。"], "a", only))
  await eventually(() => told.length === 1, "the end of it")
  expect([said, told[0].state]).toEqual([["一。", "二。", "三。"], "done"])
})

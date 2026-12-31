import { afterEach, describe, expect, test } from "bun:test"

import { LIMITS } from "../src/server/limits"
import type { CallLog } from "../src/server/log"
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

/** A voice that sends `sound` of a second in two halves, `slow` milliseconds apart. */
function paced(name: string, order: string[], slow: Record<string, number> = {}): Speaker {
  return {
    name,
    prepare: async () => {},
    async *speak(text) {
      order.push(`asked ${text}`)
      yield new Uint8Array(4_800)
      await Bun.sleep(slow[text] ?? 0)
      yield new Uint8Array(4_800)
      order.push(`arrived ${text}`)
    },
    close() {},
  }
}

async function read(pieces: string[], speakers: () => Speaker[], cloud?: Speaker) {
  const entries: Record<string, unknown>[] = []
  const told: ReadingState[] = []
  const log = { write: (entry: Record<string, unknown>) => void entries.push(entry) } as unknown as CallLog
  const reader = new Reader(
    (each) => each.state !== "playing" && told.push(each),
    () => log,
  )
  readers.push(reader)
  const heard = await listen(reader.start(pieces, "a", speakers, 1, undefined, cloud))
  await eventually(() => told.some((each) => each.state === "done" || each.state === "failed"), "the end of it")
  return { entries, told, heard }
}

test("with Grok's voice a slow second piece is asked for while the first is still arriving", async () => {
  const order: string[] = []
  const slow = { "一。": 100, "二。": 300 }
  const { heard } = await read(["一。", "二。"], () => [], paced("Grok", order, slow))
  expect(order).toEqual(["asked 一。", "asked 二。", "arrived 一。", "arrived 二。"])
  expect(heard.bytes).toBe(19_200)
})

test("after a short piece Grok's voice is asked for more than one ahead, and no more than cover its wait", async () => {
  const order: string[] = []
  const long = "这一段很长，念完它要花很久。".repeat(4)
  await read(["标题。", "短句。", long, long + "二", "尾声。"], () => [], paced("Grok", order, { "标题。": 100 }))
  const early = order.slice(0, order.indexOf("arrived 标题。"))
  expect(early.filter((each) => each.startsWith("asked"))).toEqual(["asked 标题。", "asked 短句。", `asked ${long}`])
  expect(order.filter((each) => each.startsWith("asked"))).toHaveLength(5)
})

/** What is asked for of a voice slow to answer, until this first piece sounds. */
async function askedBefore(first: string) {
  const order: string[] = []
  const late: Speaker = {
    name: "Grok",
    prepare: async () => {},
    async *speak(text) {
      order.push(`asked ${text}`)
      await Bun.sleep(50)
      order.push(`sounds ${text}`)
      yield new Uint8Array(4_800)
    },
    close() {},
  }
  await read([first, "后面。"], () => [], late)
  return order.slice(0, order.indexOf(`sounds ${first}`))
}

test("what follows a short piece is asked for with it, and what follows a long one at its first sound", async () => {
  const long = "这一段很长，念完它要花很久。".repeat(4)
  expect(await askedBefore("标题。")).toEqual(["asked 标题。", "asked 后面。"])
  expect(await askedBefore(long)).toEqual([`asked ${long}`])
})

test("a voice of this computer is given one text at a time", async () => {
  const order: string[] = []
  await read(["一。", "二。"], () => [paced("Local", order, { "一。": 50 })])
  expect(order).toEqual(["asked 一。", "arrived 一。", "asked 二。", "arrived 二。"])
})

test("a reading with no call on logs each piece and the silence before it", async () => {
  const late: Speaker = {
    name: "Local",
    prepare: async () => {},
    async *speak(text) {
      if (text === "二。") await Bun.sleep(400)
      yield new Uint8Array(4_800)
    },
    close() {},
  }
  const { entries } = await read(["一。", "二。"], () => [late])
  expect(entries.map((entry) => entry.type)).toEqual(["reading", "read", "read-end", "read", "read-end", "end"])
  expect(entries[3]).toMatchObject({ text: "二。" })
  // The first is a tenth of a second of sound.
  expect(entries[4].silence as number).toBeGreaterThan(200)
})

test("what Grok's voice was asked for ahead is read by this computer when it fails", async () => {
  const order: string[] = []
  const cloud: Speaker = {
    name: "Grok",
    prepare: async () => {},
    async *speak(text) {
      if (text === "二。") throw new Error("refused")
      yield new Uint8Array(4_800)
    },
    close() {},
  }
  const { told } = await read(["一。", "二。", "三。"], () => [paced("Local", order)], cloud)
  expect(order.filter((each) => each.startsWith("asked"))).toEqual(["asked 二。", "asked 三。"])
  expect(told.at(-1)?.state).toBe("done")
})

describe("a reading with no call on that is controlled", () => {
  const PIECES = ["第一节。", "第二节。", "第三节。"]
  const controlled = async () => {
    const at = setup()
    at.state.endless = true
    const link = at.reader.start(PIECES, "a", at.speakers, 1, "r", undefined, [0, 1, 2])
    const heard = await listen(link)
    await eventually(() => heard.bytes > 0, "sound")
    const how = { key: "a", speakers: at.speakers, speed: 1 }
    const move = (action: "toggle" | "previous" | "next", from = "r", to = "s") =>
      at.reader.control(from, action, to, how)
    return { ...at, heard, move }
  }

  test("stops when paused, and goes on from there as often as asked", async () => {
    const { state, move, told } = await controlled()
    expect(move("toggle")).toEqual({ ended: true })
    expect(told).toEqual([{ readID: "r", state: "stopped" }])
    state.endless = false
    const link = move("toggle")!
    expect(link).toMatchObject({ readID: "s" })
    await listen(link as { url: string; token: string })
    await eventually(() => told.length === 2, "the end of it")
    expect(state.said).toEqual([PIECES[0]!, ...PIECES])
  })

  test("is gone on with though another has been read since", async () => {
    const { reader, state, told, move, speakers } = await controlled()
    reader.stop()
    state.endless = false
    await listen(reader.start(["别的。"], "a", speakers))
    await eventually(() => told.length === 2, "the end of it")
    await listen(move("toggle") as { url: string; token: string })
    await eventually(() => told.length === 3, "the end of it")
    expect(state.said.slice(-3)).toEqual(PIECES)
  })

  test("moves to the next section, and back, and ends after the last", async () => {
    const { state, move } = await controlled()
    await listen(move("next", "r", "s") as { url: string; token: string })
    await eventually(() => state.said.at(-1) === PIECES[1], "the second")
    await listen(move("previous", "s", "t") as { url: string; token: string })
    await eventually(() => state.said.at(-1) === PIECES[0], "the first")
    await listen(move("next", "t", "u") as { url: string; token: string })
    await listen(move("next", "u", "v") as { url: string; token: string })
    expect(move("next", "v", "w")).toEqual({ ended: true })
    expect(move("toggle", "v")).toBeUndefined()
  })

  test("is not kept where it cannot be paused, as a voice being tried", async () => {
    const { reader, state, speakers, move } = await controlled()
    state.endless = false
    reader.start(["试听。"], "a", speakers, 1, "p")
    reader.stop()
    expect(move("toggle", "p")).toBeUndefined()
    expect(move("toggle", "r")).toBeDefined()
  })
})

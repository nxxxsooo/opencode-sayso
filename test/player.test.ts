import { describe, expect, test } from "bun:test"

import type { ReadAnswer, ReadingEvent } from "../gui/call/core"
import { MESSAGES } from "../gui/call/messages"
import { Player } from "../gui/call/player"
import { deferred, fakeCall, LOCATION, settle, STARTED } from "./support/call"

const started = (readID: string): ReadAnswer => ({ started: true, readID, url: "ws://127.0.0.1:2/", token: "t" })

function harness() {
  const f = fakeCall()
  const complaints: string[] = []
  let told: ((event: ReadingEvent) => void) | undefined
  let reads = 0
  const server = {
    read: async (): Promise<ReadAnswer> => ({
      started: true,
      readID: `read_${++reads}`,
      url: "ws://127.0.0.1:2/",
      token: "t",
    }),
  }
  f.host.rpc.read = async (input, location) => {
    f.calls.push(`rpc.read ${input.messageID}${input.callID ? " in the call" : ""} ${location?.directory}`)
    return server.read()
  }
  f.host.rpc.unread = async (callID, location) =>
    void f.calls.push(`rpc.unread ${callID ?? "-"} ${location?.directory}`)
  f.host.rpc.readings = (handler) => {
    told = handler
    return () => (told = undefined)
  }
  const player = new Player(
    f.host,
    f.core,
    async () => {},
    (message) => void complaints.push(message),
  )
  return {
    ...f,
    player,
    server,
    complaints,
    toggle: (messageID: string) => player.toggle("ses", messageID, LOCATION),
    ends: (readID: string, state: ReadingEvent["state"], message?: string, code?: ReadingEvent["code"]) =>
      told?.({ readID, state, message, code }),
  }
}

function trying() {
  const h = harness()
  h.host.rpc.preview = async (input) => {
    h.calls.push(`rpc.preview ${input.voice}${input.callID ? " in the call" : ""}`)
    return input.callID ? { started: false, code: "inCall" } : started(input.readID)
  }
  return { ...h, preview: (voice: string) => h.player.preview(voice, "你好。", LOCATION) }
}

describe("during a meeting", () => {
  test("nothing is read or tried, and the button says why", async () => {
    const h = trying()
    h.host.meeting = () => true
    await h.toggle("m1")
    await h.preview("mia")
    expect(h.complaints).toEqual([MESSAGES.inMeeting, MESSAGES.inMeeting])
    expect(h.calls.filter((call) => call.startsWith("rpc."))).toEqual([])
  })
})

describe("trying a voice", () => {
  test("loads until it is heard, and is over when the server says so", async () => {
    const h = trying()
    await h.preview("mia")
    expect(h.player.previewing).toEqual({ voice: "mia", state: "loading" })
    const readID = () => (h.player as unknown as { sample: { readID: string } }).sample.readID
    h.ends(readID(), "playing")
    expect(h.player.previewing).toEqual({ voice: "mia", state: "playing" })
    h.ends(readID(), "done")
    expect(h.player.previewing).toBeUndefined()
    expect(h.calls.at(-1)).toBe("helper.close")
  })

  test("is stopped by the same button, and by the next voice", async () => {
    const h = trying()
    await h.preview("mia")
    await h.preview("dora")
    expect(h.player.previewing?.voice).toBe("dora")
    await h.preview("dora")
    expect(h.player.previewing).toBeUndefined()
    expect(h.calls.filter((call) => call.startsWith("rpc.unread"))).toHaveLength(2)
  })

  test("is cleared when the call it is said in ends", async () => {
    const h = trying()
    h.host.rpc.preview = async () => ({ started: true })
    await h.live()
    await h.preview("mia")
    expect(h.player.previewing?.voice).toBe("mia")
    await h.core.stop()
    expect(h.player.previewing).toBeUndefined()
    expect(h.complaints).toEqual([])
  })

  test("in a call that cannot say it, says so", async () => {
    const h = trying()
    await h.live()
    await h.preview("mia")
    expect(h.player.previewing).toBeUndefined()
    expect(h.complaints).toEqual([MESSAGES.previewInCall])
  })
})

describe("playing an answer with no call on", () => {
  test("asks for no microphone", async () => {
    const h = harness()
    h.host.audio = { output: "none" }
    const given: unknown[] = []
    h.helper.start = async (options) => void given.push(options)
    await h.toggle("a")
    h.player.stop()
    await h.player.preview("mia", "你好。", LOCATION)
    expect(given).toMatchObject([{ input: "none" }, { input: "none" }])
  })

  test("takes a helper for the speakers alone, and lets it go when the reading is over", async () => {
    const h = harness()
    await h.toggle("a")
    expect(h.calls).toEqual(["helper.spawn", "helper.start", "rpc.read a /project", "helper.connect"])
    expect(h.player.playing).toBe("a")
    h.ends("read_1", "done")
    expect(h.calls.at(-1)).toBe("helper.close")
    expect(h.player.playing).toBeUndefined()
  })

  test("is stopped by the same button, and by another one for another answer", async () => {
    const h = harness()
    await h.toggle("a")
    await h.toggle("a")
    expect(h.calls.slice(-2)).toEqual(["helper.kill", "rpc.unread - /project"])
    expect(h.player.playing).toBeUndefined()
    await h.toggle("a")
    await h.toggle("b")
    expect(h.player.playing).toBe("b")
    expect(h.running()).toBe(true)
    // Late word of the reading that was stopped changes nothing.
    h.ends("read_2", "stopped")
    expect(h.player.playing).toBe("b")
  })

  test("stopped while the server is being asked, speaks to nobody", async () => {
    const h = harness()
    const answer = deferred<ReadAnswer>()
    h.server.read = () => answer.promise
    const asked = h.toggle("a")
    await settle()
    h.player.stop()
    answer.resolve({ started: true, readID: "read_1", url: "ws://127.0.0.1:2/", token: "t" })
    await asked
    expect(h.calls).toContain("helper.kill")
    expect(h.calls).not.toContain("helper.connect")
    expect(h.calls.at(-1)).toBe("rpc.unread - /project")
  })

  test("that cannot be is said, and leaves no helper behind", async () => {
    const h = harness()
    h.server.read = async () => ({ started: false, code: "readUnavailable" })
    await h.toggle("a")
    expect(h.complaints).toEqual([MESSAGES.readUnavailable])
    expect(h.running()).toBe(false)
  })

  test("that fails part of the way says why, as does a helper that goes", async () => {
    const h = harness()
    await h.toggle("a")
    h.ends("read_1", "failed", "whisper at 10.0.0.1: Unable to connect")
    await h.toggle("b")
    h.exit(1, "no output device")
    expect(h.complaints[0]).toBe(MESSAGES.readUnavailable)
    expect(h.complaints[1]).toContain("no output device")
    expect(h.player.playing).toBeUndefined()
  })
})

describe("two answers asked for one after the other", () => {
  for (const inCall of [false, true])
    test(`the later one wins, and the earlier is named as stopped ${inCall ? "in a call" : "with none on"}`, async () => {
      const h = harness()
      if (inCall) await h.core.start({ sessionID: "ses", location: LOCATION })
      const slow = deferred<ReadAnswer>()
      const asked: string[] = []
      h.server.read = () => (asked.length === 1 ? slow.promise : Promise.resolve(started("b")))
      h.host.rpc.unread = async (_callID, _location, readID) => void h.calls.push(`rpc.unread ${readID}`)
      const read = h.host.rpc.read!
      h.host.rpc.read = (input, location) => (asked.push(input.readID), read(input, location))
      const first = h.toggle("a")
      await settle()
      await h.toggle("b")
      slow.resolve({ started: false })
      await first
      expect(h.complaints).toEqual([])
      expect(new Set(asked).size).toBe(2)
      if (!inCall) {
        expect(h.calls).toContain(`rpc.unread ${asked[0]}`)
        expect(h.calls).not.toContain(`rpc.unread ${asked[1]}`)
        expect(h.player.playing).toBe("b")
      }
    })
})

describe("stopping a reading from the strip", () => {
  test("ends it with a call on and with none", async () => {
    const h = harness()
    await h.toggle("a")
    h.player.stopReading()
    expect(h.player.playing).toBeUndefined()
    expect(h.calls.at(-1)).toBe("rpc.unread - /project")
    await h.core.start({ sessionID: "ses", location: LOCATION })
    // Also what nobody asked to have read again, which has no message the button knows of.
    h.player.stopReading()
    expect(h.calls.at(-1)).toBe(`rpc.unread ${STARTED.callID} /project`)
  })
})

describe("playing an answer in a call", () => {
  test("is read by the call, and the same button stops it", async () => {
    const h = harness()
    await h.core.start({ sessionID: "ses", location: LOCATION })
    await h.toggle("a")
    expect(h.calls).toContain("rpc.read a in the call /project")
    expect(h.calls.filter((call) => call === "helper.spawn")).toHaveLength(1)
    h.emit({ name: "replaying", callID: STARTED.callID, messageID: "a" })
    expect(h.player.playing).toBe("a")
    await h.toggle("a")
    expect(h.calls.at(-1)).toBe(`rpc.unread ${STARTED.callID} /project`)
  })
})

describe("the engine an answer is played with", () => {
  test("is named to the server at each press", async () => {
    const h = harness()
    let engine = "grok-1"
    h.host.engine = () => engine
    const asked: unknown[] = []
    h.host.rpc.read = async (input) => (asked.push(input.engine), h.server.read())
    await h.toggle("a")
    await h.toggle("a")
    engine = "local-1"
    await h.toggle("a")
    expect(asked).toEqual(["grok-1", "local-1"])
  })

  test("says in a line that Grok could not be reached", async () => {
    const h = harness()
    await h.toggle("a")
    h.ends("read_1", "standIn", undefined, "grokDown")
    h.ends("read_1", "standIn", undefined, "grokDownSystem")
    expect(h.complaints).toEqual([MESSAGES.grokDown, MESSAGES.grokDownSystem])
  })
})

/** A direct call that was hung up and is reading its passage out. */
async function hungUp() {
  const h = trying()
  await h.live()
  h.host.rpc.stop = async () => ({ stopped: false, reading: true })
  await h.core.hangUp()
  expect(h.core.state.phase).toBe("reading")
  h.host.rpc.stop = async () => ({ stopped: true })
  h.calls.length = 0
  return h
}

describe("a part asked for while the answer is read", () => {
  test("is read in its place, where the button alone would stop", async () => {
    const h = harness()
    await h.toggle("a")
    await h.player.toggle("ses", "a", LOCATION, { from: { passage: 0, at: 2 }, revision: "r1" })
    expect(h.calls.filter((call) => call.startsWith("rpc.read"))).toHaveLength(2)
    expect(h.player.playing).toBe("a")
  })
})

describe("during a reading that outlasts a hang-up", () => {
  test("the play button ends it and reads outside the call", async () => {
    const h = await hungUp()
    await h.toggle("msg_2")
    expect(h.core.active).toBe(false)
    expect(h.calls).toContain("rpc.read msg_2 /project")
    expect(h.player.playing).toBe("msg_2")
  })

  test("trying a voice ends it and says the sentence outside the call", async () => {
    const h = await hungUp()
    await h.player.preview("mia", "你好。", LOCATION)
    expect(h.core.active).toBe(false)
    expect(h.calls).toContain("rpc.preview mia")
    expect(h.player.previewing?.voice).toBe("mia")
  })
})

describe("speakers that do not open", () => {
  test("the reading the server is still looking for is withdrawn by its name", async () => {
    const h = harness()
    const found = deferred<ReadAnswer>()
    h.server.read = () => found.promise
    h.helper.start = async () => {
      throw new Error("no speaker")
    }
    await h.toggle("a")
    expect(h.calls.filter((call) => call.startsWith("rpc."))).toEqual(["rpc.read a /project", "rpc.unread - /project"])
    found.resolve({ started: false })
    await settle()
    expect(h.complaints).toEqual(["no speaker"])
    expect(h.player.playing).toBeUndefined()
  })
})

function controlled() {
  const h = harness()
  const asked: string[] = []
  const server = { answer: (next: string): ReadAnswer => started(next) }
  h.host.rpc.control = async (input) => {
    asked.push(`${input.action} ${input.readID}`)
    return server.answer(input.next!)
  }
  return { ...h, asked, server: { ...h.server, ...server }, answers: server }
}

describe("a reading with no call on that is controlled", () => {
  test("is silent at once when paused, and asked for from that place to go on", async () => {
    const h = controlled()
    await h.toggle("m1")
    await h.player.control("toggle")
    expect(h.calls.slice(-2)).toEqual(["helper.kill", "rpc.unread - /project"])
    expect(h.player.reading).toEqual({ messageID: "m1", readID: "read_1", paused: true })
    expect(h.player.playing).toBe("m1")
    await h.player.control("toggle")
    expect(h.asked).toEqual(["toggle read_1"])
    expect(h.player.reading).toMatchObject({ messageID: "m1", paused: false })
  })

  test("is stopped by the play button while paused, and can still be gone on with", async () => {
    const h = controlled()
    await h.toggle("m1")
    await h.player.control("toggle")
    await h.toggle("m1")
    expect(h.player.playing).toBeUndefined()
    expect(h.player.reading).toMatchObject({ messageID: "m1", paused: true })
  })

  test("is over, and says nothing, where there is nothing further", async () => {
    const h = controlled()
    h.answers.answer = () => ({ started: false, ended: true })
    await h.toggle("m1")
    await h.player.control("next")
    expect(h.asked).toEqual(["next read_1"])
    expect(h.player.reading).toBeUndefined()
    expect(h.complaints).toEqual([])
  })
})

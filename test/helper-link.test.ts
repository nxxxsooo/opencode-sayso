import { describe, expect, test } from "bun:test"

import { HelperError, HelperLink, type HelperEvent } from "../gui/call/helper"
import { fakeTimers, settle } from "./support/call"

function fixture() {
  const clock = fakeTimers()
  const written: Record<string, unknown>[] = []
  const events: HelperEvent[] = []
  const exits: { code: number | null; why: string }[] = []
  let killed = 0
  const link = new HelperLink(
    { event: (event) => events.push(event), ended: (code, why) => exits.push({ code, why }) },
    clock.timers,
  )
  link.attach({
    write: (line) => {
      expect(line.endsWith("\n")).toBe(true)
      written.push(JSON.parse(line))
    },
    kill: () => {
      killed++
      link.exit(null)
    },
  })
  const say = (event: Record<string, unknown>) => link.output(`${JSON.stringify(event)}\n`)
  return { link, clock, written, events, exits, say, killed: () => killed }
}

describe("the helper's protocol", () => {
  test("lines arrive in any pieces, and what is not an event is skipped", async () => {
    const f = fixture()
    f.link.output('{"type":"rea')
    f.link.output('dy","protocol":3}\nnot json\n\n{"no":"type"}\n{"type":"levels","mic":0.5}\n{"type":"war')
    expect(f.events.map((event) => event.type)).toEqual(["ready", "levels"])
    f.link.output('ning","message":"x"}\n')
    expect(f.events.map((event) => event.type)).toEqual(["ready", "levels", "warning"])
    expect((await f.link.ready).protocol).toBe(3)
  })

  test("a call is the start, then the connection, with the token on stdin only", async () => {
    const f = fixture()
    f.say({ type: "ready", protocol: 3 })
    const started = f.link.start({ input: { file: "in.wav" }, output: "none", autoGain: true })
    await settle()
    expect(f.written).toEqual([{ type: "start", input: { file: "in.wav" }, output: "none", autoGain: true, id: 1 }])
    f.say({ type: "audio", id: 1, input: { name: "in" }, output: { name: "out" } })
    await started
    const connected = f.link.connect("ws://127.0.0.1:9/", "secret")
    f.say({ type: "connected", id: 2 })
    await connected
    expect(f.written[1]).toEqual({ type: "connect", url: "ws://127.0.0.1:9/", token: "secret", id: 2 })
    f.link.mute(true)
    expect(f.written[2]).toEqual({ type: "mute", muted: true, id: 3 })
  })

  test("a mute asked for before the process is up goes ahead of the start", async () => {
    const f = fixture()
    f.link.mute(true)
    expect(f.written).toEqual([])
    const started = f.link.start()
    f.say({ type: "ready", protocol: 3 })
    await settle()
    expect(f.written).toEqual([
      { type: "mute", muted: true, id: 1 },
      { type: "start", id: 2 },
    ])
    f.say({ type: "audio", id: 2, input: { name: "in" }, output: { name: "out" } })
    await started
  })

  test("a refused command fails with the helper's words and its code", async () => {
    const f = fixture()
    f.say({ type: "ready", protocol: 3 })
    const started = f.link.start()
    await settle()
    f.say({
      type: "error",
      id: 1,
      code: "microphone-denied",
      app: "OpenCode",
      message: "Microphone access is turned off",
      fatal: false,
    })
    const error = await started.catch((cause) => cause)
    expect(error).toBeInstanceOf(HelperError)
    expect(error).toMatchObject({
      message: "Microphone access is turned off",
      code: "microphone-denied",
      app: "OpenCode",
    })
  })

  test("the system asking for the microphone is news, not the answer to a question", async () => {
    const f = fixture()
    f.say({ type: "ready", protocol: 3 })
    const asked = f.link.access()
    await settle()
    expect(f.written).toEqual([{ type: "access", id: 1 }])
    f.say({ type: "access", id: 1, microphone: "undetermined", app: "OpenCode", responsible: { pid: 1, path: "/x" } })
    expect(await asked).toEqual({ microphone: "undetermined", app: "OpenCode" })

    const again = f.link.access()
    let answered = false
    void again.then(() => (answered = true))
    await settle()
    f.say({ type: "access", microphone: "asking", app: "OpenCode" })
    await settle()
    expect(answered).toBe(false)
    f.say({ type: "access", id: 2, microphone: "allowed" })
    expect(await again).toEqual({ microphone: "allowed", app: undefined })
  })

  test("each answer goes to the command that asked, whatever order they come in", async () => {
    const f = fixture()
    f.say({ type: "ready", protocol: 3 })
    const opened = f.link.start()
    await settle()
    const connected = f.link.connect("ws://127.0.0.1:9/", "t").catch((cause: Error) => cause.message)
    // An error that names no command is news, and fails nobody.
    f.say({ type: "error", message: "speaker device error", fatal: false })
    f.say({ type: "error", id: 2, message: "session not started", fatal: false })
    expect(await connected).toBe("session not started")
    f.say({ type: "audio", id: 1, input: { name: "in" }, output: { name: "out" } })
    await opened
  })

  test.each([2, undefined])(
    "a helper that speaks protocol %p is told to go and asked nothing else",
    async (protocol) => {
      const f = fixture()
      const started = f.link.start().catch((cause) => cause)
      const asked = f.link.access().catch((cause) => cause)
      f.say({ type: "ready", protocol })
      for (const error of await Promise.all([started, asked])) {
        expect(error).toBeInstanceOf(HelperError)
        expect(error.code).toBe("helper-mismatch")
      }
      f.link.mute(true)
      f.link.hold()
      f.link.deafen()
      expect(f.link.watching).toBe(false)
      expect(f.written).toEqual([])
      const closing = f.link.close()
      expect(f.written).toEqual([{ type: "close", id: 1 }])
      f.link.exit(0)
      await closing
    },
  )

  test("closing asks first and kills a helper that does not go", async () => {
    const f = fixture()
    f.say({ type: "ready", protocol: 3 })
    const closing = f.link.close()
    expect(f.written).toEqual([{ type: "close", id: 1 }])
    await f.clock.advance(2_999)
    expect(f.killed()).toBe(0)
    await f.clock.advance(1)
    expect(f.killed()).toBe(1)
    await closing
    expect(f.exits).toHaveLength(1)
  })

  test("a helper that goes when asked is not killed, and no timer is left", async () => {
    const f = fixture()
    f.say({ type: "ready", protocol: 3 })
    const closing = f.link.close()
    f.link.exit(0)
    await closing
    expect(f.killed()).toBe(0)
    expect(f.clock.pending()).toBe(0)
    // Nothing more is written to it.
    f.link.mute(true)
    await f.link.close()
    expect(f.written).toEqual([{ type: "close", id: 1 }])
  })

  test("an exit fails whatever was waiting, with the last thing it said", async () => {
    const f = fixture()
    const started = f.link.start().catch((cause: Error) => cause.message)
    f.link.errors("warming up\ndyld: Library not loaded\n")
    f.link.exit(6)
    expect(await started).toBe("dyld: Library not loaded")
    expect(f.exits).toEqual([{ code: 6, why: "dyld: Library not loaded" }])
    expect(await f.link.connect("ws://127.0.0.1:9/", "t").catch((cause: Error) => cause.message)).toBe(
      "audio helper is not running",
    )
  })

  test("an exit that left no word is told by its code", () => {
    const [crashed, ended] = [fixture(), fixture()]
    crashed.link.exit(6)
    ended.link.exit(null)
    expect([...crashed.exits, ...ended.exits].map((exit) => exit.why)).toEqual(["exit code 6", "it was ended"])
  })

  test("a program that could not be started says why", async () => {
    const f = fixture()
    const started = f.link.start().catch((cause: Error) => cause.message)
    f.link.exit(null, "No such file or directory")
    expect(await started).toBe("No such file or directory")
    expect(f.exits).toEqual([{ code: null, why: "No such file or directory" }])
  })
})

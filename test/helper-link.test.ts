import { describe, expect, test } from "bun:test"

import { HelperError, HelperLink, type HelperEvent } from "../gui/call/helper"
import { fakeTimers, settle } from "./support/call"

function fixture() {
  const clock = fakeTimers()
  const written: Record<string, unknown>[] = []
  const events: HelperEvent[] = []
  const exits: { code: number | null; stderr: string }[] = []
  let killed = 0
  const link = new HelperLink(
    { onEvent: (event) => events.push(event), onExit: (code, stderr) => exits.push({ code, stderr }) },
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
    f.link.output('dy","protocol":2}\nnot json\n\n{"no":"type"}\n{"type":"levels","mic":0.5}\n{"type":"war')
    expect(f.events.map((event) => event.type)).toEqual(["ready", "levels"])
    f.link.output('ning","message":"x"}\n')
    expect(f.events.map((event) => event.type)).toEqual(["ready", "levels", "warning"])
    expect((await f.link.ready).protocol).toBe(2)
  })

  test("a call is the start, then the connection, with the token on stdin only", async () => {
    const f = fixture()
    f.say({ type: "ready" })
    const started = f.link.start({ input: { file: "in.wav" }, output: "none", duck: true, autoGain: true })
    await settle()
    expect(f.written).toEqual([
      { type: "start", input: { file: "in.wav" }, output: "none", duckOthers: true, autoGain: true },
    ])
    f.say({ type: "audio", input: { name: "in" }, output: { name: "out" } })
    await started
    const connected = f.link.connect("ws://127.0.0.1:9/", "secret")
    f.say({ type: "connected" })
    await connected
    expect(f.written[1]).toEqual({ type: "connect", url: "ws://127.0.0.1:9/", token: "secret" })
    f.link.mute(true)
    expect(f.written[2]).toEqual({ type: "mute", muted: true })
  })

  test("a mute asked for before the process is up goes ahead of the start", async () => {
    const f = fixture()
    f.link.mute(true)
    expect(f.written).toEqual([])
    const started = f.link.start()
    f.say({ type: "ready" })
    await settle()
    expect(f.written).toEqual([{ type: "mute", muted: true }, { type: "start" }])
    f.say({ type: "audio", input: { name: "in" }, output: { name: "out" } })
    await started
  })

  test("a refused command fails with the helper's words and its code", async () => {
    const f = fixture()
    f.say({ type: "ready" })
    const started = f.link.start()
    await settle()
    f.say({
      type: "error",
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
    f.say({ type: "ready" })
    const asked = f.link.access()
    await settle()
    expect(f.written).toEqual([{ type: "access" }])
    f.say({ type: "access", microphone: "undetermined", app: "OpenCode", responsible: { pid: 1, path: "/x" } })
    expect(await asked).toEqual({ microphone: "undetermined", app: "OpenCode" })

    const again = f.link.access()
    let answered = false
    void again.then(() => (answered = true))
    await settle()
    f.say({ type: "access", microphone: "asking", app: "OpenCode" })
    await settle()
    expect(answered).toBe(false)
    f.say({ type: "access", microphone: "allowed" })
    expect(await again).toEqual({ microphone: "allowed", app: undefined })
  })

  test("closing asks first and kills a helper that does not go", async () => {
    const f = fixture()
    f.say({ type: "ready" })
    const closing = f.link.close(3000)
    expect(f.written).toEqual([{ type: "close" }])
    await f.clock.advance(2_999)
    expect(f.killed()).toBe(0)
    await f.clock.advance(1)
    expect(f.killed()).toBe(1)
    await closing
    expect(f.exits).toHaveLength(1)
  })

  test("a helper that goes when asked is not killed, and no timer is left", async () => {
    const f = fixture()
    f.say({ type: "ready" })
    const closing = f.link.close()
    f.link.exit(0)
    await closing
    expect(f.killed()).toBe(0)
    expect(f.clock.pending()).toBe(0)
    // Nothing more is written to it.
    f.link.mute(true)
    await f.link.close()
    expect(f.written).toEqual([{ type: "close" }])
  })

  test("an exit fails whatever was waiting, with the last thing it said", async () => {
    const f = fixture()
    const started = f.link.start().catch((cause: Error) => cause.message)
    f.link.errors("warming up\ndyld: Library not loaded\n")
    f.link.exit(6)
    expect(await started).toBe("dyld: Library not loaded")
    expect(f.exits).toEqual([{ code: 6, stderr: "warming up\ndyld: Library not loaded\n" }])
    expect(await f.link.connect("ws://127.0.0.1:9/", "t").catch((cause: Error) => cause.message)).toBe(
      "audio helper is not running",
    )
  })

  test("a program that could not be started says why", async () => {
    const f = fixture()
    const started = f.link.start().catch((cause: Error) => cause.message)
    f.link.exit(null, "No such file or directory")
    expect(await started).toBe("No such file or directory")
    expect(f.exits[0].stderr.trim().split("\n").pop()).toBe("No such file or directory")
  })
})

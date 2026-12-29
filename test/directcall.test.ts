import { describe, expect, test } from "bun:test"

import { openDirect, type DirectCall } from "../src/server/directcall"
import type { GrokEvent, Upstream } from "../src/server/realtime"

/** A connection to Grok that keeps what it is sent. `dead`: it closed right after its handshake. */
function upstream(dead = false) {
  const sent: string[] = []
  let drop: ((reason: string) => void) | undefined
  let receive: ((event: GrokEvent) => void) | undefined
  const up: Upstream = {
    voice: "claudia",
    send: (message) => void sent.push(JSON.stringify(message)),
    tune: () => {},
    audio: () => {},
    close: () => {},
    listen(handlers) {
      drop = handlers.closed
      receive = handlers.event
      if (dead) handlers.closed("gone at once")
    },
  }
  return { up, sent, drop: () => drop?.("gone"), event: (event: GrokEvent) => receive?.(event) }
}

async function eventually(check: () => boolean) {
  for (let turn = 0; turn < 200 && !check(); turn++)
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(5)
  expect(check()).toBe(true)
}

describe("a connection that is made again", () => {
  test("and closes right after its handshake is not given anything to say", async () => {
    const first = upstream()
    const dead = upstream(true)
    const live = upstream()
    const next = [dead.up, live.up]
    const links: string[] = []
    const notices: string[] = []
    let held: DirectCall | undefined
    const { call, relay } = openDirect({
      ctx: {
        session: { get: async () => ({ title: "修登录页", time: {} }) },
        event: {
          subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }),
        },
      } as never,
      callID: "call",
      sessionID: "ses_a",
      first: first.up,
      // The one after the dead one takes a moment to be made, as any does.
      redial: async () => {
        if (next.length === 1) await Bun.sleep(20)
        return next.shift()!
      },
      scrub: (message) => message,
      hold: 1_000,
      level: 0.01,
      polish: () => undefined,
      emit: (name, data) => {
        if (name === "link") links.push((data as { state: string }).state)
        if (name === "notice") notices.push((data as { message: string }).message)
      },
      holds: (each) => held === each,
      release: () => (held = undefined),
    })
    held = call
    const helper = new WebSocket(relay.url, { headers: { Authorization: `Bearer ${relay.token}` } } as never)
    await new Promise((resolve) => helper.addEventListener("open", resolve))
    await Bun.sleep(20)
    call.replay("ses_a", "msg_1", ["改好了。"])
    await eventually(() => first.sent.some((message) => message.includes("改好了")))
    first.drop()
    await eventually(() => live.sent.some((message) => message.includes("改好了")))
    expect(notices).toEqual([])
    expect(links).toEqual(["reconnecting", "reconnecting", "restored"])
    call.end()
    helper.close()
  })
})

async function running(redial: () => Promise<Upstream>) {
  const first = upstream()
  let held: DirectCall | undefined
  const { call, relay } = openDirect({
    ctx: {
      session: { get: async () => ({ title: "修登录页", time: {} }) },
      event: {
        subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }),
      },
    } as never,
    callID: "call",
    sessionID: "ses_a",
    first: first.up,
    redial,
    scrub: (message) => message,
    hold: 1_000,
    level: 0.01,
    polish: () => undefined,
    emit: () => {},
    holds: (each) => held === each,
    release: () => (held = undefined),
  })
  held = call
  return { call, first, end: () => (call.end(), void relay) }
}

/** A connection that says whether it was listened to and whether it was hung up. */
function watched() {
  const made = upstream()
  const seen = { listened: false, closed: false }
  const listen = made.up.listen.bind(made.up)
  made.up.listen = (handlers) => ((seen.listened = true), listen(handlers))
  made.up.close = () => void (seen.closed = true)
  return { ...made, seen }
}

describe("a move to another engine that is taken back", () => {
  test("as the call goes over to it, is never connected, and the one it was on is made again", async () => {
    const again = watched()
    const f = await running(async () => again.up)
    const wanted = watched()
    const superseded = new AbortController()
    // Taken back at the last moment: as the old connection is being closed.
    f.first.up.close = () => superseded.abort()
    expect(await f.call.move(wanted.up, superseded.signal, () => {})).toBe(false)
    expect(wanted.seen).toEqual({ listened: false, closed: true })
    f.call.restore()
    await eventually(() => again.seen.listened)
    f.end()
  })

  test("while it waits for a gap, is hung up at once", async () => {
    const f = await running(async () => upstream().up)
    f.call.replay("ses_a", "msg_1", ["改好了。"])
    const wanted = watched()
    const superseded = new AbortController()
    const moving = f.call.move(wanted.up, superseded.signal, () => {})
    superseded.abort()
    expect(wanted.seen.closed).toBe(true)
    expect(await moving).toBe(false)
    f.end()
  })

  test("leaves a connection that is there alone", async () => {
    let redials = 0
    const f = await running(async () => (redials++, upstream().up))
    f.call.restore()
    await Bun.sleep(5)
    expect(redials).toBe(0)
    f.end()
  })
})

async function speaking() {
  const first = upstream()
  const seen = { closed: false, microphone: 0, played: 0, states: [] as string[] }
  first.up.close = () => void (seen.closed = true)
  first.up.audio = () => void seen.microphone++
  let held: DirectCall | undefined
  const { call, relay } = openDirect({
    ctx: {
      session: { get: async () => ({ title: "修登录页", time: {} }) },
      event: {
        subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }),
      },
    } as never,
    callID: "call",
    sessionID: "ses_a",
    first: first.up,
    redial: async () => upstream().up,
    scrub: (message) => message,
    hold: 1_000,
    level: 0.01,
    polish: () => undefined,
    emit: (name, data) => void (name === "state" && seen.states.push((data as { state: string }).state)),
    holds: (each) => held === each,
    release: () => (held = undefined),
  })
  held = call
  const helper = new WebSocket(relay.url, { headers: { Authorization: `Bearer ${relay.token}` } } as never)
  helper.addEventListener("message", (message) => {
    if (typeof message.data !== "string") seen.played++
  })
  await new Promise((resolve) => helper.addEventListener("open", resolve))
  await Bun.sleep(20)
  call.replay("ses_a", "msg_1", ["改好了。"])
  await eventually(() => first.sent.some((message) => message.includes("改好了")))
  return { call, first, seen, helper, held: () => held }
}

describe("hanging up while something is being read", () => {
  test("closes the connection once the sound is all there, and the call once it has been heard", async () => {
    const f = await speaking()
    expect(f.call.hangUp()).toBe(true)
    expect(f.seen.states).toEqual(["reading"])
    const microphone = f.seen.microphone
    f.helper.send(new Uint8Array(960))
    f.first.event({ kind: "response-created", responseID: "r" })
    f.first.event({ kind: "assistant-delta", responseID: "r", itemID: "i", text: "改好了。" })
    // Half a second of sound.
    f.first.event({ kind: "audio", responseID: "r", itemID: "i", audio: Buffer.alloc(24_000).toString("base64") })
    expect(f.seen.closed).toBe(false)
    f.first.event({ kind: "response-done", responseID: "r", status: "completed" })
    expect(f.seen.closed).toBe(true)
    expect(f.held()).toBe(f.call)
    await eventually(() => f.seen.played > 0)
    expect(f.seen.microphone).toBe(microphone)
    await eventually(() => f.held() === undefined)
    expect(f.seen.states).toEqual(["reading", "closed"])
    f.helper.close()
  })

  test("leaves the helper time to play the end of it", async () => {
    const f = await speaking()
    f.call.hangUp()
    f.first.event({ kind: "response-created", responseID: "r" })
    f.first.event({ kind: "assistant-delta", responseID: "r", itemID: "i", text: "改好了。" })
    const sent = Date.now()
    f.first.event({ kind: "audio", responseID: "r", itemID: "i", audio: Buffer.alloc(24_000).toString("base64") })
    f.first.event({ kind: "response-done", responseID: "r", status: "completed" })
    await eventually(() => f.held() === undefined)
    // Half a second of sound, and what the helper and the speaker still hold of it.
    expect(Date.now() - sent).toBeGreaterThanOrEqual(700)
    f.helper.close()
  })

  test("ends at once when stopped", async () => {
    const f = await speaking()
    f.call.hangUp()
    f.call.end()
    expect(f.seen.closed).toBe(true)
    expect(f.held()).toBeUndefined()
    f.helper.close()
  })
})

test("a helper that has gone over to another microphone ends the stretch under way", async () => {
  const f = await speaking()
  let switched = 0
  f.first.up.switched = () => switched++
  f.helper.send('{"type":"microphone"}')
  await eventually(() => switched === 1)
  f.call.end()
  f.helper.close()
})

test("the call log says how long the helper took to link and then to send the microphone", async () => {
  const entries: Record<string, unknown>[] = []
  let held: DirectCall | undefined
  const { call, relay } = openDirect({
    ctx: {
      session: { get: async () => ({ title: "修登录页", time: {} }) },
      event: {
        subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }),
      },
    } as never,
    callID: "call",
    first: upstream().up,
    redial: async () => upstream().up,
    scrub: (message) => message,
    hold: 1_000,
    level: 0.01,
    polish: () => undefined,
    emit: () => {},
    log: { write: (entry: Record<string, unknown>) => void entries.push(entry) } as never,
    holds: (each) => held === each,
    release: () => (held = undefined),
  })
  held = call
  const helper = new WebSocket(relay.url, { headers: { Authorization: `Bearer ${relay.token}` } } as never)
  await new Promise((resolve) => helper.addEventListener("open", resolve))
  helper.send(new Uint8Array(960))
  helper.send(new Uint8Array(960))
  await eventually(() => entries.some((entry) => entry.type === "first-audio"))
  call.end()
  helper.close()
  const timed = entries.filter((entry) => entry.type === "linked" || entry.type === "first-audio")
  expect(timed.map((entry) => entry.type)).toEqual(["linked", "first-audio"])
  expect(timed.every((entry) => (entry.milliseconds as number) >= 0)).toBe(true)
})

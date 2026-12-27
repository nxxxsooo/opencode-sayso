import { afterEach, describe, expect, test } from "bun:test"

import { startRelay, type Relay } from "../src/server/relay"
import { eventually } from "./support/grok"

interface Client {
  socket: WebSocket
  /** Resolves true when the connection opens and false when it is refused. */
  opened: Promise<boolean>
  messages: (string | Buffer)[]
  closed: () => boolean
}

function connect(url: string, authorization?: string): Client {
  const socket = new WebSocket(url, { headers: authorization ? { Authorization: authorization } : {} } as never)
  socket.binaryType = "nodebuffer"
  const messages: (string | Buffer)[] = []
  let closed = false
  socket.addEventListener("message", (event) => messages.push(event.data as string | Buffer))
  const opened = new Promise<boolean>((resolve) => {
    socket.addEventListener("open", () => resolve(true))
    socket.addEventListener("close", () => {
      closed = true
      resolve(false)
    })
  })
  return { socket, opened, messages, closed: () => closed }
}

describe("audio relay", () => {
  let relay: Relay | undefined
  const heard: Uint8Array[] = []
  const closed: string[] = []
  const start = () => {
    heard.length = 0
    closed.length = 0
    relay = startRelay({
      audio: (pcm) => heard.push(Uint8Array.from(pcm)),
      closed: (reason) => closed.push(reason),
    })
    return relay
  }
  afterEach(() => {
    relay?.close()
    relay = undefined
  })

  test("it listens on loopback only, with a fresh token per call", () => {
    const first = start()
    expect(first.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/$/)
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const second = startRelay({ audio: () => {}, closed: () => {} })
    expect(second.token).not.toBe(first.token)
    expect(second.url).not.toBe(first.url)
    second.close()
  })

  test("a missing or wrong token is rejected and does not use up the one connection", async () => {
    const { url, token } = start()
    expect(await connect(url).opened).toBe(false)
    expect(await connect(url, "Bearer wrong").opened).toBe(false)
    expect(await connect(url, `Bearer ${token}x`).opened).toBe(false)
    expect(await connect(url, `Basic ${token}`).opened).toBe(false)
    expect((await fetch(url.replace("ws:", "http:"))).status).toBe(401)
    expect((await fetch(url.replace("ws:", "http:"), { headers: { Authorization: `Bearer ${token}` } })).status).toBe(
      400,
    )
    expect(heard).toEqual([])
    expect(closed).toEqual([])
    expect(await connect(url, `Bearer ${token}`).opened).toBe(true)
  })

  test("only one client is accepted, even with the right token", async () => {
    const { url, token } = start()
    const first = connect(url, `Bearer ${token}`)
    expect(await first.opened).toBe(true)
    expect(await connect(url, `Bearer ${token}`).opened).toBe(false)
    expect((await fetch(url.replace("ws:", "http:"), { headers: { Authorization: `Bearer ${token}` } })).status).toBe(
      409,
    )
    expect(first.closed()).toBe(false)
  })

  test("audio passes both ways and a clear keeps its place in the stream", async () => {
    const { url, token, send, clear } = start()
    const helper = connect(url, `Bearer ${token}`)
    await helper.opened
    helper.socket.send(new Uint8Array([1, 2, 3, 4]))
    await eventually(() => heard.length === 1)
    expect([...heard[0]]).toEqual([1, 2, 3, 4])
    send(new Uint8Array([9, 9]))
    clear()
    send(new Uint8Array([7, 7]))
    await eventually(() => helper.messages.length === 3)
    expect(helper.messages.map((message) => (typeof message === "string" ? message : Array.from(message)))).toEqual([
      [9, 9],
      '{"type":"clear"}',
      [7, 7],
    ])
  })

  test("it says whether it took the audio: not before the helper is connected, and it says when that is", async () => {
    let opened = 0
    relay = startRelay({ audio: () => {}, closed: () => {}, open: () => opened++ })
    expect(relay.send(new Uint8Array([9, 9]))).toBe(false)
    const helper = connect(relay.url, `Bearer ${relay.token}`)
    await helper.opened
    await eventually(() => opened === 1)
    expect(relay.send(new Uint8Array([7, 7]))).toBe(true)
    await eventually(() => helper.messages.length === 1)
    expect(Array.from(helper.messages[0] as Uint8Array)).toEqual([7, 7])
  })

  test("microphone frames that split a sample are put back together", async () => {
    const { url, token } = start()
    const helper = connect(url, `Bearer ${token}`)
    await helper.opened
    for (const frame of [[1, 2, 3], [4], [5], [6, 7, 8]]) helper.socket.send(new Uint8Array(frame))
    await eventually(() => heard.reduce((total, pcm) => total + pcm.length, 0) === 8)
    expect(heard.every((pcm) => pcm.length % 2 === 0)).toBe(true)
    expect(heard.flatMap((pcm) => [...pcm])).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  test("text from the helper is not treated as audio, and an oversized frame ends the link", async () => {
    const { url, token } = start()
    const helper = connect(url, `Bearer ${token}`)
    await helper.opened
    helper.socket.send("hello")
    helper.socket.send(new Uint8Array(1024 * 1024))
    await eventually(() => closed.length === 1)
    expect(heard).toEqual([])
    expect(closed).toEqual(["The audio helper disconnected"])
  })

  test("the helper going away is reported once; closing the relay is silent and frees the port", async () => {
    const first = start()
    const helper = connect(first.url, `Bearer ${first.token}`)
    await helper.opened
    helper.socket.close()
    await eventually(() => closed.length === 1)
    expect(closed).toEqual(["The audio helper disconnected"])
    // Sending to a helper that is gone is harmless.
    first.send(new Uint8Array(2))
    first.clear()

    const second = start()
    const other = connect(second.url, `Bearer ${second.token}`)
    await other.opened
    second.close()
    second.close()
    await eventually(() => other.closed())
    expect(closed).toEqual([])
    expect(await connect(second.url, `Bearer ${second.token}`).opened).toBe(false)
  })
})

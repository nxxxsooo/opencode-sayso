import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { connect, createServer, type Server, type Socket } from "node:net"

import { LIMITS } from "../src/server/limits"
import { connectGrok } from "../src/server/realtime"
import { startRelay } from "../src/server/relay"
import { eventually, mockGrok } from "./support/grok"

/** A WebSocket text frame as a server sends it. */
function frame(message: unknown) {
  const body = Buffer.from(JSON.stringify(message))
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, 0, 0])
  if (body.length >= 126) head.writeUInt16BE(body.length, 2)
  return Buffer.concat([head, body])
}

const accept = (key: string) => createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")

describe("a network that stops taking audio", () => {
  const limits = { ...LIMITS }
  const cleanup: (() => void)[] = []
  afterEach(() => {
    Object.assign(LIMITS, limits)
    for (const undo of cleanup.splice(0)) undo()
  })

  test("speech for a helper that stopped reading is dropped, said once, and flows again later", async () => {
    LIMITS.relayBacklog = 256 * 1024
    let dropped = 0
    const relay = startRelay({ audio: () => {}, closed: () => {}, dropped: () => dropped++ })
    cleanup.push(() => relay.close())

    // A helper that completes the handshake and then reads nothing.
    const helper = connect(Number(new URL(relay.url).port), "127.0.0.1")
    cleanup.push(() => helper.destroy())
    let received = 0
    let upgraded = false
    helper.on("data", (data) => {
      if (upgraded) received += data.length
      else if (data.includes("\r\n\r\n")) {
        upgraded = true
        helper.pause()
      }
    })
    helper.write(
      `GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
        `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nAuthorization: Bearer ${relay.token}\r\n\r\n`,
    )
    await eventually(() => upgraded)

    // Three minutes of speech at once: far more than the sockets hold.
    const second = new Uint8Array(48_000)
    for (let sent = 0; sent < 180; sent++) relay.send(second)
    expect(dropped).toBe(1)

    // Once the helper reads again, the backlog drains and new speech gets through.
    helper.resume()
    let drained = -1
    await eventually(() => {
      const settled = received > 0 && received === drained
      drained = received
      return settled
    })
    expect(drained).toBeLessThan(90 * second.length)
    relay.send(second)
    await eventually(() => received >= drained + second.length)
    expect(dropped).toBe(1)
  })

  describe("towards Grok", () => {
    let server: Server | undefined
    let peer: Socket | undefined
    afterEach(() => {
      peer?.destroy()
      server?.close()
    })

    /** A Grok that configures the session and then stops reading from the connection. */
    function stuckGrok() {
      return new Promise<string>((resolve) => {
        server = createServer((socket) => {
          peer = socket
          let request = ""
          let upgraded = false
          let configured = false
          socket.on("data", (data) => {
            if (configured) return
            if (upgraded) {
              // The session configuration arrived: confirm it and go quiet.
              configured = true
              socket.write(frame({ type: "session.updated", session: { voice: "claudia" } }))
              socket.pause()
              return
            }
            request += data.toString("latin1")
            const key = /sec-websocket-key: (.+)\r\n/i.exec(request)?.[1]
            if (!key || !request.includes("\r\n\r\n")) return
            upgraded = true
            socket.write(
              `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
                `Sec-WebSocket-Accept: ${accept(key)}\r\n\r\n`,
            )
            socket.write(frame({ type: "session.created", session: { voice: "eve" } }))
          })
        }).listen(0, "127.0.0.1", () => {
          const address = server!.address()
          resolve(`ws://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/realtime`)
        })
      })
    }

    test("a connection that has gone quiet ends the call, so microphone audio cannot pile up", async () => {
      LIMITS.pingEvery = 20
      LIMITS.silentAfter = 150
      const upstream = await connectGrok({
        url: await stuckGrok(),
        key: "sk-test",
        session: { voice: "claudia", instructions: "" },
        fallbackVoice: "eve",
      })
      const closed: string[] = []
      upstream.listen({ event: () => {}, closed: (reason) => closed.push(reason) })
      const connected = Date.now()

      // The microphone keeps sending 20 ms frames into a connection nobody reads.
      const mic = new Uint8Array(960)
      await eventually(() => {
        upstream.audio(mic)
        return closed.length > 0
      })
      expect(closed).toEqual(["it stopped responding"])
      expect(Date.now() - connected).toBeGreaterThanOrEqual(150)

      // Nothing more is sent or reported afterwards.
      upstream.audio(mic)
      await Bun.sleep(60)
      expect(closed).toHaveLength(1)
    })

    test("a quiet but living connection is kept: pings are answered", async () => {
      LIMITS.pingEvery = 20
      // Long enough for a busy computer, and passed well before the end of the test.
      LIMITS.silentAfter = 1_000
      const grok = mockGrok()
      cleanup.push(() => grok.stop())
      const upstream = await connectGrok({
        url: grok.url,
        key: "test-key",
        session: { voice: "claudia", instructions: "" },
        fallbackVoice: "eve",
      })
      const closed: string[] = []
      upstream.listen({ event: () => {}, closed: (reason) => closed.push(reason) })
      await Bun.sleep(1_500)
      expect(closed).toEqual([])
      upstream.close()
    })
  })
})

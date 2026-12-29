/**
 * The audio link to one window's helper: a loopback WebSocket that accepts a single client
 * holding the call's one-time token. Binary frames are PCM16 mono audio in both directions;
 * text frames are small JSON control messages.
 */
import { randomBytes, timingSafeEqual } from "node:crypto"

import { LIMITS } from "./limits"

export interface Relay {
  url: string
  token: string
  /** Speaker audio. Dropped while the helper is not taking it. */
  /** Passes audio to the helper. False when it was not taken: no helper is connected, or it has fallen too far behind. */
  send(pcm: Uint8Array): boolean
  /**
   * Drops speaker audio that has not been heard. Messages keep their order, so everything
   * sent before this is discarded by the helper when it arrives.
   */
  clear(): void
  close(): void
}

/** A helper that has not connected by now is not coming. */
const CONNECT_TIMEOUT = 20_000
/** Microphone frames are 20 ms; nothing legitimate is larger than this. */
const MAX_FRAME = 64 * 1024

function authorized(header: string | null, token: string) {
  const expected = Buffer.from(`Bearer ${token}`)
  const given = Buffer.from(header ?? "")
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export function startRelay(handlers: {
  /** Microphone audio, in whole samples. */
  audio(pcm: Uint8Array): void
  /** The audio from here on is from another microphone. */
  microphone?(): void
  closed(reason: string, code: "helper-lost" | "helper-missing"): void
  /** Speech had to be dropped because the helper fell too far behind. */
  dropped?(): void
  /** The helper is connected: from now on there is somebody to hear what is played. */
  open?(): void
}): Relay {
  const token = randomBytes(32).toString("base64url")
  let claimed = false
  let closed = false
  let dropping = false
  let half: number | undefined
  let client: Bun.ServerWebSocket<undefined> | undefined
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, listener) {
      if (!authorized(request.headers.get("authorization"), token)) return new Response("Unauthorized", { status: 401 })
      if (claimed) return new Response("Already connected", { status: 409 })
      if (!listener.upgrade(request, { data: undefined })) return new Response("Expected a WebSocket", { status: 400 })
      claimed = true
      return undefined
    },
    websocket: {
      maxPayloadLength: MAX_FRAME,
      open(socket) {
        client = socket
        clearTimeout(timeout)
        handlers.open?.()
      },
      message(_socket, data) {
        if (typeof data === "string") {
          if (data === '{"type":"microphone"}') {
            half = undefined
            handlers.microphone?.()
          }
          return
        }
        if (!data.length) return
        // A frame may end in the middle of a sample; Grok must get whole ones.
        let pcm: Uint8Array = data
        if (half !== undefined) {
          pcm = new Uint8Array(data.length + 1)
          pcm[0] = half
          pcm.set(data, 1)
          half = undefined
        }
        if (pcm.length % 2) {
          half = pcm[pcm.length - 1]
          pcm = pcm.subarray(0, pcm.length - 1)
        }
        if (pcm.length) handlers.audio(pcm)
      },
      close() {
        client = undefined
        if (!closed) handlers.closed("The audio helper disconnected", "helper-lost")
      },
    },
  })
  const timeout = setTimeout(() => {
    if (!closed) handlers.closed("The audio helper did not connect", "helper-missing")
  }, CONNECT_TIMEOUT)

  return {
    url: `ws://127.0.0.1:${server.port}/`,
    token,
    send(pcm) {
      if (!client) return false
      if (client.getBufferedAmount() > LIMITS.relayBacklog) {
        if (!dropping) handlers.dropped?.()
        dropping = true
        return false
      }
      dropping = false
      client.sendBinary(pcm)
      return true
    },
    clear() {
      client?.sendText('{"type":"clear"}')
    },
    close() {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      client?.close()
      void server.stop(true)
    },
  }
}

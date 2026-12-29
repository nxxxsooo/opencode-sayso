/**
 * One picture layer over herdr's socket. herdr does not show kitty images a program prints;
 * it takes raw RGBA on a Unix socket, one connection per layer, and drops the layer when
 * that connection closes.
 */
import { createConnection, type Socket } from "node:net"

/** How many pixels a cell of the picture has. herdr scales it to the cells of the terminal. */
export const HERDR_CELL = { width: 7, height: 14 }
const Z = 1

export interface HerdrPlace {
  col: number
  row: number
  cols: number
  rows: number
}

export type HerdrAnswer = "taken" | "waiting" | "failed"

export interface HerdrStream {
  readonly kind: "herdr"
  pixels(cols: number, rows: number): { width: number; height: number }
  place(rgba: Uint8Array, width: number, height: number, place: HerdrPlace): HerdrAnswer
  remove(): void
  failure(): string | undefined
}

type Env = Record<string, string | undefined>

/** `connect` is the socket opener, so a test can stand in for the path without changing the protocol. */
export function herdrStream(layer: string, env: Env = process.env, connect = createConnection): HerdrStream {
  let generation = 0
  let socket: Socket | undefined
  let phase: "idle" | "opening" | "open" = "idle"
  let pending = ""
  let draining = false
  let reason: string | undefined

  const fail = (message: string) => {
    reason = message.startsWith("herdr: ") ? message : `herdr: ${message}`
    const current = socket
    socket = undefined
    phase = "idle"
    draining = false
    current?.destroy()
  }

  const open = () => {
    const path = env.HERDR_SOCKET_PATH
    const pane = env.HERDR_PANE_ID
    if (!path || !pane) {
      fail("herdr is not there")
      return
    }
    const mine = ++generation
    const next = connect({ path })
    socket = next
    phase = "opening"
    pending = ""
    draining = false
    next.on("error", (error) => {
      if (mine !== generation || reason) return
      fail(error.message)
    })
    next.on("close", () => {
      // A close with no error is herdr dropping the layer, not a refusal: the next picture opens again.
      if (mine !== generation || reason) return
      if (socket === next) socket = undefined
      phase = "idle"
      draining = false
    })
    next.on("drain", () => {
      if (mine !== generation) return
      draining = false
    })
    next.on("data", (chunk) => {
      if (mine !== generation || phase !== "opening") return
      pending += chunk.toString("utf8")
      const end = pending.indexOf("\n")
      if (end < 0) return
      const line = pending.slice(0, end)
      pending = ""
      phase = "open"
      let parsed: { result?: { type?: string }; error?: { message?: string } } | undefined
      try {
        parsed = JSON.parse(line) as typeof parsed
      } catch {
        parsed = undefined
      }
      if (parsed?.result?.type === "ok") return
      const told = parsed?.error?.message
      fail(told || line || "refused")
    })
    next.write(
      `${JSON.stringify({
        id: layer,
        method: "pane.graphics.stream",
        params: { pane_id: pane, layer_id: layer, z_index: Z },
      })}\n`,
    )
  }

  return {
    kind: "herdr",
    pixels(cols, rows) {
      return { width: Math.max(1, cols) * HERDR_CELL.width, height: Math.max(1, rows) * HERDR_CELL.height }
    },
    place(rgba, width, height, place) {
      if (reason) return "failed"
      if (!socket || socket.destroyed) {
        open()
        return reason ? "failed" : "waiting"
      }
      // Until the handshake is accepted, and while the last picture has not left, nothing queues.
      if (phase !== "open" || draining) return "waiting"
      const header = Buffer.from(
        `${JSON.stringify({
          format: "rgba",
          image_width: width,
          image_height: height,
          data_length: rgba.byteLength,
          placement: {
            viewport_col: place.col,
            viewport_row: place.row,
            grid_cols: place.cols,
            grid_rows: place.rows,
          },
        })}\n`,
      )
      const body = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
      draining = !socket.write(Buffer.concat([header, body]))
      return "taken"
    },
    remove() {
      generation++
      const current = socket
      socket = undefined
      phase = "idle"
      draining = false
      pending = ""
      current?.end()
      current?.destroy()
    },
    failure: () => reason,
  }
}

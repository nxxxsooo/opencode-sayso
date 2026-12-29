import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Socket } from "node:net"
import os from "node:os"
import path from "node:path"

import { herdrStream } from "../src/tui/herdr-stream"

const root = os.tmpdir()

async function listen(on = (_socket: Socket) => {}) {
  const dir = await mkdtemp(path.join(root, "herdr-"))
  const sock = path.join(dir, "h.sock")
  const server = createServer(on)
  await new Promise<void>((resolve, reject) => {
    server.on("error", reject)
    server.listen(sock, () => resolve())
  })
  return { server, sock, dir }
}

function intake(socket: Socket) {
  let buf = Buffer.alloc(0)
  const waiting: Array<() => void> = []
  socket.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk])
    for (const wake of waiting.splice(0)) wake()
  })
  const bytes = (count: number) =>
    new Promise<Buffer>((resolve, reject) => {
      const take = () => {
        if (buf.length < count) {
          waiting.push(take)
          return
        }
        const out = buf.subarray(0, count)
        buf = buf.subarray(count)
        resolve(out)
      }
      socket.once("error", reject)
      take()
    })
  const text = () =>
    new Promise<string>((resolve, reject) => {
      const take = () => {
        const end = buf.indexOf(10)
        if (end < 0) {
          waiting.push(take)
          return
        }
        const line = buf.subarray(0, end).toString("utf8")
        buf = buf.subarray(end + 1)
        resolve(line)
      }
      socket.once("error", reject)
      take()
    })
  return { bytes, text }
}

async function until(check: () => boolean, label: string) {
  const began = Date.now()
  while (!check()) {
    if (Date.now() - began > 1_000) throw new Error(label)
    // oxlint-disable-next-line no-await-in-loop -- the next look has to follow this wait
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test("the opening line names the layer, then a picture is its header and exact bytes", async () => {
  let opened: Record<string, unknown> | undefined
  let header: Record<string, unknown> | undefined
  let body = new Uint8Array()
  const { server, sock, dir } = await listen((socket) => {
    const incoming = intake(socket)
    void (async () => {
      opened = JSON.parse(await incoming.text()) as Record<string, unknown>
      socket.write(`${JSON.stringify({ result: { type: "ok" } })}\n`)
      header = JSON.parse(await incoming.text()) as Record<string, unknown>
      const length = Number((header as { data_length?: number }).data_length)
      body = new Uint8Array(await incoming.bytes(length))
    })()
  })
  const stream = herdrStream("sayso-character-panel", { HERDR_SOCKET_PATH: sock, HERDR_PANE_ID: "pane-9" })
  const rgba = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])
  try {
    expect(stream.place(rgba, 2, 1, { col: 3, row: 4, cols: 2, rows: 1 })).toBe("waiting")
    let answer = "waiting"
    await until(() => {
      answer = stream.place(rgba, 2, 1, { col: 3, row: 4, cols: 2, rows: 1 })
      return answer === "taken"
    }, "herdr did not accept")
    await until(() => body.length === 8, "the picture bytes did not arrive")
    expect(opened).toEqual({
      id: "sayso-character-panel",
      method: "pane.graphics.stream",
      params: { pane_id: "pane-9", layer_id: "sayso-character-panel", z_index: 1 },
    })
    expect(header).toMatchObject({
      format: "rgba",
      image_width: 2,
      image_height: 1,
      data_length: 8,
      placement: { viewport_col: 3, viewport_row: 4, grid_cols: 2, grid_rows: 1 },
    })
    expect([...body]).toEqual([...rgba])
    expect(stream.pixels(4, 2)).toEqual({ width: 28, height: 28 })
  } finally {
    stream.remove()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("removing the picture closes the connection", async () => {
  let closed = false
  const { server, sock, dir } = await listen((socket) => {
    // Only the opening line is answered: by the picture the other side may have gone.
    socket.once("data", () => socket.write(`${JSON.stringify({ result: { type: "ok" } })}\n`))
    socket.on("end", () => (closed = true))
    socket.on("close", () => (closed = true))
  })
  const stream = herdrStream("layer", { HERDR_SOCKET_PATH: sock, HERDR_PANE_ID: "p" })
  const rgba = Uint8Array.from([9, 9, 9, 255])
  try {
    stream.place(rgba, 1, 1, { col: 0, row: 0, cols: 1, rows: 1 })
    await until(
      () => stream.place(rgba, 1, 1, { col: 0, row: 0, cols: 1, rows: 1 }) === "taken",
      "herdr did not accept",
    )
    stream.remove()
    await until(() => closed, "the connection stayed open")
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a refusal carries herdr's message, and an unreachable socket fails", async () => {
  const { server, sock, dir } = await listen((socket) => {
    socket.once("data", () => socket.write(`${JSON.stringify({ error: { message: "no such pane" } })}\n`))
  })
  const refused = herdrStream("layer", { HERDR_SOCKET_PATH: sock, HERDR_PANE_ID: "p" })
  const rgba = Uint8Array.of(1, 2, 3, 4)
  const place = { col: 0, row: 0, cols: 1, rows: 1 }
  try {
    expect(refused.place(rgba, 1, 1, place)).toBe("waiting")
    await until(() => refused.failure() !== undefined, "herdr did not refuse")
    expect(refused.place(rgba, 1, 1, place)).toBe("failed")
    expect(refused.failure()).toBe("herdr: no such pane")
  } finally {
    refused.remove()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }

  const missing = herdrStream("layer", {
    HERDR_SOCKET_PATH: path.join(root, "missing-herdr.sock"),
    HERDR_PANE_ID: "p",
  })
  expect(missing.place(rgba, 1, 1, place)).toBe("waiting")
  await until(() => missing.failure() !== undefined, "the missing socket did not fail")
  expect(missing.place(rgba, 1, 1, place)).toBe("failed")
  expect(missing.failure()?.startsWith("herdr: ")).toBe(true)
})

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { embedder } from "../src/server/voice"

/** A number as protobuf writes it. */
function varint(of: number) {
  const bytes = []
  for (; of > 127; of >>>= 7) bytes.push((of & 127) | 128)
  return Buffer.from([...bytes, of])
}

/** A field of a protobuf message: a number, or bytes with their length before them. */
function field(number: number, value: number | string | Buffer): Buffer {
  if (typeof value === "number") return Buffer.concat([varint(number << 3), varint(value)])
  const bytes = Buffer.from(value)
  return Buffer.concat([varint((number << 3) | 2), varint(bytes.length), bytes])
}

/** A network in place of the speaker model: the mean of the frames, 80 numbers. */
function network() {
  // Of floats, of 1 by any by 80.
  const shape = (...sizes: number[]) =>
    field(
      2,
      field(
        1,
        Buffer.concat([
          field(1, 1),
          field(2, Buffer.concat(sizes.map((size) => field(1, size ? field(1, size) : field(2, "n"))))),
        ]),
      ),
    )
  const value = (name: string, ...sizes: number[]) => Buffer.concat([field(1, name), shape(...sizes)])
  const attribute = (name: string, of: Buffer) => field(5, Buffer.concat([field(1, name), of]))
  const node = Buffer.concat([
    field(1, "feats"),
    field(2, "mean"),
    field(4, "ReduceMean"),
    attribute("axes", Buffer.concat([field(8, 1), field(20, 7)])),
    attribute("keepdims", Buffer.concat([field(3, 0), field(20, 2)])),
  ])
  const graph = Buffer.concat([
    field(1, node),
    field(2, "mean"),
    field(11, value("feats", 1, 0, 80)),
    field(12, value("mean", 1, 80)),
  ])
  return Buffer.concat([field(1, 8), field(7, graph), field(8, field(2, 13))])
}

let directory: string
let model: string
beforeAll(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-voice-thread-"))
  model = path.join(directory, "mean.onnx")
  writeFileSync(model, network())
})
afterAll(() => rmSync(directory, { recursive: true, force: true }))

/** PCM16 mono at 24 kHz of a buzz. */
const buzz = (seconds: number) =>
  new Uint8Array(Int16Array.from({ length: seconds * 24_000 }, (_, at) => 6_000 * Math.sin(at / 7)).buffer)

describe("the speaker model", () => {
  test("is asked about a stretch without holding the thread it is asked from", async () => {
    const speaker = await embedder(model)
    let last = performance.now()
    let held = 0
    const timer = setInterval(() => {
      held = Math.max(held, performance.now() - last)
      last = performance.now()
    }, 1)
    try {
      const from = (last = performance.now())
      const { vector, seconds } = await speaker.embed(buzz(120))
      const took = performance.now() - from
      // The timer says how long it waited only once it runs again.
      await Bun.sleep(5)
      expect(seconds).toBeGreaterThan(100)
      expect(vector).toHaveLength(80)
      expect(Math.hypot(...vector!)).toBeCloseTo(1, 4)
      expect(held).toBeLessThan(took / 2)
      expect((await speaker.embed(new Uint8Array(4_800))).vector).toBeUndefined()
    } finally {
      clearInterval(timer)
      speaker.close()
    }
    await expect(speaker.embed(buzz(1))).rejects.toThrow("thread ended")
  })

  test("that cannot be loaded says so", async () => {
    await expect(embedder(path.join(directory, "missing.onnx"))).rejects.toThrow("missing.onnx")
  })
})

/**
 * The speaker model, on a thread of its own: a long stretch takes most of a second, which the
 * server's thread, where the call's audio passes, cannot be held for. Started by `voice.ts`.
 */
import { readFile } from "node:fs/promises"
import { parentPort, workerData } from "node:worker_threads"

import { fbank, FBANK, to16k } from "./fbank"
import { onnx } from "./onnx"
import { unit, voiced } from "./voice"

/** The least speech a vector is made of, in seconds. */
const LEAST = 0.25

const port = parentPort!

async function load() {
  const ort = await onnx()
  const session = await ort.InferenceSession.create(await readFile((workerData as { model: string }).model))
  port.on("message", async ({ id, pcm }: { id: number; pcm: Uint8Array }) => {
    try {
      const speech = voiced(to16k(pcm))
      const seconds = speech.length / FBANK.rate
      if (seconds < LEAST) return port.postMessage({ id, seconds })
      const { data, frames } = fbank(speech)
      const result = await session.run({
        [session.inputNames[0]]: new ort.Tensor("float32", data, [1, frames, FBANK.bands]),
      })
      const vector = unit(Float32Array.from(result[session.outputNames[0]].data as Float32Array))
      port.postMessage({ id, vector, seconds })
    } catch (cause) {
      port.postMessage({ id, failed: cause instanceof Error ? cause.message : String(cause) })
    }
  })
  port.postMessage({ ready: true })
}

load().catch((cause: unknown) => port.postMessage({ failed: cause instanceof Error ? cause.message : String(cause) }))

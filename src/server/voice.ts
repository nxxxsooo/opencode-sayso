/**
 * Whether a stretch of speech is in the user's own voice. A speaker model turns speech into a
 * vector; two vectors of one voice point much the same way. It runs on this machine through
 * onnxruntime, as the speech detector does.
 */
import { fbank, FBANK, to16k } from "./fbank"

/** Samples of 10 ms at 16 kHz. */
const STEP = FBANK.rate / 100
/** Ten milliseconds quieter than this below the loudest of the stretch are a pause, and below this at all. */
const QUIET = { share: 0.06, level: 0.002 }

/** The samples without their pauses, which say nothing about the voice and dilute it. */
export function voiced(samples: Float32Array) {
  const levels: number[] = []
  for (let at = 0; at + STEP <= samples.length; at += STEP) {
    let sum = 0
    for (let index = at; index < at + STEP; index++) sum += samples[index] ** 2
    levels.push(Math.sqrt(sum / STEP))
  }
  const loud = levels.toSorted((a, b) => b - a)[Math.floor(levels.length * 0.05)] ?? 0
  const floor = Math.max(QUIET.level, loud * QUIET.share)
  const out = new Float32Array(samples.length)
  let length = 0
  levels.forEach((level, index) => {
    // With what is next to it, so that soft beginnings and ends of sounds stay.
    if (Math.max(levels[index - 2] ?? 0, levels[index - 1] ?? 0, level, levels[index + 1] ?? 0) < floor) return
    out.set(samples.subarray(index * STEP, (index + 1) * STEP), length)
    length += STEP
  })
  return out.subarray(0, length)
}

/** How alike two unit vectors are, from -1 to 1. */
export function alike(a: Float32Array, b: Float32Array) {
  let sum = 0
  for (let index = 0; index < a.length; index++) sum += a[index] * b[index]
  return sum
}

/** The vector scaled to length one. */
export function unit(vector: Float32Array) {
  const length = Math.hypot(...vector) || 1
  return vector.map((value) => value / length)
}

export interface Embedder {
  /** The voice of some speech, as a unit vector, and how many seconds of speech there were. */
  embed(pcm: Uint8Array): Promise<{ vector?: Float32Array; seconds: number }>
  close(): void
}

/** The least speech a vector is made of, in seconds. */
const LEAST = 0.25

/** A speaker model. Takes PCM16 mono at the wire rate. Rejects when it cannot be loaded. */
export async function embedder(model: string): Promise<Embedder> {
  const ort = await import("onnxruntime-node")
  const session = await ort.InferenceSession.create(model, { intraOpNumThreads: 1, interOpNumThreads: 1 })
  return {
    async embed(pcm) {
      const speech = voiced(to16k(pcm))
      const seconds = speech.length / FBANK.rate
      if (seconds < LEAST) return { seconds }
      const { data, frames } = fbank(speech)
      const result = await session.run({
        [session.inputNames[0]]: new ort.Tensor("float32", data, [1, frames, FBANK.bands]),
      })
      return { vector: unit(Float32Array.from(result[session.outputNames[0]].data as Float32Array)), seconds }
    },
    close() {
      void session.release().catch(() => undefined)
    },
  }
}

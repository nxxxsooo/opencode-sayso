/**
 * Whether a stretch of speech is in the user's own voice. A speaker model turns speech into a
 * vector; two vectors of one voice point much the same way. It runs on this machine through
 * onnxruntime, as the speech detector does, on a thread of its own (`voice-worker.ts`).
 */
import { Worker } from "node:worker_threads"

import { FBANK } from "./fbank"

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

/** What the thread of the speaker model says of a stretch, or of the model itself. */
interface Answer {
  id?: number
  ready?: boolean
  failed?: string
  vector?: Float32Array
  seconds: number
}

/** A speaker model. Takes PCM16 mono at the wire rate. Rejects when it cannot be loaded. */
export async function embedder(model: string): Promise<Embedder> {
  const worker = new Worker(new URL("./voice-worker.ts", import.meta.url), { workerData: { model } })
  const waiting = new Map<number, { resolve(answer: Answer): void; reject(cause: Error): void }>()
  let asked = 0
  /** Why the thread can answer no more. */
  let gone: Error | undefined
  const lost = (cause: Error) => {
    gone ??= cause
    for (const each of waiting.values()) each.reject(gone)
    waiting.clear()
  }
  await new Promise<void>((resolve, reject) => {
    worker.on("message", (answer: Answer) => {
      if (answer.id === undefined) {
        if (answer.ready) return resolve()
        void worker.terminate()
        return reject(new Error(answer.failed))
      }
      const one = waiting.get(answer.id)
      waiting.delete(answer.id)
      if (answer.failed) one?.reject(new Error(answer.failed))
      else one?.resolve(answer)
    })
    worker.on("error", (cause: Error) => {
      lost(cause)
      reject(cause)
    })
    worker.on("exit", () => {
      const cause = new Error("the speaker model's thread ended")
      lost(cause)
      reject(cause)
    })
  })
  return {
    async embed(pcm) {
      if (gone) throw gone
      const id = ++asked
      const answer = await new Promise<Answer>((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread has no origin
        worker.postMessage({ id, pcm })
      })
      return { vector: answer.vector, seconds: answer.seconds }
    },
    close() {
      void worker.terminate()
    },
  }
}

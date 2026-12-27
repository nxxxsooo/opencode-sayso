/**
 * Whether a piece of microphone audio is speech, for the local voice (`vad.ts`).
 *
 * `silero` is the Silero voice activity detector: a small network that tells a voice from a
 * noise of the same loudness, and hears a quiet one. It runs on this machine through
 * onnxruntime, in under half a millisecond for each piece. `loudness` needs nothing and
 * stands in when that cannot be loaded: it takes whatever is loud enough for speech.
 */
import { readFile } from "node:fs/promises"
import path from "node:path"

import { onnx } from "./onnx"
import { SAMPLE_RATE } from "./realtime"

export interface Detector {
  readonly name: string
  /** The length of the pieces it judges, in milliseconds. */
  readonly frame: number
  /** How likely the piece is speech, from 0 to 1. PCM16 mono at the wire rate, one frame long, in order. */
  judge(pcm: Uint8Array): number | Promise<number>
  close?(): void
}

/** Loudness of PCM16 audio as a share of full scale. */
export function level(pcm: Uint8Array) {
  const samples = pcm.length >> 1
  if (!samples) return 0
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2)
  let sum = 0
  for (let index = 0; index < samples; index++) {
    const value = view.getInt16(index * 2, true) / 32_768
    sum += value * value
  }
  return Math.sqrt(sum / samples)
}

export const LOUDNESS = {
  /** A frame is voiced from this share of full scale, or this many times the noise floor if that is more. */
  level: 0.012,
  overFloor: 3,
}

/** Speech told by loudness alone, against the noise floor. */
export function loudness(frame = 20): Detector {
  let floor = 0.001
  return {
    name: "loudness",
    frame,
    judge(pcm) {
      const loud = level(pcm)
      const voiced = loud >= Math.max(LOUDNESS.level, floor * LOUDNESS.overFloor)
      // The floor falls with the quiet at once and rises slowly, so that speech does not lift it.
      floor = Math.min(Math.max(loud, 0.001), floor * 1.002)
      return voiced ? 1 : 0
    },
  }
}

const MODEL = path.resolve(import.meta.dir, "..", "..", "local", "silero_vad.onnx")
/** What the network takes: 512 samples at 16 kHz, after the last 64 of the piece before. */
const RATE = 16_000
const WINDOW = 512
const CONTEXT = 64
const FRAME = (WINDOW / RATE) * 1000
/** The same piece at the wire rate: three samples in for two out. */
const INPUT = (WINDOW * SAMPLE_RATE) / RATE
const TAPS = 33

/** A low-pass filter that leaves nothing above what 16 kHz can carry. */
const FILTER = (() => {
  const cutoff = 7_200 / SAMPLE_RATE
  const taps = new Float32Array(TAPS)
  let sum = 0
  for (let index = 0; index < TAPS; index++) {
    const at = index - (TAPS - 1) / 2
    const sinc = at === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * at) / (Math.PI * at)
    taps[index] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * index) / (TAPS - 1)))
    sum += taps[index]
  }
  return taps.map((tap) => tap / sum)
})()

/** The Silero voice activity detector. Rejects when onnxruntime or the model cannot be loaded. */
export async function silero(model = MODEL): Promise<Detector> {
  if (SAMPLE_RATE !== 24_000) throw new Error("the detector expects 24 kHz audio")
  const ort = await onnx()
  const session = await ort.InferenceSession.create(await readFile(model))
  const rate = new ort.Tensor("int64", BigInt64Array.from([BigInt(RATE)]), [])
  let state = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128])
  /** The end of the audio before this piece, for the filter, and the piece with it. */
  const audio = new Float32Array(TAPS - 1 + INPUT)
  const filtered = new Float32Array(INPUT)
  let context = new Float32Array(CONTEXT)
  return {
    name: "silero",
    frame: FRAME,
    async judge(pcm) {
      if (pcm.length !== INPUT * 2) throw new Error(`a piece of ${pcm.length} bytes, not ${INPUT * 2}`)
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.length)
      audio.copyWithin(0, INPUT)
      for (let index = 0; index < INPUT; index++) audio[TAPS - 1 + index] = view.getInt16(index * 2, true) / 32_768
      for (let index = 0; index < INPUT; index++) {
        let sum = 0
        for (let tap = 0; tap < TAPS; tap++) sum += FILTER[tap] * audio[index + TAPS - 1 - tap]
        filtered[index] = sum
      }
      const input = new Float32Array(CONTEXT + WINDOW)
      input.set(context)
      // Every third sample, and the mean of the two between.
      for (let index = 0; index < WINDOW / 2; index++) {
        input[CONTEXT + index * 2] = filtered[index * 3]
        input[CONTEXT + index * 2 + 1] = (filtered[index * 3 + 1] + filtered[index * 3 + 2]) / 2
      }
      context = input.slice(-CONTEXT)
      const result = await session.run({
        input: new ort.Tensor("float32", input, [1, CONTEXT + WINDOW]),
        state,
        sr: rate,
      })
      state = result.stateN as typeof state
      return (result.output.data as Float32Array)[0]
    },
    close() {
      void session.release().catch(() => undefined)
    },
  }
}

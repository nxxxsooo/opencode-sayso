import { SAMPLE_RATE } from "./realtime"

/** Sound at or above this share of full scale counts as someone speaking. */
export const LEVEL = 0.01

/**
 * The levels that go with the microphone: `speech` counts as someone speaking where the service
 * does not report it, `own` as the user under the call's own voice. With automatic gain the
 * signal is raised, and both are higher.
 */
export const levels = (autoGain?: boolean) => (autoGain ? { speech: 0.02, own: 0.03 } : { speech: LEVEL, own: 0.01 })
/** This much of it, in milliseconds, is more than a click or a cough. */
const ENOUGH = 300
/** This much may be either. */
const SOME = 100

/** Whether this much of the microphone's sound is as loud as speech. */
export function isLoud(pcm: Uint8Array, level: number) {
  const heard = new Unheard(level)
  heard.add(pcm)
  return heard.any
}

/**
 * Listens to microphone audio that reaches nobody, while the connection to Grok is being made
 * again, for one thing only: whether the user spoke into the gap. PCM16 mono at the wire rate.
 */
export class Unheard {
  private loud = 0

  constructor(private readonly level = LEVEL) {}

  add(pcm: Uint8Array) {
    const samples = Math.floor(pcm.length / 2)
    if (!samples) return
    const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2)
    let sum = 0
    for (let index = 0; index < samples; index++) {
      const value = view.getInt16(index * 2, true) / 32_768
      sum += value * value
    }
    if (Math.sqrt(sum / samples) >= this.level) this.loud += (samples * 1000) / SAMPLE_RATE
  }

  /** Any of it was loud. */
  get any() {
    return this.loud > 0
  }

  /** Enough sound came in to have been speech. */
  get spoke() {
    return this.loud >= ENOUGH
  }

  /** Some sound came in: speech, or a cough. Enough to stop talking over it. */
  get sounded() {
    return this.loud >= SOME
  }
}

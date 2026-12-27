/**
 * The last half minute of the microphone, as it was sent to the speech service, and the clock
 * that says when the audio at a position of that stream was captured.
 *
 * It is kept for one purpose: the service now and then throws speech away (`rewind.ts`), and
 * what it threw away can be sent again from here. Audio that is sent again takes a new place
 * in the stream and keeps the time it was captured at, so that speech the service reports in
 * it is placed when it was really said.
 */
import { SAMPLE_RATE } from "./realtime"
import { LEVEL } from "./unheard"

const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000

export const TAPE = {
  /** How much microphone audio is kept, in milliseconds. */
  kept: 30_000,
  /** Quiet shorter than this inside speech is part of the speech. */
  breath: 300,
}

interface Frame {
  /** Where it starts in the stream, in milliseconds. */
  start: number
  ms: number
  /** When the last of it was captured: the time it came in. */
  at: number
  pcm: Uint8Array
  loud: boolean
  /** It is audio that was sent again, not the microphone as it came. */
  again: boolean
}

/** A stretch of sound loud enough to be someone speaking. */
export interface Run {
  /** Where it starts and ends in the stream, in milliseconds. */
  start: number
  end: number
  /** How much of it is loud. */
  loud: number
  /** When it began. */
  at: number
}

function level(pcm: Uint8Array) {
  const samples = Math.floor(pcm.length / 2)
  if (!samples) return 0
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2)
  let sum = 0
  for (let index = 0; index < samples; index++) {
    const value = view.getInt16(index * 2, true) / 32_768
    sum += value * value
  }
  return Math.sqrt(sum / samples)
}

export class Tape {
  private frames: Frame[] = []
  private bytes = 0
  /** Where the last loud sound from the microphone ended, and when. */
  private lastLoud: { end: number; at: number } | undefined

  constructor(
    private readonly now: () => number = Date.now,
    private readonly speech = LEVEL,
  ) {}

  /**
   * Microphone audio as it is passed on: PCM16 mono at the wire rate. `masked` audio was
   * captured while the call itself was speaking and is not taken for the user's voice.
   */
  add(pcm: Uint8Array, masked = false) {
    if (!pcm.length) return
    const at = this.now()
    const loud = !masked && level(pcm) >= this.speech
    const frame = this.put(pcm, at, loud, false)
    if (loud) this.lastLoud = { end: frame.start + frame.ms, at }
  }

  private put(pcm: Uint8Array, at: number, loud: boolean, again: boolean) {
    const frame: Frame = { start: this.length, ms: pcm.length / BYTES_PER_MS, at, pcm, loud, again }
    this.bytes += pcm.length
    this.frames.push(frame)
    while (this.frames.length && this.length - this.frames[0].start > TAPE.kept) this.frames.shift()
    return frame
  }

  /** Milliseconds of audio sent so far, the microphone and what was sent again. */
  get length() {
    return this.bytes / BYTES_PER_MS
  }

  /**
   * When the audio at this position of the stream, in milliseconds, was captured, told by the
   * frame it is in. Unknown before what is kept and past what has come.
   */
  at(position: number) {
    if (position > this.length || position < (this.frames[0]?.start ?? Infinity)) return undefined
    const frame = this.frames.findLast((each) => each.start <= position)!
    return frame.at - frame.ms + (position - frame.start)
  }

  /** How long the microphone has been quiet. */
  quiet() {
    return this.lastLoud ? this.now() - this.lastLoud.at : Number.POSITIVE_INFINITY
  }

  /** Where the last loud sound from the microphone ended. */
  get spokeUntil() {
    return this.lastLoud?.end
  }

  /** The stretches of loud sound from the microphone that begin at or after `from` and before `to`. */
  runs(from: number, to = Number.POSITIVE_INFINITY): Run[] {
    const runs: Run[] = []
    for (const frame of this.frames) {
      if (frame.again || !frame.loud || frame.start < from) continue
      const last = runs.at(-1)
      if (last && frame.start - last.end <= TAPE.breath) {
        last.end = frame.start + frame.ms
        last.loud += frame.ms
      } else if (frame.start < to)
        runs.push({ start: frame.start, end: frame.start + frame.ms, loud: frame.ms, at: frame.at })
    }
    return runs
  }

  /**
   * Sends the microphone audio between two positions again, as new audio at the end of the
   * stream that keeps its times of capture. Quiet in it is cut down to `pause`, so that the
   * service takes it as one stretch of speech. Returns the audio to send and where it now lies.
   */
  again(from: number, to: number, pause: number) {
    const chosen: Frame[] = []
    let quiet = 0
    for (const frame of this.frames) {
      if (frame.again || frame.start + frame.ms <= from || frame.start >= to) continue
      quiet = frame.loud ? 0 : quiet + frame.ms
      if (quiet <= pause) chosen.push(frame)
    }
    const start = this.length
    for (const frame of chosen) this.put(frame.pcm, frame.at, false, true)
    return { pcm: chosen.map((frame) => frame.pcm), start, end: this.length }
  }
}

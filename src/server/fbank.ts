/**
 * Log mel filterbank features as Kaldi computes them, for the speaker model (`voice.ts`):
 * 80 bands of 25 ms taken every 10 ms from 16 kHz audio, each band less its mean.
 */
import { SAMPLE_RATE } from "./realtime"

export const FBANK = { rate: 16_000, window: 400, shift: 160, size: 512, bands: 80, low: 20, preemphasis: 0.97 }

const TAPS = 33
/** A low-pass filter that leaves nothing above what 16 kHz can carry. */
const FILTER = (() => {
  const cutoff = 7_600 / SAMPLE_RATE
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

/** PCM16 mono at the wire rate as samples at 16 kHz, from -1 to 1. */
export function to16k(pcm: Uint8Array) {
  if (SAMPLE_RATE !== 24_000) throw new Error("expects 24 kHz audio")
  const length = pcm.length >> 1
  const view = new DataView(pcm.buffer, pcm.byteOffset, length * 2)
  const filtered = new Float32Array(length)
  const half = (TAPS - 1) / 2
  for (let index = 0; index < length; index++) {
    let sum = 0
    for (let tap = 0; tap < TAPS; tap++) {
      const at = index + half - tap
      if (at >= 0 && at < length) sum += FILTER[tap] * view.getInt16(at * 2, true)
    }
    filtered[index] = sum / 32_768
  }
  const out = new Float32Array(Math.floor((length * 2) / 3))
  for (let index = 0; index < out.length; index++) {
    const at = index * 1.5
    const low = Math.floor(at)
    const part = at - low
    out[index] = filtered[low] * (1 - part) + filtered[Math.min(length - 1, low + 1)] * part
  }
  return out
}

const mel = (hz: number) => 1127 * Math.log(1 + hz / 700)

/** For each band, its first FFT bin and the weight of each bin from there. */
const BANDS = (() => {
  const low = mel(FBANK.low)
  const step = (mel(FBANK.rate / 2) - low) / (FBANK.bands + 1)
  return Array.from({ length: FBANK.bands }, (_, band) => {
    const left = low + band * step
    const center = left + step
    const right = center + step
    const weights: number[] = []
    let first = -1
    for (let bin = 0; bin < FBANK.size / 2; bin++) {
      const at = mel((bin * FBANK.rate) / FBANK.size)
      if (at <= left || at >= right) continue
      if (first < 0) first = bin
      weights.push(at <= center ? (at - left) / step : (right - at) / step)
    }
    return { first, weights }
  })
})()

/** The window Kaldi calls povey. */
const WINDOW = Float64Array.from({ length: FBANK.window }, (_, index) =>
  Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (FBANK.window - 1)), 0.85),
)

/** An in-place FFT of `real` and `imaginary`, whose length is a power of two. */
export function fft(real: Float64Array, imaginary: Float64Array) {
  const size = real.length
  for (let index = 1, other = 0; index < size; index++) {
    let bit = size >> 1
    for (; other & bit; bit >>= 1) other ^= bit
    other ^= bit
    if (index >= other) continue
    const r = real[index]
    real[index] = real[other]
    real[other] = r
    const i = imaginary[index]
    imaginary[index] = imaginary[other]
    imaginary[other] = i
  }
  for (let span = 2; span <= size; span <<= 1) {
    const angle = (-2 * Math.PI) / span
    const stepReal = Math.cos(angle)
    const stepImaginary = Math.sin(angle)
    for (let start = 0; start < size; start += span) {
      let turnReal = 1
      let turnImaginary = 0
      for (let at = start; at < start + span / 2; at++) {
        const other = at + span / 2
        const r = real[other] * turnReal - imaginary[other] * turnImaginary
        const i = real[other] * turnImaginary + imaginary[other] * turnReal
        real[other] = real[at] - r
        imaginary[other] = imaginary[at] - i
        real[at] += r
        imaginary[at] += i
        const next = turnReal * stepReal - turnImaginary * stepImaginary
        turnImaginary = turnReal * stepImaginary + turnImaginary * stepReal
        turnReal = next
      }
    }
  }
}

/** Takes each band's mean from it. */
function centre(data: Float32Array, frames: number) {
  for (let band = 0; band < FBANK.bands; band++) {
    let mean = 0
    for (let at = 0; at < frames; at++) mean += data[at * FBANK.bands + band]
    mean /= frames
    for (let at = 0; at < frames; at++) data[at * FBANK.bands + band] -= mean
  }
}

/** Frames one after another, `FBANK.bands` numbers each, and how many there are. */
export function fbank(samples: Float32Array) {
  const frames = samples.length < FBANK.window ? 0 : 1 + Math.floor((samples.length - FBANK.window) / FBANK.shift)
  const out = new Float32Array(frames * FBANK.bands)
  const frame = new Float64Array(FBANK.window)
  const real = new Float64Array(FBANK.size)
  const imaginary = new Float64Array(FBANK.size)
  const power = new Float64Array(FBANK.size / 2)
  for (let at = 0; at < frames; at++) {
    let mean = 0
    for (let index = 0; index < FBANK.window; index++) {
      frame[index] = samples[at * FBANK.shift + index]
      mean += frame[index]
    }
    mean /= FBANK.window
    for (let index = 0; index < FBANK.window; index++) frame[index] -= mean
    for (let index = FBANK.window - 1; index > 0; index--) frame[index] -= FBANK.preemphasis * frame[index - 1]
    frame[0] -= FBANK.preemphasis * frame[0]
    real.fill(0)
    imaginary.fill(0)
    for (let index = 0; index < FBANK.window; index++) real[index] = frame[index] * WINDOW[index]
    fft(real, imaginary)
    for (let bin = 0; bin < power.length; bin++) power[bin] = real[bin] ** 2 + imaginary[bin] ** 2
    for (let band = 0; band < FBANK.bands; band++) {
      const { first, weights } = BANDS[band]
      let energy = 0
      for (let index = 0; index < weights.length; index++) energy += weights[index] * power[first + index]
      out[at * FBANK.bands + band] = Math.log(Math.max(energy, 1.1920929e-7))
    }
  }
  if (frames) centre(out, frames)
  return { data: out, frames }
}

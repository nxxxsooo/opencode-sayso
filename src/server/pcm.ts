/** Sound from a service at whatever rate it has, made into PCM16 mono at the wire rate. */
import { SAMPLE_RATE } from "./realtime"

/** A declared length from here up stands for one that was not known. */
const UNKNOWN = 0x7fff0000

/** Takes pieces of mono samples at `from` and gives them at the wire rate, keeping its place between pieces. */
export function resampler(from: number) {
  const step = from / SAMPLE_RATE
  /** Each output is the mean of this many inputs, which keeps what is too high for the rate from folding back. */
  const wide = Math.max(1, Math.round(step))
  let rest = new Float32Array(0)
  let at = 0
  return (samples: Float32Array) => {
    const all = new Float32Array(rest.length + samples.length)
    all.set(rest)
    all.set(samples, rest.length)
    const out: number[] = []
    for (; at + wide < all.length; at += step) {
      const index = Math.floor(at)
      const part = at - index
      let sum = 0
      for (let next = 0; next < wide; next++)
        sum += all[index + next] * (1 - part) + all[Math.min(all.length - 1, index + next + 1)] * part
      out.push(sum / wide)
    }
    const used = Math.min(all.length, Math.floor(at))
    rest = all.slice(used)
    at -= used
    const pcm = Buffer.alloc(out.length * 2)
    out.forEach((value, index) => pcm.writeInt16LE(Math.max(-32_768, Math.min(32_767, Math.round(value))), index * 2))
    return pcm
  }
}

/** The sound of a WAV stream of 16-bit samples, at the wire rate, as it arrives. */
export async function* fromWav(stream: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let held = Buffer.alloc(0)
  let channels = 0
  let convert: ((samples: Float32Array) => Buffer) | undefined
  let rate = 0
  let sounding = false
  /** How much sound is still to come, where the stream says. */
  let left = Number.POSITIVE_INFINITY
  for await (const chunk of stream) {
    held = Buffer.concat([held, chunk])
    if (!sounding) {
      if (held.length < 12) continue
      if (held.toString("latin1", 0, 4) !== "RIFF" || held.toString("latin1", 8, 12) !== "WAVE")
        throw new Error("it sent no WAV sound")
      let at = 12
      while (at + 8 <= held.length) {
        const id = held.toString("latin1", at, at + 4)
        const size = held.readUInt32LE(at + 4)
        if (id === "data") {
          sounding = true
          // One who streams does not know it yet, and writes nothing or as much as will fit.
          if (size && size < UNKNOWN) left = size
          held = held.subarray(at + 8)
          break
        }
        if (at + 8 + size > held.length) break
        if (id === "fmt ") {
          if (held.readUInt16LE(at + 8 + 14) !== 16) throw new Error("it sent sound that is not 16-bit")
          channels = held.readUInt16LE(at + 10)
          rate = held.readUInt32LE(at + 12)
        }
        at += 8 + size + (size % 2)
      }
      if (!sounding) continue
      if (!channels || !rate) throw new Error("it sent WAV sound without saying what kind")
      if (rate !== SAMPLE_RATE || channels !== 1) convert = resampler(rate)
    }
    const there = Math.min(held.length, left)
    const whole = there - (there % (2 * channels))
    if (!whole) continue
    const piece = held.subarray(0, whole)
    held = held.subarray(whole)
    left -= whole
    if (!convert) {
      yield Uint8Array.from(piece)
      continue
    }
    const samples = new Float32Array(whole / (2 * channels))
    for (let index = 0; index < samples.length; index++) {
      let sum = 0
      for (let channel = 0; channel < channels; channel++) sum += piece.readInt16LE((index * channels + channel) * 2)
      samples[index] = sum / channels
    }
    const converted = convert(samples)
    if (converted.length) yield converted
  }
  if (Number.isFinite(left) && left >= 2 * channels) throw new Error("its sound ended before it was complete")
}

/** PCM16 mono at the wire rate as a WAV file. */
export function wav(pcm: Uint8Array): Uint8Array<ArrayBuffer> {
  const header = Buffer.alloc(44)
  header.write("RIFF", 0, "latin1")
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write("WAVEfmt ", 8, "latin1")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36, "latin1")
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

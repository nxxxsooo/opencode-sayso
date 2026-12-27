/**
 * Speech made faster or slower without a change of pitch, as it arrives: WSOLA. Stretches of
 * the sound are taken at the new pace and laid over one another, each from the place near its
 * turn that best carries on from the one before. PCM16 mono at the wire rate.
 */

/** Half a stretch, which is how much is made at a time: 15 ms. */
const HOP = 360
/** How far from its turn a stretch may be taken from: 10 ms. */
const REACH = 240

const FADE = Float32Array.from({ length: HOP }, (_, index) => (1 - Math.cos((Math.PI * index) / HOP)) / 2)

/** How alike two places of the sound are, every other sample being enough to tell. */
function likeness(samples: Int16Array, one: number, other: number) {
  let product = 0
  let energy = 1
  for (let index = 0; index < HOP; index += 2) {
    product += samples[one + index] * samples[other + index]
    energy += samples[other + index] * samples[other + index]
  }
  return product / Math.sqrt(energy)
}

export async function* stretched(sound: AsyncIterable<Uint8Array>, speed: number): AsyncGenerator<Uint8Array> {
  if (speed === 1) return yield* sound
  /** The sound from `dropped` on, and where in it the last stretch was taken from. */
  let held = new Int16Array(0)
  let dropped = 0
  let last = 0
  let turns = 0
  let odd = new Uint8Array(0)
  for await (const piece of sound) {
    const bytes = Buffer.concat([odd, piece])
    const whole = bytes.length - (bytes.length % 2)
    odd = new Uint8Array(bytes.subarray(whole))
    const all = new Int16Array(held.length + whole / 2)
    all.set(held)
    for (let index = 0; index < whole / 2; index++) all[held.length + index] = bytes.readInt16LE(index * 2)
    held = all
    const made: number[] = []
    // The very beginning is as it was.
    if (!turns && held.length >= HOP) {
      made.push(...held.subarray(0, HOP))
      turns = 1
    }
    for (;;) {
      if (!turns) break
      const due = Math.round(turns * HOP * speed) - dropped
      const carry = last - dropped + HOP
      if (Math.max(due + REACH, carry) + HOP > held.length) break
      let best = Math.max(0, due)
      let score = -Infinity
      for (let from = Math.max(0, due - REACH); from <= due + REACH; from++) {
        const like = likeness(held, carry, from)
        if (like > score) [best, score] = [from, like]
      }
      for (let index = 0; index < HOP; index++)
        made.push(Math.round(held[carry + index] * (1 - FADE[index]) + held[best + index] * FADE[index]))
      last = best + dropped
      turns++
    }
    const done = Math.max(0, Math.min(last + HOP, Math.round(turns * HOP * speed) - REACH) - dropped)
    held = held.slice(done)
    dropped += done
    if (made.length) yield new Uint8Array(Int16Array.from(made).buffer)
  }
  // What is left after the last stretch is too short to be stretched.
  const rest = held.subarray(turns ? last - dropped + HOP : 0)
  if (rest.length) yield new Uint8Array(Int16Array.from(rest).buffer)
}

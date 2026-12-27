/**
 * What speaks for the local engine, and the fallback among them: the next is tried when one
 * cannot speak, but never once a text has begun to sound.
 */
export interface Speaker {
  /** What it is called in messages and in the call log. */
  readonly name: string
  /** The entry it speaks for, where it is one of the lists'. Two may have one name. */
  readonly id?: string
  /** For one of this computer: what stands for the process it needs, the same for all that share it. */
  readonly service?: object
  /** Makes it ready, which may take a while the first time. Rejects, saying why it cannot be used. */
  prepare(signal: AbortSignal): Promise<void>
  /** For one that is paid by what it says: whether it could, without saying anything. A test asks only this. */
  check?(signal: AbortSignal): Promise<void>
  /**
   * The sound of a text as PCM16 mono at the wire rate, as it is made. The language is told from
   * the text: what is read may not be in the one the user speaks.
   */
  speak(text: string, options: { signal: AbortSignal }): AsyncIterable<Uint8Array>
  /** Does ahead what the first text would wait for. Nothing is said. */
  warm?(signal: AbortSignal): Promise<void>
  /** The system's own voice, which only stands in for the chosen one. */
  readonly system?: boolean
  close(): void
}

export const SPEAK = {
  /** How long all of them together have for the first sound of a text: less than `WIRE.stall`. */
  first: 12_000,
  /** How long one may send nothing while it speaks. */
  idle: 14_000,
}

/** It stopped after some of the text had sounded, so nothing else may start the text over. */
export class CutShort extends Error {}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** One that failed is asked last from then on. */
export function demote(speakers: Speaker[], speaker: Speaker) {
  speakers.splice(speakers.indexOf(speaker), 1)
  speakers.push(speaker)
}

/**
 * The sound of a text from the first of them that can make it. `speakers` is in the order
 * they are asked in, which a failure changes. `took` is told when one that was not first
 * gives the sound, with why the ones before it did not.
 */
export async function* speakWith(
  speakers: Speaker[],
  text: string,
  input: {
    signal: AbortSignal
    /** Outlives the text: a service that is loading goes on loading for the next one. */
    call: AbortSignal
    took(speaker: Speaker, why: string): void
    budget?: number
    /** Time kept for each one after the one being asked, in place of equal shares. */
    reserve?: number
  },
): AsyncGenerator<Uint8Array> {
  const end = Date.now() + (input.budget ?? SPEAK.first)
  const order = [...speakers]
  const reasons: string[] = []
  for (const [index, speaker] of order.entries()) {
    const left = end - Date.now()
    const share = Math.max(
      0,
      Math.floor(
        input.reserve === undefined ? left / (order.length - index) : left - (order.length - index - 1) * input.reserve,
      ),
    )
    const late = new AbortController()
    let timer: Timer | undefined
    const within = (milliseconds: number, why: string) => {
      clearTimeout(timer)
      timer = setTimeout(() => late.abort(new Error(why)), milliseconds)
    }
    within(share, `no sound after ${Math.round(share / 1000)} s`)
    const signal = AbortSignal.any([input.signal, late.signal])
    // Also for one that does not stop when it is told to.
    const aborted = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    )
    aborted.catch(() => undefined)
    let sounded = false
    try {
      // One at a time: the next is asked only when this one has failed.
      // oxlint-disable-next-line no-await-in-loop
      await Promise.race([speaker.prepare(input.call), aborted])
      const pieces = speaker.speak(text, { signal })[Symbol.asyncIterator]()
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop
        const { done, value } = await Promise.race([pieces.next(), aborted])
        if (done) break
        if (!value.length) continue
        if (!sounded && index) input.took(speaker, reasons.join("; "))
        sounded = true
        // The time is the voice's, not that of whoever takes the sound and may wait with it.
        clearTimeout(timer)
        yield value
        within(SPEAK.idle, "it sent nothing")
      }
      if (!sounded) throw new Error("it sent no sound")
      return
    } catch (cause) {
      if (input.signal.aborted) throw cause
      demote(speakers, speaker)
      const why = `${speaker.name}: ${reasonOf(late.signal.aborted ? late.signal.reason : cause)}`
      if (sounded) throw new CutShort(why)
      reasons.push(why)
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error(reasons.join("; "))
}

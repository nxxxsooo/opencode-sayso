/**
 * Speech recognition for the local voice: one stretch of speech in, its words out. The
 * recognizers of the recognition list are tried in its order, so that one that fails or is
 * not installed is stood in for by the next.
 */
export interface Recognizer {
  /** What it is called in messages and in the call log. */
  readonly name: string
  /** It sends the audio to somebody else's service: another person's speech is not given to it. */
  readonly sends?: boolean
  /** Rejects, saying why, when it cannot be used at all. Asked once, as a call starts. */
  check(signal: AbortSignal): Promise<void>
  /**
   * The words of one stretch of speech, given as a WAV file of PCM16 mono at 24 kHz. Empty
   * when there are none. `language` is "auto" or a two-letter code. Rejects, saying why, when
   * it cannot take it down; it stops as soon as `signal` is aborted.
   */
  recognize(wav: Uint8Array<ArrayBuffer>, options: { language: string; signal: AbortSignal }): Promise<string>
}

/**
 * What whisper writes for sound that holds no words: credits and thanks, and notes in brackets.
 * Only a transcript that is nothing else is one: a sentence that has such words in it is
 * something the user said. Other recognizers do not invent them, so from those they are words.
 */
const INVENTED =
  /^(thank you|thanks for watching|thank you for watching|you|请不吝点赞.*|(中文)?字幕(由.*提供|志愿者.{0,12})|(谢谢(大家)?|感谢)观看|.*amara\.org.*)$/i

export function notHeard(text: string) {
  const bare = text
    .replace(/\s+/g, " ")
    .replace(/[[(（【][^\])）】]*[\])）】]/g, "")
    .replace(/[\p{P}\p{S}\s]+$/gu, "")
    .trim()
  return !/[\p{L}\p{N}]/u.test(bare) || INVENTED.test(bare)
}

/** A whisper.cpp server. */
export function whisper(url: string): Recognizer {
  const host = new URL(url).host
  return {
    name: `whisper at ${host}`,
    async check(signal) {
      // Any answer shows that it is there.
      await fetch(new URL("/", url), { signal })
    },
    async recognize(wav, { language, signal }) {
      const form = new FormData()
      form.set("file", new Blob([wav], { type: "audio/wav" }), "speech.wav")
      form.set("response_format", "json")
      form.set("language", language)
      const response = await fetch(url, { method: "POST", body: form, signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const { text } = (await response.json()) as { text?: unknown }
      if (typeof text !== "string") throw new Error("it sent no text")
      return notHeard(text) ? "" : text
    },
  }
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** Those of them that can be used. Rejects, saying why, when none can. */
export async function usable(recognizers: readonly Recognizer[], signal: AbortSignal) {
  const checks = await Promise.allSettled(recognizers.map((recognizer) => recognizer.check(signal)))
  const why = checks.map((result, index) =>
    result.status === "rejected" ? `${recognizers[index].name}: ${reasonOf(result.reason)}` : "",
  )
  const found = recognizers.filter((_, index) => checks[index].status === "fulfilled")
  if (!found.length) throw new Error(why.join("; "))
  return { found, missing: why.filter(Boolean) }
}

export const RECOGNIZE = {
  /** How often each recognizer is asked before a stretch is given up: one that failed may not fail again. */
  rounds: 2,
  /** With less time than this left, in milliseconds, nobody is asked a second time. */
  least: 150,
}

/**
 * The words from the first recognizer that can take the stretch down. `budget` milliseconds
 * are shared out, so that one that hangs leaves the ones after it their time. When all have
 * failed they are asked once more in what time is left. Rejects with every reason when the
 * stretch still cannot be taken down.
 */
export async function recognize(
  recognizers: readonly Recognizer[],
  wav: Uint8Array<ArrayBuffer>,
  input: { language: string; signal: AbortSignal; budget: number; log?: (entry: Record<string, unknown>) => void },
) {
  const end = Date.now() + input.budget
  const reasons = new Set<string>()
  for (let round = 0; round < RECOGNIZE.rounds; round++) {
    for (const [index, recognizer] of recognizers.entries()) {
      const started = Date.now()
      if (round && end - started < RECOGNIZE.least) break
      const share = Math.max(0, Math.floor((end - started) / (recognizers.length - index)))
      const signal = AbortSignal.any([input.signal, AbortSignal.timeout(share)])
      // Also for one that does not stop when it is told to.
      const aborted = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      )
      try {
        // One at a time: the next is asked only when this one has failed.
        // oxlint-disable-next-line no-await-in-loop
        const text = await Promise.race([recognizer.recognize(wav, { language: input.language, signal }), aborted])
        input.log?.({ type: "asr", by: recognizer.name, text, milliseconds: Date.now() - started })
        return text
      } catch (cause) {
        if (input.signal.aborted) throw cause
        const why = `${recognizer.name}: ${reasonOf(cause)}`
        reasons.add(why)
        input.log?.({ type: "asr-failed", detail: why })
      }
    }
  }
  throw new Error([...reasons].join("; "))
}

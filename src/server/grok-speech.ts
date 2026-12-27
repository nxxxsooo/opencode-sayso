/**
 * Grok's plain text-to-speech, for a reading with no call on: the words as they are, charged by
 * their number, over one request that ends with the reading. A call reads over its own
 * connection. The voices are the same as a call's.
 */
import type { Plugin } from "@opencode/plugin"

import type { Engine } from "../shared/entries"
import { resolveAuth, type Candidate } from "./auth"
import { keyed } from "./http"
import { DEFAULT_BASE_URL, DEFAULT_FALLBACK_VOICE, DEFAULT_VOICE, SAMPLE_RATE, redact } from "./realtime"
import type { Recognizer } from "./recognize"
import type { Speaker } from "./speak"

/** `speed` is the service's own, so what it sends is not to be stretched. */
export function grokSpeaker(ctx: Plugin.Context, engine: Extract<Engine, { kind: "grok" }>, speed: number): Speaker {
  const url = new URL(`${(engine.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, "")}/tts`)
  const voices = [engine.voice ?? DEFAULT_VOICE, engine.fallbackVoice ?? DEFAULT_FALLBACK_VOICE]
  const keys = async () => {
    const auth = await resolveAuth(ctx, engine)
    if (!auth.ok) throw new Error(auth.reason)
    return auth.keys
  }
  const ask = (key: Candidate, voice: string, text: string, signal: AbortSignal) =>
    keyed(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.key}` },
      body: JSON.stringify({
        text,
        voice_id: voice,
        language: "auto",
        speed,
        output_format: { codec: "pcm", sample_rate: SAMPLE_RATE },
      }),
      signal,
    })
  /** The first key and voice that are let through; what the last refusal said otherwise. */
  const request = async (text: string, signal: AbortSignal) => {
    let why = "it refused"
    for (const key of await keys()) {
      for (const voice of new Set(voices)) {
        // oxlint-disable-next-line no-await-in-loop -- the next only when this one is refused
        const response = await ask(key, voice, text, signal)
        if (response.ok && response.body) return response.body
        // oxlint-disable-next-line no-await-in-loop
        const body = ((await response.json().catch(() => null)) ?? {}) as { error?: { message?: string } | string }
        const said = typeof body.error === "string" ? body.error : body.error?.message
        why = redact(said ?? `HTTP ${response.status}`, key.key)
        // Another voice helps only with one it does not have, another key only with a key turned away.
        if (response.status !== 400 && response.status !== 404) break
      }
    }
    throw new Error(why)
  }
  return {
    name: engine.name,
    prepare: async () => void (await keys()),
    async *speak(text, { signal }) {
      let half: Uint8Array | undefined
      for await (const chunk of await request(text, signal)) {
        let pcm: Uint8Array = half ? Buffer.concat([half, chunk]) : chunk
        half = pcm.length % 2 ? pcm.slice(-1) : undefined
        if (half) pcm = pcm.subarray(0, -1)
        if (pcm.length) yield pcm
      }
    },
    close() {},
  }
}

/**
 * A recognizer that was refused or could not be reached is left alone this long, in
 * milliseconds, so that the sentences after it go to the next one without waiting.
 */
export const GROK_AWAY = 60_000

/** xAI's speech-to-text, one request for each sentence. */
export function grokRecognizer(
  ctx: Plugin.Context,
  name: string,
  entry: { connection?: string; baseURL?: string },
  keyterms: readonly string[] = [],
): Recognizer {
  const url = new URL(`${(entry.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, "")}/stt`)
  let away: { until: number; why: string } | undefined
  /** A gateway in between may take no field twice, and then it gets no key terms at all. */
  let terms = keyterms.filter((each) => each.length <= 50).slice(0, 100)
  const keys = async () => {
    const auth = await resolveAuth(ctx, entry)
    if (!auth.ok) throw new Error(auth.reason)
    return auth.keys
  }
  const ask = async (audio: Uint8Array<ArrayBuffer>, language: string, signal: AbortSignal) => {
    let why = "it refused"
    const list = await keys()
    for (let at = 0; at < list.length; at++) {
      const key = list[at]
      const form = new FormData()
      // Numbers are written as figures only where the language is said.
      if (language !== "auto") {
        form.set("language", language)
        form.set("format", "true")
      }
      // The service takes up to 100 of 50 characters each.
      for (const term of terms) form.append("keyterm", term)
      // The service wants the file after everything else.
      form.set("file", new Blob([audio], { type: "audio/wav" }), "speech.wav")
      const init = { method: "POST", headers: { Authorization: `Bearer ${key.key}` }, body: form, signal }
      // oxlint-disable-next-line no-await-in-loop -- the next key only when this one is refused
      const response = await keyed(url, init)
      // oxlint-disable-next-line no-await-in-loop
      const said = ((await response.json().catch(() => null)) ?? {}) as {
        text?: unknown
        error?: { message?: string } | string
      }
      if (response.ok) {
        if (typeof said.text !== "string") throw new Error("it sent no text")
        return redact(said.text, key.key)
      }
      const error = typeof said.error === "string" ? said.error : said.error?.message
      why = redact(error ?? `HTTP ${response.status}`, key.key)
      if (terms.length && response.status === 400 && /keyterm.*more than once/.test(why)) {
        terms = []
        at--
        continue
      }
      // 404: the key belongs to a part of a gateway that has no voice service.
      if (![401, 402, 403, 404, 429].includes(response.status)) break
    }
    throw new Error(why)
  }
  return {
    name,
    sends: true,
    // Only that there is a key: a request would cost quota.
    check: async () => void (await keys()),
    async recognize(audio, { language, signal }) {
      if (away && away.until > Date.now()) throw new Error(away.why)
      try {
        return await ask(audio, language, signal)
      } catch (cause) {
        away = { until: Date.now() + GROK_AWAY, why: cause instanceof Error ? cause.message : String(cause) }
        throw cause
      }
    },
  }
}

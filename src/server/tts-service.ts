/** The speech service of this checkout (`local/README.md`), at an address. */
import { keyed } from "./http"
import { redact } from "./realtime"
import type { Speaker } from "./speak"

async function* post(url: string, text: string, signal: AbortSignal, key?: string, voice?: string) {
  const response = await keyed(new URL("speak", url.endsWith("/") ? url : `${url}/`), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ text, language: "auto", voice }),
    signal,
  })
  if (!response.ok || !response.body) {
    const body = ((await response.json().catch(() => null)) ?? {}) as { error?: string }
    const why = body.error ?? `HTTP ${response.status}`
    throw new Error(key ? redact(why, key) : why)
  }
  let half: Uint8Array | undefined
  for await (const chunk of response.body) {
    let pcm: Uint8Array = half ? Buffer.concat([half, chunk]) : chunk
    half = pcm.length % 2 ? pcm.slice(-1) : undefined
    if (half) pcm = pcm.subarray(0, -1)
    if (pcm.length) yield pcm
  }
}

/** Has the service read a voice's reference now, so that the first text in it does not wait. */
export async function prepareAt(url: string, voice: string, signal: AbortSignal) {
  const response = await fetch(new URL("prepare", url.endsWith("/") ? url : `${url}/`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ voice }),
    signal,
  })
  if (response.ok) return void (await response.body?.cancel())
  const body = ((await response.json().catch(() => null)) ?? {}) as { error?: string }
  throw new Error(body.error ?? `HTTP ${response.status}`)
}

export async function health(url: string, signal: AbortSignal) {
  const response = await fetch(new URL("health", url.endsWith("/") ? url : `${url}/`), { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return (await response.json()) as { ready?: boolean; error?: string; voices?: string[] }
}

/** How long a service that is there has to say that it is ready. */
const REACH = 5_000

/** `key` gives the token a service of one's own may ask for; `voice` names one of its voices. */
export function remoteSpeaker(
  name: string,
  url: string,
  key?: () => Promise<string | undefined>,
  voice?: string,
): Speaker {
  return {
    name,
    async prepare(signal) {
      const state = await health(url, AbortSignal.any([signal, AbortSignal.timeout(REACH)]))
      if (state.error || !state.ready) throw new Error(state.error ?? "it is still loading its model")
      // A service that does not list its voices would speak in another one than was asked for.
      if (voice && !state.voices?.includes(voice)) throw new Error("it does not know this voice")
      // A key that is named and not there is told before there is anything to say.
      await key?.()
    },
    async *speak(text, { signal }) {
      yield* post(url, text, signal, await key?.(), voice)
    },
    close() {},
  }
}

export { post as speakAt }

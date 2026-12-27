/**
 * Speech by ElevenLabs' streaming endpoint. Every character spoken is paid for, so what
 * checks an entry only reads: the voice, and what is left of the account's credits.
 */
import type { Plugin } from "@opencode/plugin"

import { keyed } from "./http"
import type { Speaker } from "./speak"

export const ELEVENLABS = {
  url: "https://api.elevenlabs.io",
  /** The fast, cheap model, which speaks Chinese. */
  model: "eleven_flash_v2_5",
  /** The integration its key is a connection of. */
  integration: "elevenlabs",
}

/** Lists ElevenLabs in /connect, where OpenCode does not know it by itself. */
export async function addIntegration(ctx: Plugin.Context) {
  await ctx.integration.transform((editor) => {
    editor.update(ELEVENLABS.integration, (integration) => {
      integration.name = "ElevenLabs"
    })
    editor.method.update({ integrationID: ELEVENLABS.integration, method: { type: "key" } })
  })
}

export interface ElevenLabsVoice {
  url?: string
  voice: string
  model?: string
  /** 1 is the voice's own pace. */
  speed?: string
  key: () => Promise<string | undefined>
}

/** A request it turned away. What it wrote is left out: it may quote the key. */
class Refusal extends Error {
  constructor(
    message: string,
    readonly forbidden = false,
  ) {
    super(message)
  }
}

async function refusal(response: Response) {
  const body = (await response.json().catch(() => undefined)) as
    | { detail?: { code?: unknown; status?: unknown; type?: unknown } }
    | undefined
  // Older answers name the reason in `status`, under a `code` that says nothing.
  const names = [body?.detail?.status, body?.detail?.code, body?.detail?.type].filter(
    (name): name is string => typeof name === "string" && /^[a-z_]+$/.test(name),
  )
  const named = (...wanted: string[]) => wanted.some((name) => names.includes(name))
  const { status } = response
  if (status === 402 || named("quota_exceeded", "insufficient_credits", "payment_required"))
    return new Refusal("its quota is used up")
  if (named("missing_permissions", "insufficient_permissions"))
    return new Refusal("the key is not permitted to do this", true)
  if (named("voice_not_found", "voice_access_denied", "invalid_uid") || status === 404)
    return new Refusal("it does not know this voice")
  if (status === 401 || status === 403) return new Refusal(`it refused the key (${status})`)
  if (status === 429) return new Refusal("it has too many requests at once (429)")
  return new Refusal(names[0] ? `HTTP ${status} (${names[0]})` : `HTTP ${status}`)
}

export function elevenLabsSpeaker(name: string, voice: ElevenLabsVoice): Speaker {
  const at = (path: string) => new URL(path, `${(voice.url ?? ELEVENLABS.url).replace(/\/+$/, "")}/`)

  async function headers() {
    const key = await voice.key()
    if (!key) throw new Error("no API key is named for it")
    return { "xi-api-key": key }
  }

  async function read(path: string, signal: AbortSignal) {
    const response = await keyed(at(path), { headers: await headers(), signal })
    if (!response.ok) throw await refusal(response)
    return (await response.json()) as Record<string, unknown>
  }

  async function known(signal: AbortSignal) {
    await read(`v1/voices/${encodeURIComponent(voice.voice)}`, signal)
  }

  async function funded(signal: AbortSignal) {
    const account = await read("v1/user/subscription", signal)
    const { character_count: used, character_limit: limit, max_credit_limit_extension: more } = account
    // An account that may go over its limit is not used up at the limit.
    if (typeof used === "number" && typeof limit === "number" && used >= limit && !more)
      throw new Refusal("its quota is used up")
  }

  const check = async (signal: AbortSignal) => {
    const within = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
    await Promise.all([known(within), funded(within)])
  }
  let checked = false

  return {
    name,
    check,
    async prepare(signal) {
      if (checked) return
      // A key that may only make speech cannot be asked about either; speaking will tell.
      await check(signal).catch((cause) => {
        if (!(cause instanceof Refusal && cause.forbidden)) throw cause
      })
      checked = true
    },
    async *speak(text, { signal }) {
      const url = at(`v1/text-to-speech/${encodeURIComponent(voice.voice)}/stream`)
      url.searchParams.set("output_format", "pcm_24000")
      const response = await keyed(url, {
        method: "POST",
        headers: { ...(await headers()), "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          model_id: voice.model ?? ELEVENLABS.model,
          ...(voice.speed ? { voice_settings: { speed: Number(voice.speed) } } : {}),
        }),
        signal,
      })
      if (!response.ok || !response.body) throw await refusal(response)
      // A sample may be split between two pieces.
      let held: Uint8Array = new Uint8Array(0)
      for await (const chunk of response.body) {
        const all = held.length ? Buffer.concat([held, chunk]) : chunk
        const whole = all.length - (all.length % 2)
        held = all.slice(whole)
        if (whole) yield all.slice(0, whole)
      }
    },
    close() {},
  }
}

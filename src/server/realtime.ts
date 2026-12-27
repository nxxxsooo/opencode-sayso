/**
 * Grok realtime wire contract: the WebSocket, its session configuration and its events.
 * Everything xAI-specific about the protocol lives here and in line.ts.
 */

import type { Judgement } from "./ears"
import { LIMITS } from "./limits"

/** xAI's own endpoint. A gateway is named by an engine's `baseURL`. */
export const DEFAULT_BASE_URL = "https://api.x.ai/v1"
export const DEFAULT_MODEL = "grok-voice-latest"
export const DEFAULT_VOICE = "claudia"
export const DEFAULT_FALLBACK_VOICE = "eve"
export const SAMPLE_RATE = 24_000

type Json = Record<string, unknown>

export type GrokEvent =
  | { kind: "session.created" }
  | { kind: "session.updated"; voice?: string }
  /** `audioStartMs` is where the speech began in the microphone stream; the event itself comes late. */
  | { kind: "speech-started"; itemID?: string; audioStartMs?: number }
  /** `audioEndMs` is where in the microphone stream Grok decided the speech was over. */
  | { kind: "speech-stopped"; itemID?: string; audioEndMs?: number }
  /** Grok has taken a stretch of speech in as a turn. It starts its answer with this. */
  | { kind: "committed"; itemID?: string }
  /** The conversation now holds this item. `typed` marks a text message from the user's side. */
  | { kind: "item-added"; itemID: string; typed: boolean }
  /** An assistant item was cut to what was heard; `text` is the part that remains. */
  | { kind: "truncated"; itemID: string; text?: string }
  | { kind: "response-created"; responseID: string }
  | { kind: "response-done"; responseID: string; status: string; detail?: string }
  | { kind: "audio"; responseID: string; itemID: string; audio: string }
  | { kind: "assistant-delta"; responseID: string; itemID: string; text: string }
  | { kind: "assistant-done"; itemID: string; text: string }
  /** The user's words so far, while they are still speaking. */
  | { kind: "user-partial"; itemID: string; text: string }
  | { kind: "user-transcript"; itemID: string; text: string; voice?: Judgement }
  /** A stretch is in someone else's voice, known before its words are. Only the local voice reports this. */
  | { kind: "user-other"; itemID: string }
  /** A sound too short to be a stretch of speech was a phrase that acts on the call. Only the local voice reports this. */
  | { kind: "user-phrase"; itemID: string; text: string; voice?: Judgement }
  /** The words of a stretch of speech could not be taken down. Only the local voice reports this. */
  | { kind: "user-unheard"; itemID: string }
  | { kind: "tool-call"; responseID: string; callID: string; name: string; arguments: string }
  /** `code` names the message for interfaces that put it in their own words. */
  | { kind: "error"; message: string; code?: string }
  | { kind: "other"; type: string }

function record(value: unknown): Json | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined)

/** The same value with every secret taken out of every string in it, keys included. */
function scrub(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return secrets.reduce((result, secret) => redact(result, secret), value)
  if (Array.isArray(value)) return value.map((item) => scrub(item, secrets))
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [scrub(name, secrets) as string, scrub(item, secrets)]),
  )
}

/**
 * Reads one event from Grok. `secrets` are removed from every string before anything is taken
 * from it, so nothing Grok sends can carry a key into a transcript, a tool call or a log.
 */
export function parseEvent(payload: string, secrets: readonly string[] = []): GrokEvent | undefined {
  let event: Json | undefined
  try {
    event = record(scrub(JSON.parse(payload), secrets))
  } catch {
    return undefined
  }
  if (!event || typeof event.type !== "string") return undefined
  const type = event.type
  const other: GrokEvent = { kind: "other", type }
  const response = record(event.response)
  const responseID = text(event.response_id) ?? text(response?.id) ?? ""
  const itemID = text(event.item_id) ?? ""
  switch (type) {
    case "session.created":
      return { kind: "session.created" }
    case "session.updated": {
      const session = record(event.session)
      const output = record(record(session?.audio)?.output)
      return { kind: "session.updated", voice: text(session?.voice) ?? text(output?.voice) }
    }
    case "input_audio_buffer.speech_started":
      return {
        kind: "speech-started",
        itemID: itemID || undefined,
        audioStartMs: typeof event.audio_start_ms === "number" ? event.audio_start_ms : undefined,
      }
    case "input_audio_buffer.speech_stopped":
      return {
        kind: "speech-stopped",
        itemID: itemID || undefined,
        audioEndMs: typeof event.audio_end_ms === "number" ? event.audio_end_ms : undefined,
      }
    case "input_audio_buffer.committed":
      return { kind: "committed", itemID: itemID || undefined }
    case "conversation.item.added":
    case "conversation.item.created": {
      const item = record(event.item)
      const id = text(item?.id)
      if (!item || !id) return other
      const content = Array.isArray(item.content) ? item.content : []
      const typed =
        item.type === "message" && item.role === "user" && content.some((part) => record(part)?.type === "input_text")
      return { kind: "item-added", itemID: id, typed }
    }
    case "conversation.item.truncated":
      return itemID ? { kind: "truncated", itemID, text: text(event.transcript) } : other
    case "response.created":
      return responseID ? { kind: "response-created", responseID } : other
    case "response.done": {
      const details = record(response?.status_details)
      const detail = text(record(details?.error)?.message) ?? text(details?.reason) ?? text(details?.type)
      return { kind: "response-done", responseID, status: text(response?.status) ?? "completed", detail }
    }
    case "response.output_audio.delta":
      return typeof event.delta === "string" ? { kind: "audio", responseID, itemID, audio: event.delta } : other
    case "response.output_audio_transcript.delta":
      return typeof event.delta === "string"
        ? { kind: "assistant-delta", responseID, itemID, text: event.delta }
        : other
    case "response.output_audio_transcript.done":
      return typeof event.transcript === "string" ? { kind: "assistant-done", itemID, text: event.transcript } : other
    case "conversation.item.input_audio_transcription.updated":
      return typeof event.transcript === "string" ? { kind: "user-partial", itemID, text: event.transcript } : other
    case "conversation.item.input_audio_transcription.completed":
      // Grok repeats each partial as a "completed" event that is still in progress.
      if (typeof event.transcript !== "string" || event.status === "in_progress") return other
      return { kind: "user-transcript", itemID, text: event.transcript }
    case "response.function_call_arguments.done":
      return typeof event.name === "string" && typeof event.call_id === "string"
        ? {
            kind: "tool-call",
            responseID,
            callID: event.call_id,
            name: event.name,
            arguments: text(event.arguments) ?? "",
          }
        : other
    case "error": {
      const error = record(event.error)
      return {
        kind: "error",
        message: text(error?.message) ?? text(event.message) ?? text(event.error) ?? "Grok reported an error",
      }
    }
    default:
      return other
  }
}

export function redact(message: string, key: string) {
  return key ? message.split(key).join("[redacted]") : message
}

export function realtimeURL(baseURL: string, model: string) {
  const url = new URL(`${baseURL.replace(/\/+$/, "")}/realtime`)
  url.protocol = url.protocol === "http:" || url.protocol === "ws:" ? "ws:" : "wss:"
  url.searchParams.set("model", model)
  return url.toString()
}

export interface SessionConfig {
  voice: string
  instructions: string
  tools: readonly unknown[]
  /** Quiet after which a stretch of speech is taken as over, in milliseconds. Grok's own by default. */
  silence?: number
  /**
   * The turns are ended on this side (`gate.ts`): Grok detects none, and is billed for the audio
   * it is sent and sends rather than for how long the connection is open.
   */
  manual?: boolean
  /** Words the transcription is to lean towards, besides the names it always is. */
  keyterms?: readonly string[]
  /** How fast Grok speaks, 0.7 to 1.5. */
  speed?: number
  /** The language the transcription is to expect; "auto" leaves it to Grok. */
  language?: string
}

/**
 * Words the transcription is biased towards, since it gets them wrong without help; the
 * `keyterms` option adds a user's own. The service takes up to 100 of 50 characters each.
 */
export const KEYTERMS = ["OpenCode", "Grok", "会话", "插件"]

export function sessionUpdate(config: SessionConfig) {
  const format = { type: "audio/pcm", rate: SAMPLE_RATE }
  return {
    type: "session.update",
    session: {
      voice: config.voice,
      instructions: config.instructions,
      turn_detection: config.manual
        ? { type: null }
        : {
            type: "server_vad",
            ...(config.silence === undefined ? {} : { silence_duration_ms: config.silence }),
          },
      audio: {
        input: {
          format,
          transcription: {
            model: "grok-transcribe",
            keyterms: [...KEYTERMS, ...(config.keyterms ?? [])].slice(0, 100),
            ...(config.language && config.language !== "auto" ? { language_hint: config.language } : {}),
          },
        },
        output: { format, ...(config.speed === undefined ? {} : { speed: config.speed }) },
      },
      tools: config.tools,
    },
  }
}

export interface Upstream {
  send(message: Json): void
  /** Configures the session again, the same but for these. */
  tune(settings: Pick<SessionConfig, "speed" | "language">): void
  /**
   * Microphone audio as PCM16 mono. Dropped while the connection cannot keep up. `own`: the
   * call's own voice is sounding from the speaker, which only the local voice has to be told.
   */
  audio(pcm: Uint8Array, own?: boolean): void
  /** A stretch of speech is open or being recognised. Only the local voice can tell. */
  busy?(): boolean
  /** The microphone has closed: ends the stretch that is open. */
  cut?(): void
  close(): void
  /** The entry of the engines it came from. */
  engine?: string
  /** A text another connection was saying, which the microphone may still be picking up. */
  recall?(text: string): void
  /** Set once the session is configured; receives everything after that. */
  listen(handlers: { event(event: GrokEvent): void; closed(reason: string): void }): void
  voice: string
  /** Why the voice differs from the one asked for. */
  notice?: string
  /** It is the local voice, not Grok. */
  local?: boolean
  /** It is sent the user's speech only, in turns ended on this side (`gate.ts`). */
  gated?: boolean
  /** What the user is to be told of it as it is connected, each by name (`code`) as well. */
  told?: { message: string; code: string }[]
}

/**
 * Why a call could not be set up. `refused` means this key was turned away; another may work.
 * `exhausted` means Grok has no account or quota left to serve it with.
 */
export class ConnectError extends Error {
  constructor(
    message: string,
    readonly refused = false,
    readonly exhausted = false,
    /** The refusal itself says the quota is used up, not only that Grok cannot serve now. */
    readonly spent = false,
    /** When the quota is said to return, in milliseconds. */
    readonly until?: number,
  ) {
    super(message)
  }
}

/** How a service says that the quota or the credits are used up. */
const OUT_OF_QUOTA =
  /quota|\bcredits?\b|insufficient.(balance|funds)|usage.limit|rate.limit|resource.exhausted|billing/i

/** Words that can only mean it: a rate limit or a gateway with no account free proves nothing. */
const SPENT =
  /(exceed\w*|reached|out of|used up|exhausted|insufficient).{0,40}(quota|credits?\b|usage.limit|balance|funds)|(quota|credits?\b|usage.limit|balance|funds).{0,40}(exceed\w*|reached|used up|exhausted|ran out|insufficient)/i

const HANDSHAKE_TIMEOUT = 15_000
const DIAGNOSE_TIMEOUT = 5_000

/**
 * A WebSocket that fails to open reports no reason, so ask the same address over plain HTTP.
 */
async function diagnose(url: string, key: string): Promise<ConnectError> {
  const target = new URL(url)
  const host = target.host
  target.protocol = target.protocol === "ws:" ? "http:" : "https:"
  try {
    const response = await fetch(target, {
      headers: {
        Authorization: `Bearer ${key}`,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==",
      },
      // The key goes to the address that was set, and nowhere it points on to.
      redirect: "manual",
      signal: AbortSignal.timeout(DIAGNOSE_TIMEOUT),
    })
    if (response.status === 101) {
      void response.body?.cancel().catch(() => undefined)
      return new ConnectError(`The connection to Grok at ${host} failed`)
    }
    const body = await response.text().catch(() => "")
    let said: string | undefined
    try {
      const parsed = record(JSON.parse(body))
      said = text(record(parsed?.error)?.message) ?? text(parsed?.error) ?? text(parsed?.message)
    } catch {
      // Not JSON.
    }
    const detail = said ? `: ${said.slice(0, 200)}` : ""
    if (response.status === 401 || response.status === 403)
      return new ConnectError(`Grok rejected the key or sign-in (${response.status})${detail}`, true)
    // Sub2API sets an account aside for two minutes when it fails to connect, and until the quota
    // resets when that is used up. A gateway with one Grok account answers the same to both.
    if (response.status === 503 && said && /no available .*accounts/i.test(said))
      return new ConnectError(
        `The gateway has no Grok account free. Either the Grok quota is used up, or a failed connection has paused it for two minutes (${said.slice(0, 200)})`,
        false,
        true,
      )
    const exhausted =
      response.status === 402 || response.status === 429 || (response.status !== 404 && OUT_OF_QUOTA.test(body))
    const spent = response.status === 402 || (response.status !== 404 && SPENT.test(body))
    return new ConnectError(
      `Grok refused the call (${response.status})${detail}`,
      response.status === 404,
      exhausted || spent,
      spent,
      spent ? quotaReturns(response.headers, body) : undefined,
    )
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    return new ConnectError(`Cannot reach Grok at ${host}: ${reason}`)
  }
}

/** When a refusal says there will be quota again: `Retry-After`, or a reset time in its words. */
function quotaReturns(headers: Headers, body: string) {
  const header = headers.get("retry-after")?.trim()
  const seconds = Number(header ?? /"resets?_(?:in|after)_seconds"\s*:\s*(\d+)/.exec(body)?.[1])
  if (seconds > 0) return Date.now() + seconds * 1000
  const at = header ?? /"resets?_at"\s*:\s*"?([^",}]+)/.exec(body)?.[1]
  if (!at) return undefined
  const time = /^\d+$/.test(at) ? Number(at) * 1000 : Date.parse(at)
  return time > Date.now() ? time : undefined
}

/** Connects, configures the session and settles the voice before resolving. */
export function connectGrok(input: {
  url: string
  key: string
  /** Other keys that must never appear in anything Grok sends back. `key` always counts. */
  secrets?: readonly string[]
  session: SessionConfig
  fallbackVoice: string
  signal?: AbortSignal
  /** Receives every event as Grok sent it, without audio and without secrets. For development. */
  trace?: (event: Json) => void
}): Promise<Upstream> {
  return new Promise((resolve, reject) => {
    // Bun's WebSocket accepts custom handshake headers.
    const socket = new WebSocket(input.url, {
      headers: { Authorization: `Bearer ${input.key}` },
    } as unknown as string[])
    const secrets = [input.key, ...(input.secrets ?? [])]
    let handlers: Parameters<Upstream["listen"]>[0] | undefined
    const early: GrokEvent[] = []
    let closedReason: string | undefined
    let opened = false
    let settled = false
    let closing = false
    let fellBack = false
    let heardAt = Date.now()
    let voice = input.session.voice
    let notice: string | undefined

    const send = (message: Json) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }
    const close = () => {
      closing = true
      clearInterval(watch)
      socket.close(1000)
    }
    const lost = (reason: string) => {
      if (closing) return
      close()
      if (handlers) handlers.closed(reason)
      else closedReason = reason
    }
    const audio = (pcm: Uint8Array) => {
      if (socket.readyState !== WebSocket.OPEN) return
      socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio: Buffer.from(pcm).toString("base64") }))
    }
    // The socket does not say how much is waiting to be sent, so a connection that has gone
    // quiet is given up on instead: microphone audio cannot pile up for longer than this.
    const watch = setInterval(() => {
      if (Date.now() - heardAt > LIMITS.silentAfter) return lost("it stopped responding")
      if (socket.readyState === WebSocket.OPEN) socket.ping()
    }, LIMITS.pingEvery)
    const abort = () => fail(new ConnectError("The call was cancelled"))
    const settle = () => {
      settled = true
      clearTimeout(timeout)
      input.signal?.removeEventListener("abort", abort)
    }
    const fail = (error: ConnectError) => {
      if (settled) return
      settle()
      close()
      reject(
        new ConnectError(redact(error.message, input.key), error.refused, error.exhausted, error.spent, error.until),
      )
    }
    const timeout = setTimeout(() => fail(new ConnectError("Timed out connecting to Grok")), HANDSHAKE_TIMEOUT)
    input.signal?.addEventListener("abort", abort)

    const configured = () => {
      settle()
      resolve({
        send,
        tune: (settings) => send(sessionUpdate({ ...input.session, ...settings, voice })),
        audio,
        close,
        voice,
        notice,
        listen(next) {
          handlers = next
          for (const event of early.splice(0)) next.event(event)
          if (closedReason !== undefined) next.closed(closedReason)
        },
      })
    }

    const handshake = (event: GrokEvent) => {
      if (event.kind === "session.created") send(sessionUpdate({ ...input.session, voice }))
      else if (event.kind === "error")
        fail(
          new ConnectError(
            `Grok refused the call: ${event.message}`,
            false,
            OUT_OF_QUOTA.test(event.message),
            SPENT.test(event.message),
          ),
        )
      else if (event.kind === "session.updated") {
        // An unknown voice is not an error: Grok silently reports its default instead.
        const actual = event.voice ?? voice
        if (actual.toLowerCase() === voice.toLowerCase()) return configured()
        if (!fellBack && input.fallbackVoice.toLowerCase() !== voice.toLowerCase()) {
          fellBack = true
          notice = `The voice "${voice}" is not available; using "${input.fallbackVoice}".`
          voice = input.fallbackVoice
          send(sessionUpdate({ ...input.session, voice }))
          return
        }
        notice = `The voice "${input.session.voice}" is not available; Grok is using "${actual}".`
        voice = actual
        configured()
      }
    }

    socket.addEventListener("open", () => {
      opened = true
    })
    socket.addEventListener("pong", () => {
      heardAt = Date.now()
    })
    socket.addEventListener("message", (message) => {
      heardAt = Date.now()
      if (typeof message.data !== "string") return
      const event = parseEvent(message.data, secrets)
      if (!event) return
      if (input.trace) {
        const raw = scrub(JSON.parse(message.data), secrets) as Json
        if (event.kind === "audio") raw.delta = `(${raw.delta ? String(raw.delta).length : 0} characters)`
        input.trace(raw)
      }
      if (!settled) handshake(event)
      else dispatch(event)
    })
    const dispatch = (event: GrokEvent) => {
      if (handlers) handlers.event(event)
      else early.push(event)
    }
    socket.addEventListener("close", (event) => {
      const reason = scrub(`${event.reason || "closed"} (${event.code})`, secrets) as string
      if (settled) return lost(reason)
      if (opened)
        return fail(
          new ConnectError(
            `Grok closed the connection during setup: ${reason}`,
            false,
            OUT_OF_QUOTA.test(reason),
            SPENT.test(reason),
          ),
        )
      void diagnose(input.url, input.key).then(fail)
    })
  })
}

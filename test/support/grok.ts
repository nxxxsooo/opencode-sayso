/** A stand-in for the Grok realtime service: the handshake, and events sent on request. */
export interface MockGrok {
  /** The value for the plugin's `baseURL` option. */
  baseURL: string
  url: string
  /** Everything the plugin sent, parsed. */
  received: Record<string, unknown>[]
  /** What was sent to be said over plain text-to-speech. */
  spoken: Record<string, unknown>[]
  /** How many of those the asker gave up before all of the sound had come. */
  abandoned(): number
  /** From now on a text-to-speech answer never ends. */
  endless(): void
  /** Authorization headers seen, in order. */
  authorizations: string[]
  emit(event: Record<string, unknown>): void
  /** The user says something: voice activity, then the words, the way Grok reports a turn. */
  said(text: string): string
  /** Sends a whole spoken reply and returns its response ID. */
  reply(text: string, seconds?: number): string
  /** Bytes of microphone audio received. */
  microphone(): number
  /** Closes the connection the way a failing upstream does. */
  drop(code?: number, reason?: string): void
  /** From now on a connection is turned away with this HTTP status, or accepted and left unanswered. */
  next(connection: number | "silent" | "served"): void
  stop(): void
  /** Resolves once `count` messages of `type` have arrived. */
  until(type: string, count?: number): Promise<Record<string, unknown>>
}

export function mockGrok(
  options: {
    /** Keys allowed to connect. */
    keys?: string[]
    /** Keys that exist but belong to a group without voice. */
    unsupported?: string[]
    /** Keys whose group has no account left to serve them. */
    paused?: string[]
    /** Keys refused because their quota is used up, in words that say so. */
    used?: string[]
    /** Keys refused for asking too often, which says nothing of a quota. */
    limited?: string[]
    /** For how many seconds a paused or used-up group says it will have none. */
    resetsIn?: () => number | undefined
    voices?: string[]
    /** Sent instead of configuring the session. */
    handshakeError?: string
    /** Given every piece of microphone audio as it arrives. */
    audio?: (pcm: Buffer) => void
  } = {},
): MockGrok {
  const keys = options.keys ?? ["test-key"]
  const voices = new Set((options.voices ?? ["claudia", "eve", "ara"]).map((voice) => voice.toLowerCase()))
  const received: Record<string, unknown>[] = []
  const spoken: Record<string, unknown>[] = []
  let abandoned = 0
  let unending = false
  const authorizations: string[] = []
  const waiting: { type: string; count: number; resolve(message: Record<string, unknown>): void }[] = []
  let socket: Bun.ServerWebSocket<undefined> | undefined
  let responses = 0
  let turns = 0
  let microphone = 0
  let serving: number | "silent" | "served" = "served"
  const send = (event: Record<string, unknown>) => socket?.send(JSON.stringify(event))
  const count = (type: string) => received.filter((message) => message.type === type).length
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, listener) {
      const authorization = request.headers.get("authorization") ?? ""
      authorizations.push(authorization)
      const key = authorization.replace(/^Bearer /, "")
      if (options.unsupported?.includes(key))
        return Response.json(
          { error: { message: "Realtime API is not supported for this platform", type: "not_found_error" } },
          { status: 404 },
        )
      for (const [refused, message] of [
        [options.used, "You have reached your usage limit"],
        [options.limited, "Too many requests"],
      ] as const) {
        if (!refused?.includes(key)) continue
        const resets = options.resetsIn?.()
        return Response.json(
          { error: { message } },
          { status: 429, ...(resets ? { headers: { "retry-after": String(resets) } } : {}) },
        )
      }
      if (options.paused?.includes(key)) {
        const resets = options.resetsIn?.()
        return Response.json(
          { error: { message: "No available Grok accounts", type: "api_error" } },
          { status: 503, ...(resets ? { headers: { "retry-after": String(resets) } } : {}) },
        )
      }
      if (!keys.includes(key)) return Response.json({ error: { message: `Invalid API key ${key}` } }, { status: 401 })
      if (request.method === "POST" && new URL(request.url).pathname.endsWith("/tts")) {
        const asked = (await request.json()) as { voice_id: string }
        spoken.push(asked)
        if (!voices.has(asked.voice_id.toLowerCase()))
          return Response.json({ error: { message: "Voice not found" } }, { status: 404 })
        if (!unending) return new Response(Buffer.alloc(9_600, 1))
        return new Response(
          new ReadableStream({
            start: (sound) => sound.enqueue(new Uint8Array(4_800)),
            cancel: () => void abandoned++,
          }),
        )
      }
      if (!new URL(request.url).pathname.endsWith("/realtime")) return new Response("Not found", { status: 404 })
      if (typeof serving === "number")
        return Response.json({ error: { message: "The service is unavailable" } }, { status: serving })
      if (listener.upgrade(request, { data: undefined })) return undefined
      return new Response("Expected a WebSocket", { status: 400 })
    },
    websocket: {
      open(ws) {
        socket = ws
        if (serving === "silent") return
        send({ type: "session.created", session: { model: "grok-voice-3.0", voice: "Ara" } })
        send({ type: "conversation.created" })
      },
      message(_ws, data) {
        const message = JSON.parse(String(data)) as Record<string, unknown>
        if (message.type === "input_audio_buffer.append") {
          const pcm = Buffer.from(String(message.audio), "base64")
          microphone += pcm.length
          options.audio?.(pcm)
          return
        }
        received.push(message)
        if (message.type === "session.update") {
          if (options.handshakeError) {
            send({ type: "error", error: { message: options.handshakeError } })
            return
          }
          const session = message.session as { voice: string }
          const voice = voices.has(session.voice.toLowerCase()) ? session.voice : "Ara"
          send({ type: "session.updated", session: { voice, audio: { output: { voice } } } })
        }
        if (message.type === "conversation.item.create")
          send({ type: "conversation.item.added", item: message.item as Record<string, unknown> })
        if (message.type === "conversation.item.truncate")
          send({ type: "conversation.item.truncated", item_id: message.item_id, audio_end_ms: message.audio_end_ms })
        for (const waiter of waiting.filter((item) => item.type === message.type && count(item.type) >= item.count)) {
          waiting.splice(waiting.indexOf(waiter), 1)
          waiter.resolve(message)
        }
      },
      close(ws) {
        // A new connection may already have taken its place.
        if (socket === ws) socket = undefined
      },
    },
  })
  const baseURL = `http://127.0.0.1:${server.port}/v1`
  return {
    baseURL,
    url: `ws://127.0.0.1:${server.port}/v1/realtime?model=grok-voice-latest`,
    received,
    spoken,
    abandoned: () => abandoned,
    endless: () => void (unending = true),
    authorizations,
    emit: send,
    said(text) {
      const id = `turn_${++turns}`
      const type = "conversation.item.input_audio_transcription"
      send({ type: "input_audio_buffer.speech_started", item_id: id, audio_start_ms: Math.round(microphone / 48) })
      send({ type: `${type}.completed`, item_id: id, transcript: text.slice(0, 2), status: "in_progress" })
      send({ type: "input_audio_buffer.speech_stopped", item_id: id })
      send({ type: "input_audio_buffer.committed", item_id: id })
      send({ type: `${type}.completed`, item_id: id, transcript: text })
      return id
    },
    reply(text, seconds = 1) {
      const id = `resp_${++responses}`
      send({ type: "response.created", response: { id, status: "in_progress" } })
      send({ type: "response.output_audio_transcript.delta", response_id: id, item_id: id, delta: text })
      send({
        type: "response.output_audio.delta",
        response_id: id,
        item_id: id,
        delta: Buffer.alloc(Math.round(seconds * 48_000), 1).toString("base64"),
      })
      send({ type: "response.output_audio_transcript.done", response_id: id, item_id: id, transcript: text })
      send({ type: "response.done", response: { id, status: "completed" } })
      return id
    },
    microphone: () => microphone,
    drop(code = 1011, reason = "upstream failure") {
      socket?.close(code, reason)
    },
    next(connection) {
      serving = connection
    },
    stop: () => void server.stop(true),
    until(type, wanted = 1) {
      const existing = received.filter((message) => message.type === type)
      if (existing.length >= wanted) return Promise.resolve(existing[wanted - 1])
      return new Promise((resolve) => waiting.push({ type, count: wanted, resolve }))
    },
  }
}

/** Polls until `check` passes, for effects that cross a socket. */
export async function eventually(check: () => boolean, what = "condition", timeout = 3_000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(5)
  }
}

/** A port nothing listens on. */
export function closedPort() {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = server.port
  void server.stop(true)
  return port
}

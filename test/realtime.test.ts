import { afterEach, describe, expect, test } from "bun:test"

import {
  ConnectError,
  connectGrok,
  parseEvent,
  realtimeURL,
  redact,
  sessionUpdate,
  type GrokEvent,
} from "../src/server/realtime"
import { closedPort, eventually, mockGrok, type MockGrok } from "./support/grok"

const parse = (event: Record<string, unknown>) => parseEvent(JSON.stringify(event))
const added = (item: Record<string, unknown>) =>
  parse({ type: "conversation.item.added", previous_item_id: null, item })
const failure = (attempt: Promise<unknown>) =>
  attempt.then(
    () => {
      throw new Error("connected")
    },
    (error: unknown) => error as ConnectError,
  )

describe("event parsing", () => {
  // Shapes recorded from the service on 2026-12-24.
  test("session events report the voice in use", () => {
    expect(parse({ type: "session.created", session: { voice: "Ara" } })).toEqual({ kind: "session.created" })
    expect(
      parse({ type: "session.updated", session: { voice: "claudia", audio: { output: { voice: "claudia" } } } }),
    ).toEqual({ kind: "session.updated", voice: "claudia" })
    expect(parse({ type: "session.updated", session: { audio: { output: { voice: "Ara" } } } })).toEqual({
      kind: "session.updated",
      voice: "Ara",
    })
  })

  test("voice activity", () => {
    expect(parse({ type: "input_audio_buffer.speech_started", item_id: "u1", audio_start_ms: 800 })).toEqual({
      kind: "speech-started",
      itemID: "u1",
      audioStartMs: 800,
    })
    expect(parse({ type: "input_audio_buffer.speech_stopped", item_id: "u1", audio_end_ms: 7280 })).toEqual({
      kind: "speech-stopped",
      itemID: "u1",
      audioEndMs: 7280,
    })
    expect(parse({ type: "input_audio_buffer.speech_started" })).toEqual({ kind: "speech-started" })
  })

  test("the user's words: partial while speaking, final once committed", () => {
    const type = "conversation.item.input_audio_transcription"
    expect(
      parse({ type: `${type}.updated`, item_id: "u1", transcript: "帮我在项目里创建一...", content_index: 0 }),
    ).toEqual({
      kind: "user-partial",
      itemID: "u1",
      text: "帮我在项目里创建一...",
    })
    // Each partial is repeated as a completed event that is still in progress.
    expect(parse({ type: `${type}.completed`, item_id: "u1", transcript: "帮我在", status: "in_progress" })).toEqual({
      kind: "other",
      type: `${type}.completed`,
    })
    expect(parse({ type: `${type}.completed`, item_id: "u1", transcript: "帮我创建 hello.txt。" })).toEqual({
      kind: "user-transcript",
      itemID: "u1",
      text: "帮我创建 hello.txt。",
    })
  })

  test("a reply: created, audio, text, done", () => {
    expect(parse({ type: "response.created", response: { id: "r1", status: "in_progress" } })).toEqual({
      kind: "response-created",
      responseID: "r1",
    })
    expect(
      parse({ type: "response.output_audio.delta", response_id: "r1", item_id: "r1", delta: "AAAA", rid: "x" }),
    ).toEqual({ kind: "audio", responseID: "r1", itemID: "r1", audio: "AAAA" })
    expect(
      parse({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "r1", delta: "好的，" }),
    ).toEqual({ kind: "assistant-delta", responseID: "r1", itemID: "r1", text: "好的，" })
    expect(
      parse({ type: "response.output_audio_transcript.done", response_id: "r1", item_id: "r1", transcript: "好的。" }),
    ).toEqual({ kind: "assistant-done", itemID: "r1", text: "好的。" })
    expect(
      parse({
        type: "response.done",
        response_id: "r1",
        response: { id: "r1", status: "completed", status_details: null },
      }),
    ).toEqual({ kind: "response-done", responseID: "r1", status: "completed", detail: undefined })
    expect(
      parse({
        type: "response.done",
        response: { id: "r2", status: "failed", status_details: { type: "failed", error: { message: "overloaded" } } },
      }),
    ).toEqual({ kind: "response-done", responseID: "r2", status: "failed", detail: "overloaded" })
    expect(
      parse({
        type: "response.done",
        response: { id: "r3", status: "cancelled", status_details: { reason: "turn_detected" } },
      }),
    ).toEqual({ kind: "response-done", responseID: "r3", status: "cancelled", detail: "turn_detected" })
  })

  test("a function call", () => {
    expect(
      parse({
        type: "response.function_call_arguments.done",
        response_id: "r1",
        item_id: "r1-call-c1",
        call_id: "c1",
        name: "main_send",
        arguments: '{"text":"创建 hello.txt"}',
      }),
    ).toEqual({
      kind: "tool-call",
      responseID: "r1",
      callID: "c1",
      name: "main_send",
      arguments: '{"text":"创建 hello.txt"}',
    })
    expect(parse({ type: "response.function_call_arguments.done", name: "main_send" })).toEqual({
      kind: "other",
      type: "response.function_call_arguments.done",
    })
  })

  test("items Grok confirms, and which of them are typed messages", () => {
    expect(added({ id: "out_1", type: "function_call_output", call_id: "c1", output: "ok" })).toEqual({
      kind: "item-added",
      itemID: "out_1",
      typed: false,
    })
    expect(
      added({
        id: "x",
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "[coding session] done" }],
      }),
    ).toEqual({ kind: "item-added", itemID: "x", typed: true })
    expect(
      added({ id: "u1", type: "message", role: "user", content: [{ type: "input_audio", transcript: "" }] }),
    ).toEqual({
      kind: "item-added",
      itemID: "u1",
      typed: false,
    })
    expect(added({ id: "r1", type: "message", role: "assistant", content: [] })).toEqual({
      kind: "item-added",
      itemID: "r1",
      typed: false,
    })
  })

  test("a truncation carries the text that remains", () => {
    expect(
      parse({
        type: "conversation.item.truncated",
        item_id: "r1",
        content_index: 0,
        audio_end_ms: 3067,
        transcript: "任务已经发送。",
      }),
    ).toEqual({ kind: "truncated", itemID: "r1", text: "任务已经发送。" })
  })

  test("errors in every shape seen", () => {
    expect(parse({ type: "error", error: { message: "bad request" } })).toEqual({
      kind: "error",
      message: "bad request",
    })
    expect(parse({ type: "error", message: "bad" })).toEqual({ kind: "error", message: "bad" })
    expect(parse({ type: "error", error: "bad" })).toEqual({ kind: "error", message: "bad" })
    expect(parse({ type: "error" })).toEqual({ kind: "error", message: "Grok reported an error" })
  })

  test("everything else is passed over, and junk is ignored", () => {
    expect(parse({ type: "ping", timestamp: 1 })).toEqual({ kind: "other", type: "ping" })
    expect(parse({ type: "response.output_audio.delta" })).toEqual({
      kind: "other",
      type: "response.output_audio.delta",
    })
    expect(parseEvent("not json")).toBeUndefined()
    expect(parseEvent("[1]")).toBeUndefined()
    expect(parseEvent('{"no":"type"}')).toBeUndefined()
  })
})

describe("wire format", () => {
  test("the realtime address follows the base URL", () => {
    expect(realtimeURL("https://gateway.example.com:8443/v1", "grok-voice-latest")).toBe(
      "wss://gateway.example.com:8443/v1/realtime?model=grok-voice-latest",
    )
    expect(realtimeURL("http://127.0.0.1:8080/v1/", "m")).toBe("ws://127.0.0.1:8080/v1/realtime?model=m")
  })

  test("the session asks for 24 kHz PCM both ways, server turn detection and live transcription", () => {
    const tools = [{ type: "function", name: "main_send" }]
    expect(sessionUpdate({ voice: "claudia", instructions: "Be brief.", tools })).toEqual({
      type: "session.update",
      session: {
        voice: "claudia",
        instructions: "Be brief.",
        turn_detection: { type: "server_vad" },
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24_000 },
            transcription: {
              model: "grok-transcribe",
              // Names the transcription gets wrong without help, and no word of any one user's.
              keyterms: ["OpenCode", "Grok", "会话", "插件"],
            },
          },
          output: { format: { type: "audio/pcm", rate: 24_000 } },
        },
        tools,
      },
    })
  })

  test("a key is removed from text wherever it appears", () => {
    expect(redact("Bearer sk-secret was refused; sk-secret is invalid", "sk-secret")).toBe(
      "Bearer [redacted] was refused; [redacted] is invalid",
    )
    expect(redact("nothing here", "")).toBe("nothing here")
  })
})

describe("connecting", () => {
  let grok: MockGrok | undefined
  afterEach(() => {
    grok?.stop()
    grok = undefined
  })
  const session = { voice: "claudia", instructions: "Be brief.", tools: [] }

  test("the session is configured with the requested voice before the call starts", async () => {
    grok = mockGrok()
    const upstream = await connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" })
    expect(upstream.voice).toBe("claudia")
    expect(upstream.notice).toBeUndefined()
    expect(grok.authorizations).toEqual(["Bearer test-key"])
    expect(grok.received.map((message) => message.type)).toEqual(["session.update"])
    upstream.close()
  })

  test("a voice Grok does not offer falls back, with a notice", async () => {
    grok = mockGrok({ voices: ["eve", "ara"] })
    const upstream = await connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" })
    expect(upstream.voice).toBe("eve")
    expect(upstream.notice).toBe('The voice "claudia" is not available; using "eve".')
    expect(grok.received.map((message) => (message.session as { voice: string }).voice)).toEqual(["claudia", "eve"])
    upstream.close()
  })

  test("when the fallback is missing too, the call uses what Grok chose and says so", async () => {
    grok = mockGrok({ voices: ["ara"] })
    const upstream = await connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" })
    expect(upstream.voice).toBe("Ara")
    expect(upstream.notice).toBe('The voice "claudia" is not available; Grok is using "Ara".')
    upstream.close()
  })

  test("events and microphone audio flow once connected", async () => {
    grok = mockGrok()
    const upstream = await connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" })
    const events: GrokEvent[] = []
    upstream.listen({ event: (event) => events.push(event), closed: () => {} })
    upstream.audio(new Uint8Array(960))
    upstream.send({ type: "response.create" })
    await grok.until("response.create")
    expect(grok.microphone()).toBe(960)
    grok.emit({ type: "input_audio_buffer.speech_started" })
    await eventually(() => events.some((event) => event.kind === "speech-started"))
    upstream.close()
  })

  test("no string Grok sends reaches the plugin with a key in it", async () => {
    grok = mockGrok({ keys: ["sk-live-key"] })
    const upstream = await connectGrok({
      url: grok.url,
      key: "sk-live-key",
      secrets: ["sk-live-key", "sk-other-key"],
      session,
      fallbackVoice: "eve",
    })
    const events: GrokEvent[] = []
    upstream.listen({ event: (event) => events.push(event), closed: () => {} })
    const leak = "Bearer sk-live-key and sk-other-key"
    grok.emit({ type: "response.created", response: { id: `r ${leak}` } })
    grok.emit({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "i1", delta: leak })
    grok.emit({ type: "response.output_audio_transcript.done", item_id: "i1", transcript: leak })
    grok.emit({ type: "conversation.item.input_audio_transcription.updated", item_id: "u1", transcript: leak })
    grok.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: leak })
    grok.emit({
      type: "response.function_call_arguments.done",
      response_id: "r1",
      call_id: `c ${leak}`,
      name: `main_send ${leak}`,
      arguments: JSON.stringify({ text: leak }),
    })
    grok.emit({ type: "conversation.item.truncated", item_id: "i1", transcript: leak })
    grok.emit({
      type: "response.done",
      response: { id: "r1", status: "failed", status_details: { error: { message: `quota for ${leak}` } } },
    })
    grok.emit({ type: "error", error: { message: leak } })
    grok.emit({ type: `unknown.${leak}` })
    await eventually(() => events.length === 10)
    const seen = JSON.stringify(events)
    expect(seen).not.toContain("sk-live-key")
    expect(seen).not.toContain("sk-other-key")
    expect(events.at(-3)).toEqual({
      kind: "response-done",
      responseID: "r1",
      status: "failed",
      detail: "quota for Bearer [redacted] and [redacted]",
    })
    upstream.close()
  })

  test("speech events carry their item and where the speech began", async () => {
    grok = mockGrok()
    const upstream = await connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" })
    const events: GrokEvent[] = []
    upstream.listen({ event: (event) => events.push(event), closed: () => {} })
    grok.emit({ type: "input_audio_buffer.speech_started", item_id: "u1", audio_start_ms: 13_800 })
    grok.emit({ type: "input_audio_buffer.speech_stopped", item_id: "u1", audio_end_ms: 14_600 })
    await eventually(() => events.length === 2)
    expect(events).toEqual([
      { kind: "speech-started", itemID: "u1", audioStartMs: 13_800 },
      { kind: "speech-stopped", itemID: "u1", audioEndMs: 14_600 },
    ])
    upstream.close()
  })

  test("a wrong key fails at once with a clear message that does not contain it", async () => {
    grok = mockGrok()
    const started = Date.now()
    const error = await failure(connectGrok({ url: grok.url, key: "sk-wrong-key", session, fallbackVoice: "eve" }))
    expect(error).toBeInstanceOf(ConnectError)
    expect(error.message).toBe("Grok rejected the key or sign-in (401): Invalid API key [redacted]")
    expect(error.refused).toBe(true)
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  test("a key whose group has no voice is refused, so another key can be tried", async () => {
    grok = mockGrok({ unsupported: ["sk-chat-only"] })
    const error = await failure(connectGrok({ url: grok.url, key: "sk-chat-only", session, fallbackVoice: "eve" }))
    expect(error.message).toBe("Grok refused the call (404): Realtime API is not supported for this platform")
    expect(error.refused).toBe(true)
  })

  test("says that the gateway paused Grok when it has no account left", async () => {
    grok = mockGrok({ paused: ["test-key"] })
    const error = await failure(connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" }))
    expect(error.message).toBe(
      "The gateway has no Grok account free. Either the Grok quota is used up, or a failed connection has paused it for two minutes (No available Grok accounts)",
    )
    expect(error.refused).toBe(false)
    expect(error.exhausted).toBe(true)
  })

  test("tells a quota that is used up from a key that is turned away", async () => {
    grok = mockGrok({ handshakeError: "Your team has run out of credits" })
    expect(await failure(connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" }))).toMatchObject(
      {
        exhausted: true,
      },
    )
    expect(await failure(connectGrok({ url: grok.url, key: "wrong", session, fallbackVoice: "eve" }))).toMatchObject({
      refused: true,
      exhausted: false,
    })
  })

  test("an unreachable gateway is reported as such", async () => {
    const port = closedPort()
    const error = await failure(
      connectGrok({
        url: `ws://127.0.0.1:${port}/v1/realtime?model=m`,
        key: "sk-secret-key",
        session,
        fallbackVoice: "eve",
      }),
    )
    expect(error.message).toStartWith(`Cannot reach Grok at 127.0.0.1:${port}: `)
    expect(error.message).not.toContain("sk-secret-key")
    expect(error.refused).toBe(false)
  })

  test("an error during setup ends the attempt at once, redacted", async () => {
    grok = mockGrok({ keys: ["sk-secret-key"], handshakeError: "quota exhausted for sk-secret-key" })
    const started = Date.now()
    const error = await failure(connectGrok({ url: grok.url, key: "sk-secret-key", session, fallbackVoice: "eve" }))
    expect(error.message).toBe("Grok refused the call: quota exhausted for [redacted]")
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  test("cancelling while connecting gives up", async () => {
    grok = mockGrok({ voices: [] })
    const abort = new AbortController()
    const attempt = failure(
      connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "claudia", signal: abort.signal }),
    )
    abort.abort()
    expect((await attempt).message).toBe("The call was cancelled")
  })

  test("the connection closing mid-call is reported once, with the reason redacted", async () => {
    grok = mockGrok({ keys: ["sk-secret-key"] })
    const upstream = await connectGrok({ url: grok.url, key: "sk-secret-key", session, fallbackVoice: "eve" })
    const closed: string[] = []
    const events: GrokEvent[] = []
    upstream.listen({ event: (event) => events.push(event), closed: (reason) => closed.push(reason) })
    grok.emit({ type: "error", error: { message: "rate limited: sk-secret-key" } })
    grok.drop(1011, "account sk-secret-key failed")
    await eventually(() => closed.length > 0)
    expect(closed).toEqual(["account [redacted] failed (1011)"])
    expect(events).toEqual([{ kind: "error", message: "rate limited: [redacted]" }])
  })

  test("a close before anyone listens is delivered when they do, and our own close is silent", async () => {
    grok = mockGrok()
    const dropped = await connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" })
    grok.drop()
    await Bun.sleep(50)
    const closed: string[] = []
    dropped.listen({ event: () => {}, closed: (reason) => closed.push(reason) })
    expect(closed).toEqual(["upstream failure (1011)"])

    const ours = await connectGrok({ url: grok.url, key: "test-key", session, fallbackVoice: "eve" })
    const silent: string[] = []
    ours.listen({ event: () => {}, closed: (reason) => silent.push(reason) })
    ours.close()
    await Bun.sleep(50)
    expect(silent).toEqual([])
  })
})

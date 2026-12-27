import { afterEach, describe, expect, test } from "bun:test"

import { elevenLabsSpeaker, type ElevenLabsVoice } from "../src/server/elevenlabs"
import { speakerOf } from "../src/server/kinds"
import { speakWith, type Speaker } from "../src/server/speak"
import { playEntry, testEntry } from "../src/server/trial"
import { SpeechEntry, filled } from "../src/shared/entries"

const cleanups: (() => unknown)[] = []
afterEach(() => cleanups.splice(0).forEach((each) => each()))

const signal = new AbortController().signal

type Answer = { status: number; body: unknown }
interface Stand {
  voice?: Answer
  subscription?: Answer
  speech?: Answer
}

const answer = (given: Answer) => Response.json(given.body, { status: given.status })

/** A stand-in for ElevenLabs: no request of these tests leaves this computer. */
function standIn(answers: Stand = {}) {
  const asked: { method: string; path: string; key: string | null; body?: unknown }[] = []
  const running = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname, search } = new URL(request.url)
      const entry: (typeof asked)[number] = {
        method: request.method,
        path: pathname + search,
        key: request.headers.get("xi-api-key"),
      }
      asked.push(entry)
      if (pathname === "/v1/user/subscription")
        return answer(answers.subscription ?? { status: 200, body: { character_count: 10, character_limit: 100 } })
      if (pathname.startsWith("/v1/voices/")) return answer(answers.voice ?? { status: 200, body: { voice_id: "v1" } })
      entry.body = await request.json()
      if (answers.speech) return answer(answers.speech)
      // Two pieces that split a sample.
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]))
            await Bun.sleep(5)
            controller.enqueue(new Uint8Array([4, 5, 6]))
            controller.close()
          },
        }),
      )
    },
  })
  cleanups.push(() => running.stop(true))
  return { url: `http://127.0.0.1:${running.port}`, asked }
}

const speaker = (url: string, more: Partial<ElevenLabsVoice> = {}) =>
  elevenLabsSpeaker("ElevenLabs", { url, voice: "v1", key: async () => "sk_secret", ...more })

async function sound(of: Speaker) {
  const bytes: number[] = []
  for await (const piece of of.speak("你好。", { signal })) {
    expect(piece.length % 2).toBe(0)
    bytes.push(...piece)
  }
  return bytes
}

const failure = (detail: Record<string, string>, status: number): Answer => ({ status, body: { detail } })

/** An account at its limit, which may go over it by `more`. */
const spent = (more: number) => ({
  subscription: { status: 200, body: { character_count: 9, character_limit: 9, max_credit_limit_extension: more } },
})

const written = (speed: unknown) => SpeechEntry.safeParse({ kind: "elevenlabs", voice: "v1", speed })

describe("ElevenLabs", () => {
  test("streams 24 kHz PCM from the voice, with the fast model unless another is named", async () => {
    const { url, asked } = standIn()
    expect(await sound(speaker(url))).toEqual([1, 2, 3, 4, 5, 6])
    await sound(speaker(url, { model: "eleven_v4", speed: "1.1" }))
    expect(asked[0]).toEqual({
      method: "POST",
      path: "/v1/text-to-speech/v1/stream?output_format=pcm_24000",
      key: "sk_secret",
      body: { text: "你好。", model_id: "eleven_flash_v2_5" },
    })
    expect(asked[1]?.body).toEqual({
      text: "你好。",
      model_id: "eleven_v4",
      voice_settings: { speed: 1.1 },
    })
  })

  test("asks once, and only by reading, whether it can speak", async () => {
    const { url, asked } = standIn()
    const one = speaker(url)
    await one.prepare(signal)
    await one.prepare(signal)
    expect(asked.map((each) => [each.method, each.path]).toSorted()).toEqual([
      ["GET", "/v1/user/subscription"],
      ["GET", "/v1/voices/v1"],
    ])
  })

  test.each([
    ["its quota is used up", { speech: failure({ status: "quota_exceeded", message: "sk_secret" }, 401) }],
    ["its quota is used up", { speech: failure({ type: "payment_required", code: "insufficient_credits" }, 402) }],
    ["it refused the key (401)", { speech: failure({ status: "invalid_api_key", message: "sk_secret" }, 401) }],
    ["it does not know this voice", { speech: failure({ status: "voice_not_found" }, 400) }],
  ])("says that %s", async (reason, answers) => {
    const { url } = standIn(answers)
    expect(await sound(speaker(url)).catch((cause: Error) => cause.message)).toBe(reason)
  })

  test("is not ready with no credits left, unless the account may go over", async () => {
    await expect(speaker(standIn(spent(0)).url).prepare(signal)).rejects.toThrow("quota is used up")
    await speaker(standIn(spent(500)).url).prepare(signal)
  })

  test("lets a key that may only speak be tried, but says in a check that it could not look", async () => {
    const narrow = failure({ status: "missing_permissions", code: "unauthorized" }, 401)
    const one = speaker(standIn({ voice: narrow, subscription: narrow }).url)
    await one.prepare(signal)
    await expect(one.check!(signal)).rejects.toThrow("not permitted")
  })

  test("is left for the next in the list when it turns a text away", async () => {
    const { url } = standIn({ speech: failure({ status: "quota_exceeded" }, 401) })
    const next: Speaker = {
      name: "Qinche",
      prepare: async () => {},
      async *speak() {
        yield new Uint8Array([7, 8])
      },
      close() {},
    }
    const list = [speaker(url), next]
    const took: string[] = []
    const heard: number[] = []
    for await (const piece of speakWith(list, "你好。", {
      signal,
      call: signal,
      took: (by, why) => took.push(by.name, why),
    }))
      heard.push(...piece)
    expect(heard).toEqual([7, 8])
    expect(took).toEqual(["Qinche", "ElevenLabs: its quota is used up"])
    expect(list.map((each) => each.name)).toEqual(["Qinche", "ElevenLabs"])
  })

  test("is tested without saying anything, and played by saying the sentence", async () => {
    const { url, asked } = standIn()
    const ctx = {} as never
    process.env.ELEVENLABS_TEST_KEY = "sk_secret"
    cleanups.push(() => delete process.env.ELEVENLABS_TEST_KEY)
    const value = { kind: "elevenlabs", voice: "v1", url, keyEnv: "ELEVENLABS_TEST_KEY" }
    const lists = { engines: [], recognition: [], speech: [] }
    expect(await testEntry(ctx, "loudness", lists, { list: "speech", value })).toMatchObject({ ready: true })
    expect(asked.some((each) => each.method === "POST")).toBe(false)
    expect(await playEntry(ctx, value, async () => {})).toMatchObject({ ready: true })
    expect(asked.filter((each) => each.method === "POST")).toHaveLength(1)
  })

  test("takes its key from the active ElevenLabs connection when the entry names none", async () => {
    const { url, asked } = standIn()
    const integrations: string[] = []
    const ctx = {
      integration: {
        get: async () => ({ data: { connections: [] } }),
        connection: {
          active: async (integration: string) => (integrations.push(integration), {}),
          resolve: async () => ({ type: "key", key: "sk_connected" }),
        },
      },
    } as never
    const [entry] = filled({ engines: [], recognition: [], speech: [{ kind: "elevenlabs", voice: "v1", url }] }).speech
    await sound(speakerOf(ctx, entry))
    expect(integrations).toEqual(["elevenlabs"])
    expect(asked[0]?.key).toBe("sk_connected")
  })

  test("does not take its key to another server it is sent to", async () => {
    const other = standIn()
    const running = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.redirect(`${other.url}/v1/voices/v1`, 307),
    })
    cleanups.push(() => running.stop(true))
    await expect(sound(speaker(`http://127.0.0.1:${running.port}`))).rejects.toThrow("redirected")
    expect(other.asked).toHaveLength(0)
  })

  test("keeps the speed as text, within what the service takes", () => {
    expect(written(0.9).data).toMatchObject({ speed: "0.9" })
    expect(written("2").success).toBe(false)
    expect(written(undefined).success).toBe(true)
  })
})

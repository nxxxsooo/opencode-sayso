import { afterEach, describe, expect, test } from "bun:test"

import { openaiRecognizer } from "../src/server/openai"
import { remoteSpeaker } from "../src/server/tts-service"

const servers: { stop(force: boolean): unknown }[] = []
afterEach(() => {
  for (const server of servers.splice(0)) void server.stop(true)
})

function serve(fetch: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })
  servers.push(server)
  return `http://127.0.0.1:${server.port}`
}

const KEY = "sk-own-server-0123456789"
const audio = new Uint8Array(44)
const hear = (url: string) =>
  openaiRecognizer("Mine", { url: `${url}/v1`, model: "m", key: async () => KEY }).recognize(audio, {
    language: "auto",
    signal: AbortSignal.timeout(2_000),
  })

describe("an OpenAI-compatible server", () => {
  test("is believed when it hears thanks, which only whisper invents", async () => {
    expect(await hear(serve(() => Response.json({ text: "Thank you." })))).toBe("Thank you.")
  })

  test("is followed to another path of its own, with the key", async () => {
    const seen: (string | null)[] = []
    const url = serve((request) => {
      if (!new URL(request.url).pathname.startsWith("/moved"))
        return new Response(null, { status: 307, headers: { location: "/moved" } })
      seen.push(request.headers.get("authorization"))
      return Response.json({ text: "好的" })
    })
    expect(await hear(url)).toBe("好的")
    expect(seen).toEqual([`Bearer ${KEY}`])
  })

  test("is not followed to another origin", async () => {
    let asked = 0
    const other = serve(() => (asked++, Response.json({ text: "好的" })))
    const url = serve(() => new Response(null, { status: 307, headers: { location: `${other}/v1` } }))
    await expect(hear(url)).rejects.toThrow("redirected")
    expect(asked).toBe(0)
  })

  test("cannot put the key into what is shown or logged", async () => {
    expect(await hear(serve(() => Response.json({ text: `key ${KEY}` })))).toBe("key [redacted]")
  })
})

describe("a speech service that asks for a token", () => {
  test("is given the one its entry names", async () => {
    const seen: (string | null)[] = []
    const url = serve((request) => {
      if (new URL(request.url).pathname === "/health") return Response.json({ ready: true })
      seen.push(request.headers.get("authorization"))
      return new Response(new Uint8Array(4_800))
    })
    const speaker = remoteSpeaker("Mine", url, async () => KEY)
    const signal = AbortSignal.timeout(2_000)
    await speaker.prepare(signal)
    for await (const _ of speaker.speak("好的。", { signal })) break
    expect(seen).toEqual([`Bearer ${KEY}`])
  })
})

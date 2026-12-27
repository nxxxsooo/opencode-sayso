import { afterEach, describe, expect, test } from "bun:test"

import { remoteSpeaker } from "../src/server/tts-service"
import { SpeechEntry } from "../src/shared/entries"

const cleanups: (() => unknown)[] = []
afterEach(() => cleanups.splice(0).forEach((each) => each()))

const signal = new AbortController().signal

/** A stand-in for the speech service, with these voices, or one that lists none. */
function standIn(voices?: string[]) {
  const asked: unknown[] = []
  const running = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/health") return Response.json({ ready: true, voices })
      asked.push(await request.json())
      return new Response(new Uint8Array([1, 2]))
    },
  })
  cleanups.push(() => running.stop(true))
  return { url: `http://127.0.0.1:${running.port}`, asked }
}

describe("a voice of the speech service", () => {
  test("is named in the entry and asked for by name", async () => {
    expect(SpeechEntry.safeParse({ kind: "remote", url: "http://x", voice: "nova" }).success).toBe(true)
    const { url, asked } = standIn(["aria", "nova"])
    const speaker = remoteSpeaker("Mine", url, undefined, "nova")
    await speaker.prepare(signal)
    for await (const piece of speaker.speak("好。", { signal })) expect(piece.length).toBe(2)
    expect(asked).toEqual([{ text: "好。", language: "auto", voice: "nova" }])
  })

  test.each([[["aria"]], [undefined]])("is not replaced by another when the service has %p", async (voices) => {
    const speaker = remoteSpeaker("Mine", standIn(voices).url, undefined, "nova")
    await expect(speaker.prepare(signal)).rejects.toThrow("does not know this voice")
  })

  test("may be left to the service", async () => {
    const { url, asked } = standIn()
    const speaker = remoteSpeaker("Mine", url)
    await speaker.prepare(signal)
    for await (const piece of speaker.speak("Hi.", { signal })) expect(piece.length).toBe(2)
    expect(asked).toEqual([{ text: "Hi.", language: "auto" }])
  })
})

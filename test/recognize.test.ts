import { describe, expect, test } from "bun:test"

import { connectLocal } from "../src/server/local"
import { openaiRecognizer } from "../src/server/openai"
import type { GrokEvent } from "../src/server/realtime"
import { recognize, usable, type Recognizer } from "../src/server/recognize"
import { eventually } from "./support/grok"
import { fakeLocal, quiet, sound } from "./support/local"

/** A recognizer that does what it is told. */
function fake(name: string, does: "works" | "fails" | "hangs" | "missing") {
  const asked: string[] = []
  const recognizer: Recognizer = {
    name,
    check: async () => {
      if (does === "missing") throw new Error("not installed")
    },
    recognize: (_wav, { language }) => {
      asked.push(language)
      // It does not listen to the signal: the time it is given must end all the same.
      if (does === "hangs") return new Promise<string>(() => {})
      if (does === "works") return Promise.resolve(`heard by ${name}`)
      return Promise.reject(new Error(does === "missing" ? "not installed" : "it crashed"))
    },
  }
  return { ...recognizer, asked }
}

const ask = (recognizers: Recognizer[], log?: (entry: Record<string, unknown>) => void) =>
  recognize(recognizers, new Uint8Array(44), {
    language: "auto",
    signal: new AbortController().signal,
    budget: 200,
    log,
  })

describe("recognizers in order", () => {
  test("the first that works is the only one asked", async () => {
    const second = fake("whisper", "works")
    expect(await ask([fake("hex", "works"), second])).toBe("heard by hex")
    expect(second.asked).toEqual([])
  })

  for (const does of ["fails", "missing", "hangs"] as const) {
    test(`the next stands in for one that ${does === "missing" ? "is not installed" : does}`, async () => {
      const log: Record<string, unknown>[] = []
      expect(await ask([fake("hex", does), fake("whisper", "works")], (entry) => log.push(entry))).toBe(
        "heard by whisper",
      )
      expect(log.map((entry) => entry.type)).toEqual(["asr-failed", "asr"])
    })
  }

  test("when all fail, every reason is given", async () => {
    await expect(ask([fake("hex", "missing"), fake("whisper", "fails")])).rejects.toThrow(
      "hex: not installed; whisper: it crashed",
    )
  })

  test("each is asked once more when all have failed, and no reason is given twice", async () => {
    const first = fake("hex", "fails")
    const second = fake("whisper", "fails")
    await expect(ask([first, second])).rejects.toThrow(/^hex: it crashed; whisper: it crashed$/)
    expect([first.asked.length, second.asked.length]).toEqual([2, 2])
  })

  test("one that can be used is enough to start a call", async () => {
    const { signal } = new AbortController()
    await usable([fake("hex", "missing"), fake("whisper", "works")], signal)
    await expect(usable([fake("hex", "missing")], signal)).rejects.toThrow("hex: not installed")
  })

  test("the local voice takes the words from whichever of them has them", async () => {
    const local = fakeLocal()
    const events: GrokEvent[] = []
    const up = await connectLocal({
      config: { ...local.config, recognizers: () => [fake("hex", "fails"), fake("whisper", "works")] },
      silence: 300,
      settings: { language: "zh" },
    })
    try {
      up.listen({ event: (event) => events.push(event), closed: () => {} })
      up.audio(sound(400))
      up.audio(quiet(400))
      await eventually(() => events.some((event) => event.kind === "user-transcript"), "the words")
      expect(events.at(-1)).toMatchObject({ kind: "user-transcript", text: "heard by whisper" })
    } finally {
      up.close()
      local.stop()
    }
  })
})

describe("a key a server writes back", () => {
  const KEY = "sk-test-0123456789"
  /** What a recognizer makes of this body. */
  async function heard(body: string) {
    const server = Bun.serve({ port: 0, fetch: () => new Response(body) })
    try {
      return await openaiRecognizer("Remote", {
        url: `http://127.0.0.1:${server.port}/v1`,
        model: "whisper-1",
        key: async () => KEY,
      }).recognize(new Uint8Array(44), { language: "auto", signal: new AbortController().signal })
    } finally {
      await server.stop(true)
    }
  }

  test("is taken out after the answer is read, however it was written there", async () => {
    const escaped = [...KEY].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")
    expect(await heard(`{"text":"said ${escaped}"}`)).toBe("said [redacted]")
  })

  test("is not in the error for an answer that cannot be read", async () => {
    const failure = await heard(`${KEY} is not allowed`).catch((cause: Error) => cause.message)
    expect(failure).toBe("it sent something that is not JSON")
  })
})

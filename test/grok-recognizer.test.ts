import { afterEach, describe, expect, test } from "bun:test"

import { grokRecognizer } from "../src/server/grok-speech"
import { localConfig } from "../src/server/kinds"
import { connectLocal, type LocalConfig } from "../src/server/local"
import type { GrokEvent } from "../src/server/realtime"
import type { Recognizer } from "../src/server/recognize"
import { filled, DEFAULT_LISTS, chosen } from "../src/shared/entries"
import { quiet, sound } from "./support/local"

const stops: (() => void)[] = []
afterEach(() => stops.splice(0).forEach((stop) => stop()))

/** xAI's speech-to-text, as far as it is used. */
function service() {
  const asked: { form: [string, string][]; key: string | null }[] = []
  /** `once`: a gateway that takes no field twice. `voiceless`: a key whose group has no voice service. */
  const state = { status: 200, text: "跑一下测试", once: false, voiceless: "" }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/stt") return new Response("no", { status: 404 })
      const form = [...(await request.formData())].map(
        ([name, value]) => [name, typeof value === "string" ? value : "(file)"] as [string, string],
      )
      asked.push({ form, key: request.headers.get("authorization") })
      if (state.once && form.filter(([name]) => name === "keyterm").length > 1)
        return Response.json({ error: 'Request body declares field "keyterm" more than once' }, { status: 400 })
      if (request.headers.get("authorization") === `Bearer ${state.voiceless}`)
        return Response.json({ error: "Voice API is not supported for this platform" }, { status: 404 })
      if (state.status !== 200) return Response.json({ error: "out of quota for key secret-key" }, state)
      return Response.json({ text: state.text })
    },
  })
  stops.push(() => void server.stop(true))
  return { asked, state, baseURL: `http://127.0.0.1:${server.port}/v1` }
}

const ctx = {
  integration: {
    connection: {
      active: async () => ({ type: "credential", label: "work" }),
      resolve: async () => ({ type: "key", key: "secret-key" }),
    },
    get: async () => ({ data: { connections: [] } }),
  },
} as never

const ask = (recognizer: Recognizer, language = "auto") =>
  recognizer.recognize(new Uint8Array(100), { language, signal: AbortSignal.timeout(2_000) })

describe("Grok as a recognizer", () => {
  test("sends the sentence with the key terms, the file last", async () => {
    const xai = service()
    const grok = grokRecognizer(ctx, "Grok", { baseURL: xai.baseURL }, ["Sub2API", "OpenCode"])
    await grok.check(AbortSignal.timeout(1_000))
    expect(xai.asked).toEqual([])
    expect(await ask(grok)).toBe("跑一下测试")
    expect(xai.asked[0].key).toBe("Bearer secret-key")
    const form = xai.asked[0].form
    expect(form.filter(([name]) => name === "keyterm").map(([, value]) => value)).toEqual(["Sub2API", "OpenCode"])
    expect(form.at(-1)![0]).toBe("file")
    expect(form.some(([name]) => name === "language")).toBe(false)
  })

  test("says which language it is when one is set", async () => {
    const xai = service()
    await ask(grokRecognizer(ctx, "Grok", { baseURL: xai.baseURL }), "zh")
    expect(xai.asked[0].form).toContainEqual(["language", "zh"])
    expect(xai.asked[0].form).toContainEqual(["format", "true"])
  })

  test("that was refused is not asked again for a while, and never shows the key", async () => {
    const xai = service()
    xai.state.status = 429
    const grok = grokRecognizer(ctx, "Grok", { baseURL: xai.baseURL })
    const why = await ask(grok).catch((cause: Error) => cause.message)
    expect(why).toContain("out of quota")
    expect(why).not.toContain("secret-key")
    await expect(ask(grok)).rejects.toThrow()
    expect(xai.asked.length).toBe(1)
  })

  test("says the status when it was refused with an answer that is only null", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(null, { status: 503 }) })
    stops.push(() => void server.stop(true))
    const grok = grokRecognizer(ctx, "Grok", { baseURL: `http://127.0.0.1:${server.port}/v1` })
    await expect(ask(grok)).rejects.toThrow("HTTP 503")
  })

  test("goes without key terms where a gateway takes no field twice, and remembers", async () => {
    const xai = service()
    xai.state.once = true
    const grok = grokRecognizer(ctx, "Grok", { baseURL: xai.baseURL }, ["Sub2API", "OpenCode"])
    expect(await ask(grok)).toBe("跑一下测试")
    expect(await ask(grok)).toBe("跑一下测试")
    expect(xai.asked.length).toBe(3)
    expect(xai.asked[2].form.some(([name]) => name === "keyterm")).toBe(false)
  })

  test("asks with the next key where one has no voice service", async () => {
    const xai = service()
    xai.state.voiceless = "secret-key"
    const two = {
      integration: {
        connection: {
          active: async () => ({ type: "credential", label: "first" }),
          resolve: async (of: { label: string }) => ({
            type: "key",
            key: of.label === "first" ? "secret-key" : "other-key",
          }),
        },
        get: async () => ({ data: { connections: [{ type: "credential", label: "second" }] } }),
      },
    } as never
    expect(await ask(grokRecognizer(two, "Grok", { baseURL: xai.baseURL }))).toBe("跑一下测试")
    expect(xai.asked.map((each) => each.key)).toEqual(["Bearer secret-key", "Bearer other-key"])
  })

  test("is listed, switched off: Hex is what listens until it is chosen", () => {
    const lists = filled(DEFAULT_LISTS)
    expect(lists.recognition.map((each) => each.kind)).toEqual(["hex", "grok"])
    expect(chosen(lists.recognition)!.kind).toBe("hex")
  })

  test("is stood in for by the other recognizers once chosen", () => {
    const lists = filled({ engines: [], recognition: [{ kind: "hex", enabled: false }, { kind: "grok" }], speech: [] })
    const config = localConfig(ctx, lists, "loudness")!
    expect(config.recognizers().map((each) => each.name)).toEqual(["Grok", "Hex"])
    config.close()
  })
})

/** A call that listens with a recognizer that sends audio away and one of this computer. */
async function listening(input: { onlyMine?: boolean; other?: boolean; score?: number }) {
  const heard = { away: 0, here: 0 }
  const state = { fails: false }
  const away: Recognizer = {
    name: "Grok",
    sends: true,
    check: async () => {},
    async recognize() {
      heard.away++
      if (state.fails) throw new Error("no quota")
      return "from away"
    },
  }
  const here: Recognizer = { name: "Hex", check: async () => {}, recognize: async () => (heard.here++, "from here") }
  const config: LocalConfig = { recognizers: () => [away, here], speakers: () => [], detector: "loudness" }
  const events: GrokEvent[] = []
  const up = await connectLocal({
    config,
    silence: 200,
    settings: { language: "auto" },
    judge: async () => ({
      seconds: 1,
      other: !!input.other,
      ...(input.score === undefined ? {} : { score: input.score }),
    }),
    onlyMine: () => !!input.onlyMine,
  })
  up.listen({ event: (event) => events.push(event), closed: () => {} })
  stops.push(() => up.close())
  const say = async () => {
    const pcm = Buffer.concat([sound(600), quiet(400)])
    for (let at = 0; at < pcm.length; at += 960) up.audio(pcm.subarray(at, at + 960))
    await Bun.sleep(60)
  }
  const words = () => events.flatMap((event) => (event.kind === "user-transcript" ? [event.text] : []))
  const told = () => events.flatMap((event) => (event.kind === "error" ? [event.message] : []))
  return { heard, state, say, words, told }
}

describe("audio that leaves this computer", () => {
  test("is what the chosen recognizer takes down", async () => {
    const call = await listening({})
    await call.say()
    expect(call.words()).toEqual(["from away"])
  })

  test("never holds another person's words when only the user's voice is taken", async () => {
    const call = await listening({ onlyMine: true, other: true, score: 0.1 })
    await call.say()
    expect(call.heard).toEqual({ away: 0, here: 1 })
  })

  test("holds nothing that could not be told to be theirs", async () => {
    const call = await listening({ onlyMine: true })
    await call.say()
    expect(call.heard).toEqual({ away: 0, here: 1 })
  })

  test("holds what was told to be theirs", async () => {
    const call = await listening({ onlyMine: true, score: 0.8 })
    await call.say()
    expect(call.heard).toEqual({ away: 1, here: 0 })
  })

  test("that fails loses no sentence, and it is said once", async () => {
    const call = await listening({})
    call.state.fails = true
    await call.say()
    call.state.fails = false
    await call.say()
    call.state.fails = true
    await call.say()
    expect(call.words()).toEqual(["from here", "from away", "from here"])
    expect(call.told()).toEqual(["Hex is taking speech down now."])
  })
})

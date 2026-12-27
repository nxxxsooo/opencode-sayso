/** Recognition and speech by a server that has OpenAI's audio endpoints. */
import { keyed } from "./http"
import { fromWav } from "./pcm"
import { redact } from "./realtime"
import type { Recognizer } from "./recognize"
import type { Speaker } from "./speak"

/** The key, when the server wants one. */
type Key = () => Promise<string | undefined>

export interface OpenAIServer {
  /** Its base, ending in `/v1`. */
  url: string
  model: string
  key: Key
}

const at = (url: string, path: string) => new URL(path, url.endsWith("/") ? url : `${url}/`)

/** A request to it, with the key where it wants one, and the key as it was sent. */
async function request(server: OpenAIServer, path: string, init: RequestInit, more: Record<string, string> = {}) {
  const key = await server.key()
  const headers = key ? { ...more, Authorization: `Bearer ${key}` } : more
  return { key, response: await keyed(at(server.url, path), { ...init, headers }) }
}

/** Why it was turned away. What the server wrote is left out: it may quote the key. */
function refusal(response: Response) {
  void response.body?.cancel()
  return new Error(
    response.status === 401 || response.status === 403
      ? `it rejected the key (${response.status})`
      : `HTTP ${response.status}`,
  )
}

/** Whether it is there and takes the key. Listing models costs nothing; a server without the list answers 404. */
async function reach(server: OpenAIServer, signal: AbortSignal) {
  const { response } = await request(server, "models", { signal })
  if (response.status === 401 || response.status === 403) throw refusal(response)
  void response.body?.cancel()
}

export function openaiRecognizer(name: string, server: OpenAIServer): Recognizer {
  return {
    name,
    check: (signal) => reach(server, signal),
    async recognize(audio, { language, signal }) {
      const form = new FormData()
      form.set("file", new Blob([audio], { type: "audio/wav" }), "speech.wav")
      form.set("model", server.model)
      form.set("response_format", "json")
      if (language !== "auto") form.set("language", language)
      const init = { method: "POST", body: form, signal }
      const { key, response } = await request(server, "audio/transcriptions", init)
      if (!response.ok) throw refusal(response)
      // The parser's own error quotes what it was given, which may hold the key.
      const said = (await response.json().catch(() => {
        throw new Error("it sent something that is not JSON")
      })) as { text?: unknown } | null
      // Only after it is read: written with escapes, the key would pass unseen.
      if (typeof said?.text !== "string") throw new Error("it sent no text")
      return key ? redact(said.text, key) : said.text
    },
  }
}

export function openaiSpeaker(name: string, server: OpenAIServer & { voice: string }): Speaker {
  return {
    name,
    prepare: (signal) => reach(server, AbortSignal.any([signal, AbortSignal.timeout(5_000)])),
    async *speak(text, { signal }) {
      const body = JSON.stringify({ model: server.model, voice: server.voice, input: text, response_format: "wav" })
      const init = { method: "POST", body, signal }
      const { response } = await request(server, "audio/speech", init, { "Content-Type": "application/json" })
      if (!response.ok || !response.body) throw refusal(response)
      yield* fromWav(response.body)
    },
    close() {},
  }
}

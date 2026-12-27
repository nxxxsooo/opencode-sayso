/**
 * The three lists a user sets up: the engines a call is made on, and what the local
 * engine listens and speaks with. Engines are tried in their order; of recognition and of
 * speech one is in use, the first that is switched on. The plugin
 * options and the lists the plugin stores are written the same way.
 */
import { z } from "zod"

const text = z.string().trim().min(1, "must not be empty")
const common = {
  /** Tells entries apart; given by the plugin where none is named. */
  id: text.optional(),
  name: text.optional(),
  /** False keeps an entry in the list without using it. */
  enabled: z.boolean().optional(),
}
/**
 * Where the key of a service comes from, when it wants one: a connection of an OpenCode
 * integration by its label, or an environment variable by its name. A key is never written.
 */
const secret = {
  integration: text.optional(),
  connection: text.optional(),
  keyEnv: text.optional(),
}

/** What a connection of an integration is: a pasted key, a sign-in, or a variable of the server's environment. */
export const ConnectionKind = z.enum(["key", "signIn", "env"])
export type ConnectionKind = z.infer<typeof ConnectionKind>

/** What the local engine lacks: something to take speech down with, or something to read with. */
export const Lack = z.enum(["noRecognizer", "hexMissing", "hexPath", "hexFailed", "server", "grokHears", "noVoice"])
export type Lack = z.infer<typeof Lack>

export const EngineEntry = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("grok"),
    /** Label of the xAI connection to use. By default the active one, then the others. */
    connection: text.optional(),
    voice: text.optional(),
    /** Used when Grok does not offer the voice. */
    fallbackVoice: text.optional(),
    /** The endpoint, ending in `/v1`. By default xAI's own. */
    baseURL: z.url().optional(),
    /** The realtime model. */
    model: text.optional(),
  }),
  /** Recognition and speech from the two lists below. */
  z.strictObject({ ...common, kind: z.literal("local") }),
])

export const RecognitionEntry = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("hex"), program: text.optional() }),
  /** A whisper.cpp server; `url` is its inference address. */
  z.strictObject({ ...common, kind: z.literal("whisper"), url: z.url() }),
  /** A server with OpenAI's `/v1/audio/transcriptions`; `url` is its base, ending in `/v1`. */
  z.strictObject({ ...common, ...secret, kind: z.literal("openai"), url: z.url(), model: text }),
  /** xAI's speech-to-text, with the keys of the Grok engine: what is said is sent to xAI. */
  z.strictObject({ ...common, kind: z.literal("grok"), connection: text.optional(), baseURL: z.url().optional() }),
])

/** A speech entry is a voice: `about` says its character in a few words. */
const spoken = { ...common, about: text.optional() }

export const SpeechEntry = z.discriminatedUnion("kind", [
  /** The Qwen3-TTS service of this checkout, started for a call. */
  z.strictObject({
    ...spoken,
    kind: z.literal("qwen"),
    /** The folder of the model. */
    model: text,
    /** A WAV recording of the voice to speak with, and a text file of what is said in it. */
    refAudio: text,
    refText: text,
    /** By default the one in the checkout's local/.venv. */
    python: text.optional(),
  }),
  /** A voice of the voices folder (`server/voices.ts`), by the name of its files. */
  z.strictObject({
    ...spoken,
    kind: z.literal("voice"),
    file: text,
    /** A model and a Python of its own, where they are not those the folder's voices share. */
    model: text.optional(),
    python: text.optional(),
  }),
  /** A speaker a trained (CustomVoice) model brings with it, by its name in the model. */
  z.strictObject({ ...spoken, kind: z.literal("speaker"), speaker: text }),
  /** The same service, or one that keeps its contract, at an address (local/README.md). */
  z.strictObject({ ...spoken, ...secret, kind: z.literal("remote"), url: z.url(), voice: text.optional() }),
  /** A server with OpenAI's `/v1/audio/speech`. */
  z.strictObject({ ...spoken, ...secret, kind: z.literal("openai"), url: z.url(), model: text, voice: text }),
  /** ElevenLabs' streaming speech; `voice` is a voice id, and `url` another address than its own. */
  z.strictObject({
    ...spoken,
    ...secret,
    kind: z.literal("elevenlabs"),
    voice: text,
    model: text.optional(),
    /** A number from 0.7 to 1.2, written as text so that the settings can edit it. */
    speed: z.coerce
      .string()
      .refine((value) => Number(value) >= 0.7 && Number(value) <= 1.2, "must be from 0.7 to 1.2")
      .optional(),
    url: z.url().optional(),
  }),
])

export type SpeechEntry = z.infer<typeof SpeechEntry>

export const VoiceProblem = z.enum([
  "noRecording",
  "noText",
  "emptyText",
  "notWav",
  "length",
  "unreadable",
  "gone",
  "noModel",
  "noSpeaker",
  "unsupported",
])
export type VoiceProblem = z.infer<typeof VoiceProblem>

/** What a voice of the folder is spoken from, as last looked at. */
export interface Reference {
  refAudio: string
  refText: string
  model?: string
  python?: string
  /** A speaker of a trained model, which needs no recording. */
  speaker?: string
  /** Changes when a file of the pair does. */
  stamp: string
  /** Why it cannot be spoken. */
  problem?: string
  /** The same by name, and what it is about, for an interface that says it in its own words. */
  code?: VoiceProblem
  value?: string
}

export const Lists = z.strictObject({
  engines: z.array(EngineEntry),
  recognition: z.array(RecognitionEntry),
  speech: z.array(SpeechEntry),
  /** Whether the system's voice reads what the chosen one cannot. Unsaid, it does. */
  systemVoice: z.boolean().optional(),
})

export type ListName = keyof z.infer<typeof Lists>
type Filled<T> = T & { id: string; name: string; enabled: boolean }
export type Engine = Filled<z.infer<typeof EngineEntry>>
export type Recognition = Filled<z.infer<typeof RecognitionEntry>>
export type Speech = Filled<SpeechEntry> & { found?: Reference }
export interface Filed {
  engines: Engine[]
  recognition: Recognition[]
  speech: Speech[]
  systemVoice?: boolean
}

type Entry = z.infer<typeof EngineEntry> | z.infer<typeof RecognitionEntry> | z.infer<typeof SpeechEntry>

/** What an interface calls entries of a kind that were given no name, in its own language. */
export const DefaultNames = z.record(z.string(), z.string())
export type DefaultNames = z.infer<typeof DefaultNames>

/** What an entry that was given no name is called. */
export function nameOf(entry: Entry, names?: DefaultNames) {
  if (names?.[entry.kind]) return names[entry.kind]
  switch (entry.kind) {
    case "grok":
      return "Grok"
    case "local":
      return "Local"
    case "hex":
      return "Hex"
    case "whisper":
      return "whisper"
    case "qwen":
      return "Qwen3-TTS"
    case "voice":
      return entry.file
    case "speaker":
      return entry.speaker.charAt(0).toUpperCase() + entry.speaker.slice(1)
    case "remote":
      return "Speech service"
    case "openai":
      return entry.model
    case "elevenlabs":
      return "ElevenLabs"
  }
}

function identify<T extends Entry>(entries: readonly T[]): (T & { id: string })[] {
  const taken = new Set(entries.flatMap((entry) => (entry.id ? [entry.id] : [])))
  const used = new Set<string>()
  return entries.map((entry) => {
    let id = entry.id && !used.has(entry.id) ? entry.id : undefined
    for (let count = 1; !id; count++) {
      const next = count === 1 ? entry.kind : `${entry.kind}-${count}`
      if (!taken.has(next) && !used.has(next)) id = next
    }
    used.add(id)
    return { ...entry, id }
  })
}

const fill = <T extends Entry>(entries: readonly T[], names?: DefaultNames): Filled<T>[] =>
  identify(entries).map(
    (entry) =>
      Object.assign(entry, { name: entry.name ?? nameOf(entry, names), enabled: entry.enabled ?? true }) as Filled<T>,
  )

/** The lists with every entry's id, and nothing else added: what is stored and edited. */
export const identified = (lists: z.infer<typeof Lists>) => ({
  engines: identify(lists.engines),
  recognition: identify(lists.recognition),
  speech: identify(lists.speech),
  ...(lists.systemVoice === undefined ? {} : { systemVoice: lists.systemVoice }),
})

/** Of a list of which one is in use: the first that is switched on. */
export const chosen = <T extends { enabled?: boolean }>(entries: readonly T[]) =>
  entries.find((entry) => entry.enabled !== false)

/** The list with this one in use and no other; every entry keeps its place. */
export const choose = <T extends { id?: string; enabled?: boolean }>(entries: readonly T[], id: string): T[] =>
  entries.map((entry) => ({ ...entry, enabled: entry.id === id }))

/** The lists with every entry's id, name and switch filled in. */
export const filled = (lists: z.infer<typeof Lists>, names?: DefaultNames): Filed => ({
  engines: fill(lists.engines, names),
  recognition: fill(lists.recognition, names),
  speech: fill(lists.speech, names),
  ...(lists.systemVoice === undefined ? {} : { systemVoice: lists.systemVoice }),
})

/** The lists where the plugin options name none. */
export const DEFAULT_LISTS: z.infer<typeof Lists> = {
  engines: [{ kind: "grok" }, { kind: "local" }],
  recognition: [{ kind: "hex" }, { kind: "grok", enabled: false }],
  speech: [],
}

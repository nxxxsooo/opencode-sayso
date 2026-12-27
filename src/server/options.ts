/**
 * The plugin's options, checked. The lists here are the first values of the lists the plugin
 * stores: once they are edited on the settings page, what is stored is used instead.
 */
import { z } from "zod"

import { DEFAULT_LISTS, EngineEntry, RecognitionEntry, SpeechEntry } from "../shared/entries"
import { Mode } from "../shared/rpc"

const text = z.string().min(1, "must not be empty")

const Options = z.strictObject({
  /** What a call is made on, first to last (`shared/entries.ts`). */
  engines: z.array(EngineEntry).default(DEFAULT_LISTS.engines),
  /** What the local engine takes speech down with, first to last. */
  recognition: z.array(RecognitionEntry).default(DEFAULT_LISTS.recognition),
  /** What the local engine reads with, first to last. */
  speech: z.array(SpeechEntry).default(DEFAULT_LISTS.speech),
  /** The folder of voices, `voices` in the plugin's own config folder unless another is named. */
  voices: text.optional(),
  /** The folder of a Qwen model, in place of the default one, which is fetched when asked for. */
  voiceModel: text.optional(),
  /** Where the default model is fetched from, in place of huggingface.co or HF_ENDPOINT. */
  modelMirror: z.url().optional(),
  /** What tells speech from other sound on the local engine (`detector.ts`). */
  detector: z.enum(["silero", "loudness"]).default("silero"),
  /**
   * "direct": what the user says goes to the session on screen as it is, and the session's
   * answer is read back. "conversation": Grok talks with the user and passes requests on.
   */
  mode: Mode.default("direct"),
  /** Direct mode: milliseconds of quiet after which a stretch of speech is taken as over. */
  silence: z.number().optional(),
  /** Direct mode: milliseconds a message is then held for more before it is sent. */
  hold: z.number().optional(),
  /** Words of the user's own that Grok's transcription is to lean towards. */
  keyterms: z.array(text.max(50)).max(60).optional(),
  /** Direct mode: the Claude or Grok model that tidies messages, as "provider/id" or "provider/id#variant". */
  polishModel: text.optional(),
  /** Appended to the voice prompt. */
  instructions: z.string().optional(),
  /** Replace the built-in prompt with a Markdown file or a folder of sections. */
  prompt: text.optional(),
  /** Keep a local JSONL log of each call (default true). */
  log: z.boolean().optional(),
  // The terminal half's, which is given the same options.
  keybinds: z.record(z.string(), z.unknown()).optional(),
  panel: z.boolean().optional(),
  duck: z.boolean().optional(),
  visual: z.string().optional(),
})
export type Options = z.infer<typeof Options>

/**
 * The options, or the defaults and what is wrong with what was given. A call is not made on
 * a guess: with a problem, the server refuses to start one and says it.
 */
export function readOptions(given: unknown): { options: Options; problem?: string } {
  const read = Options.safeParse(given ?? {})
  if (read.success) return { options: read.data }
  const wrong = read.error.issues.map((issue) => `${issue.path.join(".") || "options"}: ${issue.message}`)
  return { options: Options.parse({}), problem: `The voice plugin's options are wrong. ${wrong.join("; ")}` }
}

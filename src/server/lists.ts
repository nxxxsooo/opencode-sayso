/**
 * The lists in effect and the keys their entries name. Once stored they are the only truth;
 * until then they are what the plugin options say.
 */
import type { Plugin } from "@opencode/plugin"

import { Lists, filled, identified, type DefaultNames, type VoiceProblem } from "../shared/entries"
import type { Options } from "./options"
import { localModels, referenceOf, scanVoices, speakerReference, voicesDirectory } from "./voices"

type Context = Plugin.Context

const KEY = "lists"

/** `look`: nothing is made or kept on the way. */
export async function loadLists(ctx: Context, options: Options, names?: DefaultNames, { look = false } = {}) {
  const { engines, recognition, speech } = options
  const given = { engines, recognition, speech }
  const kept = await ctx.storage.get(KEY)
  const read = kept ? Lists.safeParse(kept) : undefined
  const written = identified(read?.success ? read.data : given)
  const directory = voicesDirectory(options)
  const scan = await scanVoices(directory, { look })
  const listed = new Set(
    written.speech.flatMap((entry) => (entry.kind === "voice" ? [entry.file.normalize("NFC")] : [])),
  )
  // A voice that was found is listed switched off: adding a file changes nothing that is heard.
  for (const file of scan.voices.keys())
    if (!listed.has(file)) written.speech.push({ kind: "voice", file, id: `voice:${file}`, enabled: false })
  const models = await localModels(ctx, options, written.speech, undefined, { look })
  const spoken = new Set(written.speech.flatMap((entry) => (entry.kind === "speaker" ? [entry.speaker] : [])))
  // So are the speakers of a trained model.
  for (const speaker of models.custom?.speakers ?? [])
    if (!spoken.has(speaker))
      written.speech.push({ kind: "speaker", speaker, id: `speaker:${speaker}`, enabled: false })
  const all = filled(written, names)
  const problems: Record<string, { code: VoiceProblem; value?: string }> = {}
  /** A recording to show, so that the file manager opens the folder itself. */
  let reveal = directory
  for (const entry of all.speech) {
    if (entry.kind !== "voice" && entry.kind !== "speaker") continue
    const found =
      entry.kind === "voice"
        ? referenceOf(entry, directory, scan, models.base)
        : speakerReference(entry.speaker, models.custom)
    entry.found = found
    // A key without a value cannot be sent.
    if (found.code)
      problems[`speech:${entry.id}`] = {
        code: found.code,
        ...(found.value === undefined ? {} : { value: found.value }),
      }
    if (reveal === directory && entry.kind === "voice" && scan.voices.has(entry.file.normalize("NFC")))
      reveal = found.refAudio
  }
  return {
    /** Every entry with its name and switch, as calls use them. */
    lists: all,
    voices: { directory, reveal, problem: scan.problem, model: models.base, problems },
    models,
    /** As written, with no more than ids added, for an editor. */
    written,
    /** Changes with the lists: an editor names the one it read, so as not to write over another's. */
    revision: Bun.hash(JSON.stringify(written)).toString(36),
    stored: !!read?.success,
    problem:
      read && !read.success
        ? "The stored voice settings cannot be read, so the plugin options are used. Save them again to replace them."
        : undefined,
  }
}

export async function saveLists(ctx: Context, lists: unknown) {
  const next = identified(Lists.parse(lists))
  await ctx.storage.set(KEY, next as never)
  return next
}

export const resetLists = (ctx: Context) => ctx.storage.remove(KEY)

export interface Secret {
  integration?: string
  connection?: string
  keyEnv?: string
}

/** The integration whose connections an OpenAI-compatible entry takes a key from by default. */
export const SECRET_INTEGRATION = "openai"

/**
 * The key an entry names, or none when it names none: a server of one's own may want none.
 * Rejects, saying what is missing, when what it names is not there.
 */
export async function keyOf(ctx: Context, entry: Secret): Promise<string | undefined> {
  if (entry.keyEnv) {
    const value = process.env[entry.keyEnv]
    if (!value) throw new Error(`the environment variable ${entry.keyEnv} is not set`)
    return value
  }
  if (!entry.connection && !entry.integration) return undefined
  const integration = entry.integration ?? SECRET_INTEGRATION
  const all = await ctx.integration
    .get({ integrationID: integration })
    .then((result) => result.data.connections)
    .catch(() => [])
  const found = entry.connection
    ? all.find((each) => (each.type === "credential" ? each.label : each.name) === entry.connection)
    : await ctx.integration.connection.active(integration).catch(() => undefined)
  const credential = found && (await ctx.integration.connection.resolve(found).catch(() => undefined))
  if (credential?.type === "key" && credential.key) return credential.key
  throw new Error(
    `there is no API key connection ${entry.connection ? `named "${entry.connection}" ` : ""}for ${integration} in /connect`,
  )
}

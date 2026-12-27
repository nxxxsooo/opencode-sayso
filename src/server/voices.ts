/**
 * The folder of voices: each is a recording and a text file of what is said in it, under one
 * name, which is the voice's name. One Qwen model speaks them all.
 */
import { existsSync, statSync } from "node:fs"
import { link, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import type { Plugin } from "@opencode/plugin"

import { nameOf, type Reference, type SpeechEntry, type VoiceProblem } from "../shared/entries"
import { inspect, models, type ModelProblem, type Models } from "./model"
import type { Options } from "./options"
import { pythonFor } from "./qwen"

type Context = Plugin.Context
type Entry = SpeechEntry

/** The name of the plugin's own config folder: the one it is being renamed to, so that nothing has to move then. */
const CONFIG_NAME = "opencode-sayso"

/** How long a recording of a voice may be, in seconds. */
const SHORTEST = 3
const LONGEST = 30

const KEY = "voiceModel"

const configFolder = () => path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), CONFIG_NAME)

export const expand = (value: string) =>
  value === "~" || value.startsWith("~/") ? path.join(os.homedir(), value.slice(1)) : value

export const voicesDirectory = (options: Pick<Options, "voices">) =>
  options.voices ? path.resolve(configFolder(), expand(options.voices)) : path.join(configFolder(), "voices")

export interface Model {
  model: string
  python?: string
}

/** The folders that were chosen on the settings page, by what each holds. */
export interface Chosen {
  base?: string
  custom?: string
}

const CHOSEN = "models"

export const chosenModels = async (ctx: Context) => ((await ctx.storage.get(CHOSEN)) as Chosen | undefined) ?? {}

export const saveModels = (ctx: Context, chosen: Chosen) => ctx.storage.set(CHOSEN, chosen as never)

/** Where the default model is fetched from and into, as picked on the settings page. */
export interface Downloading {
  endpoint?: string
  folder?: string
}

const DOWNLOAD = "download"

export const downloadSettings = async (ctx: Context) =>
  ((await ctx.storage.get(DOWNLOAD)) as Downloading | undefined) ?? {}

export const saveDownload = (ctx: Context, chosen: Downloading) => ctx.storage.set(DOWNLOAD, chosen as never)

export interface LocalModels {
  /** What the voices that read by reference are spoken with. */
  base?: Model & { source: "chosen" | "option" | "entry" | "downloaded" | "cache" }
  /** A trained model, whose speakers are voices of their own. It takes nothing from the others. */
  custom?: Model & { speakers: string[] }
  /** A folder that was named and cannot be used. */
  problem?: { code: ModelProblem; path: string }
  chosen: Chosen
  python?: string
}

/**
 * The models in use. For the references: the folder chosen on the page, the option's, that of a
 * qwen entry, or the default one where it is. The entry's model first taken is kept, so that it
 * does not change as entries do; another takes its place only when its folder is gone and that
 * of a qwen entry is there.
 */
export async function localModels(
  ctx: Context,
  options: Options,
  speech: readonly Entry[],
  known: Models = models,
  { look: unkept = false } = {},
): Promise<LocalModels> {
  const entry = [...speech, ...options.speech].find((each) => each.kind === "qwen")
  const from: Model | undefined = entry && { model: entry.model, ...(entry.python ? { python: entry.python } : {}) }
  const kept = (await ctx.storage.get(KEY)) as Model | undefined
  const gone = kept && from && !existsSync(kept.model) && existsSync(from.model)
  const taken = kept && !gone ? kept : from
  if (!unkept && taken && (taken.model !== kept?.model || taken.python !== kept.python))
    await ctx.storage.set(KEY, taken as never)
  const python = taken?.python

  const chosen = await chosenModels(ctx)
  const result: LocalModels = { chosen, ...(python ? { python } : {}) }
  const option = options.voiceModel ? expand(options.voiceModel) : undefined
  const named = option ? await inspect(option) : undefined
  const unusable = named && "problem" in named ? named.problem : undefined
  if (unusable) result.problem = { code: unusable, path: option! }
  const custom = chosen.custom ?? (named && "kind" in named && named.kind === "custom" ? option : undefined)
  if (custom) {
    const found = await inspect(custom)
    if ("kind" in found && found.kind === "custom") result.custom = { model: custom, python, speakers: found.speakers }
    else result.problem = { code: "problem" in found ? found.problem : "noSpeakers", path: custom }
  }

  const base = (model: string, source: NonNullable<LocalModels["base"]>["source"]) => ({ model, python, source })
  if (chosen.base) {
    const found = await inspect(chosen.base)
    if ("problem" in found) result.problem = { code: found.problem, path: chosen.base }
    else if (found.kind === "base") result.base = base(chosen.base, "chosen")
    else result.problem = { code: "notBase", path: chosen.base }
  }
  if (!result.base) {
    if (option && option !== custom && !unusable) result.base = base(option, "option")
    else if (taken) result.base = base(taken.model, "entry")
    else {
      const found = await known.found((await downloadSettings(ctx)).folder)
      if (found) result.base = base(found.directory, found.source)
    }
  }
  return result
}

/** How long a WAV file plays, in seconds; nothing when it is not one. */
async function seconds(file: string) {
  const handle = await open(file)
  try {
    const { size } = await handle.stat()
    const read = async (at: number, length: number) => {
      const bytes = Buffer.alloc(length)
      const { bytesRead } = await handle.read(bytes, 0, length, at)
      return bytes.subarray(0, bytesRead)
    }
    const head = await read(0, 12)
    if (head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return undefined
    let rate = 0
    for (let at = 12; at + 8 <= size;) {
      // oxlint-disable-next-line no-await-in-loop -- each chunk says where the next one is
      const chunk = await read(at, 20)
      const id = chunk.toString("latin1", 0, 4)
      const length = chunk.readUInt32LE(4)
      if (id === "fmt " && chunk.length >= 20) rate = chunk.readUInt32LE(16)
      if (id === "data") return rate ? Math.min(length, size - at - 8) / rate : undefined
      at += 8 + length + (length % 2)
    }
    return undefined
  } finally {
    await handle.close()
  }
}

export type Pair = Omit<Reference, "model" | "python">

async function look(directory: string, name: string, wav?: string, text?: string): Promise<Pair> {
  const refAudio = path.join(directory, wav ?? `${name}.wav`)
  const refText = path.join(directory, text ?? `${name}.txt`)
  const pair = { refAudio, refText, stamp: "" }
  const wrong = (code: VoiceProblem, value: string, problem: string) => ({ ...pair, code, value, problem })
  if (!wav) return wrong("noRecording", `${name}.wav`, `there is no recording ${name}.wav`)
  if (!text) return wrong("noText", `${name}.txt`, `there is no text ${name}.txt`)
  try {
    const [audio, said] = await Promise.all([stat(refAudio), stat(refText)])
    pair.stamp = [audio.mtimeMs, audio.size, said.mtimeMs, said.size].join(":")
    if (!(await readFile(refText, "utf8")).trim()) return wrong("emptyText", text, `${text} is empty`)
    const long = await seconds(refAudio)
    if (long === undefined) return wrong("notWav", wav, `${wav} is not a WAV recording`)
    if (long < SHORTEST || long > LONGEST)
      return wrong(
        "length",
        long.toFixed(1),
        `the recording is ${long.toFixed(1)} s long, and has to be from ${SHORTEST} to ${LONGEST} s`,
      )
    return pair
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    return wrong("unreadable", reason, `it cannot be read: ${reason}`)
  }
}

/** The voices in the folder by name, in the order of their names. The folder is made when it is not there. */
export async function scanVoices(directory: string, { look: looking = false } = {}) {
  const files = new Map<string, { wav?: string; txt?: string }>()
  let problem: string | undefined
  try {
    if (!looking) await mkdir(directory, { recursive: true, mode: 0o700 })
    else if (!existsSync(directory)) return { voices: new Map<string, Pair>(), problem }
    for (const file of await readdir(directory)) {
      const match = /^([^.].*)\.(wav|txt)$/i.exec(file)
      if (!match) continue
      const name = match[1].normalize("NFC")
      const kind = match[2].toLowerCase() as "wav" | "txt"
      files.set(name, { ...files.get(name), [kind]: file })
    }
  } catch (cause) {
    problem = `the voices folder ${directory} cannot be used: ${cause instanceof Error ? cause.message : String(cause)}`
  }
  const sorted = [...files].toSorted(([a], [b]) => a.localeCompare(b))
  const voices = new Map(
    await Promise.all(
      sorted.map(async ([name, { wav, txt }]) => [name, await look(directory, name, wav, txt)] as const),
    ),
  )
  return { voices, problem }
}

/** What an entry for a voice of the folder is spoken from, or why it cannot be. */
export function referenceOf(
  { file, ...own }: { file: string; model?: string; python?: string },
  directory: string,
  scan: Awaited<ReturnType<typeof scanVoices>>,
  model: Model | undefined,
  known: Models = models,
): Reference {
  const pair: Pair = scan.voices.get(file.normalize("NFC")) ?? {
    refAudio: path.join(directory, `${file}.wav`),
    refText: path.join(directory, `${file}.txt`),
    stamp: "",
    ...(scan.problem
      ? { code: "unreadable", value: scan.problem, problem: scan.problem }
      : { code: "gone", value: directory, problem: `its files are no longer in ${directory}` }),
  }
  // A model of its own comes with its own environment: no `python` then means the bundled one.
  const used = own.model
    ? { model: expand(own.model), python: own.python }
    : model && { ...model, ...(own.python ? { python: own.python } : {}) }
  if (pair.problem) return { ...pair, ...used }
  return { ...pair, ...usable(used, known) }
}

/** The model a voice is spoken with, or why this computer cannot speak it. */
function usable(model: Model | undefined, known: Models) {
  // A Python that was named is the user's own business.
  if (!model?.python && !known.supported)
    return { code: "unsupported" as const, problem: "local reading aloud needs a Mac with Apple silicon" }
  if (!model || (!model.python && !known.environment()))
    return { code: "noModel" as const, problem: "the speech model is not there yet: download it on the settings page" }
  return { model: model.model, ...(model.python ? { python: model.python } : {}) }
}

/** What a speaker of the trained model is spoken from, or why it cannot be. */
export function speakerReference(speaker: string, custom: LocalModels["custom"], known: Models = models): Reference {
  // Its weights changed in place make another voice of it.
  const weights = custom && statSync(path.join(custom.model, "model.safetensors"), { throwIfNoEntry: false })
  const none = { refAudio: "", refText: "", stamp: weights ? `${weights.size}:${weights.mtimeMs}` : "", speaker }
  if (!custom?.speakers.includes(speaker))
    return { ...none, code: "noSpeaker", problem: "the model that has this voice is no longer set" }
  return { ...none, ...usable(custom, known) }
}

/** What is at `to`, against what is to be copied there. A cut-off copy is the start of it. */
async function there(from: Buffer, to: string) {
  const found = await readFile(to).catch(() => undefined)
  if (!found) return "absent"
  if (found.equals(from)) return "same"
  return found.length < from.length && from.subarray(0, found.length).equals(found) ? "cut" : "other"
}

/** Written under a name of its own and then renamed, so that no half of a file is left under `to`. */
async function place(bytes: Buffer, to: string) {
  const part = path.join(path.dirname(to), `.${path.basename(to)}.${crypto.randomUUID()}`)
  try {
    await writeFile(part, bytes, { mode: 0o600, flag: "wx" })
    await rename(part, to)
  } finally {
    await rm(part, { force: true })
  }
}

export type Refused = "unreadable" | "notWav" | "length" | "emptyText" | "name" | "taken" | "failed"

/** More than any recording of 3 to 30 seconds is. */
const BIGGEST = 64e6

/**
 * Copies a recording into the folder under its own name, with the words said in it. Both files
 * are written or neither, and none that is there is written over.
 */
export async function addRecording(
  directory: string,
  source: string,
  words: string,
): Promise<{ added: string } | { refused: Refused; value?: string }> {
  const from = expand(source)
  const name = path.basename(from, path.extname(from)).normalize("NFC")
  if (path.extname(from).toLowerCase() !== ".wav") return { refused: "notWav", value: path.basename(from) }
  if (!name.trim() || /^\.|[/\\:\p{Cc}]/u.test(name) || Buffer.byteLength(name) > 200)
    return { refused: "name", value: name }
  const said = words.trim()
  if (!said) return { refused: "emptyText" }
  let bytes: Buffer
  try {
    if ((await stat(from)).size > BIGGEST) return { refused: "length" }
    const long = await seconds(from)
    if (long === undefined) return { refused: "notWav", value: path.basename(from) }
    if (long < SHORTEST || long > LONGEST) return { refused: "length", value: long.toFixed(1) }
    bytes = await readFile(from)
  } catch (cause) {
    return { refused: "unreadable", value: cause instanceof Error ? cause.message : String(cause) }
  }
  const made: string[] = []
  const parts: string[] = []
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const taken = (await readdir(directory)).some((file) => {
      const match = /^(.+)\.(wav|txt)$/i.exec(file)
      return match?.[1].normalize("NFC").toLowerCase() === name.toLowerCase()
    })
    if (taken) return { refused: "taken", value: name }
    for (const [extension, content] of [
      ["wav", bytes],
      ["txt", Buffer.from(`${said}\n`)],
    ] as const) {
      const to = path.join(directory, `${name}.${extension}`)
      const part = path.join(directory, `.${crypto.randomUUID()}.part`)
      parts.push(part)
      // oxlint-disable-next-line no-await-in-loop -- the second only after the first
      await writeFile(part, content, { mode: 0o600, flag: "wx" })
      // A link, unlike a rename, does not take the place of a file that is there.
      // oxlint-disable-next-line no-await-in-loop
      await link(part, to)
      made.push(to)
    }
    return { added: name }
  } catch (cause) {
    await Promise.all(made.map((file) => rm(file, { force: true })))
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") return { refused: "taken", value: name }
    return { refused: "failed", value: cause instanceof Error ? cause.message : String(cause) }
  } finally {
    await Promise.all(parts.map((part) => rm(part, { force: true })))
  }
}

/** The voices chosen before, the latest first: a model is taken with the one last used with it. */
const RECENT = "recentVoices"

export const recentVoices = async (ctx: Context) => ((await ctx.storage.get(RECENT)) as string[] | undefined) ?? []

export async function rememberVoices(ctx: Context, ...ids: (string | undefined)[]) {
  const all = [...ids, ...(await recentVoices(ctx))].filter((id) => id !== undefined)
  await ctx.storage.set(RECENT, [...new Set(all)].slice(0, 40) as never)
}

/** Keeps the lists as they are in a file in the folder, before they are changed. */
export async function backupLists(directory: string, lists: unknown) {
  const file = path.join(directory, `lists-before-move-${new Date().toISOString().replaceAll(":", "-")}.json`)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await place(Buffer.from(`${JSON.stringify(lists, null, 2)}\n`), file)
  return file
}

/**
 * Copies the recordings of the qwen entries into the folder and puts a voice of the folder in
 * the place of each, with its switch, its shown name and, where it is not the common one, its
 * model. The sources stay, and so does an entry that could not be moved. A dry run writes nothing.
 */
export async function adoptVoices(
  speech: readonly Entry[],
  directory: string,
  model: Model | undefined,
  { dryRun = false } = {},
) {
  const adopted: string[] = []
  const skipped: { name: string; reason: string }[] = []
  const moved = new Set<Entry>()
  const next: Entry[] = []
  for (const entry of speech) {
    if (entry.kind !== "qwen") {
      next.push(entry)
      continue
    }
    const name = (entry.name ?? path.parse(entry.refAudio).name).normalize("NFC")
    const shown = entry.name ?? nameOf(entry)
    const skip = (reason: string) => {
      skipped.push({ name, reason })
      next.push(entry)
    }
    try {
      if (/^\.|[/\\:]/.test(name)) skip("its name cannot be a file name")
      else if (adopted.includes(name)) skip("there is already a voice of this name")
      else {
        // oxlint-disable-next-line no-await-in-loop -- one voice after another
        const [audio, said, long] = await Promise.all([
          readFile(entry.refAudio),
          readFile(entry.refText),
          seconds(entry.refAudio),
        ])
        const files = [
          { bytes: audio, to: path.join(directory, `${name}.wav`) },
          { bytes: said, to: path.join(directory, `${name}.txt`) },
        ]
        // Both are looked at before either is written.
        // oxlint-disable-next-line no-await-in-loop
        const found = await Promise.all(files.map((file) => there(file.bytes, file.to)))
        const other = found.indexOf("other")
        if (long === undefined || long < SHORTEST || long > LONGEST)
          skip(`its recording is not a WAV file of ${SHORTEST} to ${LONGEST} s`)
        else if (other >= 0) skip(`another ${path.basename(files[other].to)} is already in the folder`)
        else {
          if (!dryRun)
            for (const [index, file] of files.entries())
              // oxlint-disable-next-line no-await-in-loop
              if (found[index] !== "same") await place(file.bytes, file.to)
          const own = entry.model !== model?.model || pythonFor(entry) !== pythonFor(model ?? {})
          const voice: Entry = {
            kind: "voice",
            file: name,
            ...(shown === name ? {} : { name: shown }),
            id: `voice:${name}`,
            enabled: entry.enabled ?? true,
            ...(own ? { model: entry.model, ...(entry.python ? { python: entry.python } : {}) } : {}),
          }
          adopted.push(name)
          moved.add(voice)
          next.push(voice)
        }
      }
    } catch (cause) {
      skip(cause instanceof Error ? cause.message : String(cause))
    }
  }
  // One that was listed for the same files becomes one with the entry that moved there: at the
  // earlier of their places, and on if either was.
  const kept: Entry[] = []
  const places = new Map<string, number>()
  for (const entry of next) {
    const file = entry.kind === "voice" ? entry.file.normalize("NFC") : undefined
    const at = file === undefined ? undefined : places.get(file)
    if (at !== undefined) {
      const first = kept[at]
      const on = first.enabled !== false || entry.enabled !== false
      kept[at] = { ...(moved.has(entry) ? entry : first), enabled: on }
    } else {
      if (file !== undefined && adopted.includes(file)) places.set(file, kept.length)
      kept.push(entry)
    }
  }
  return { speech: kept, adopted, skipped }
}

/**
 * The settings page without its drawing: what the server said of the three lists, the entry
 * being written, and what each action does. The server checks and stores; this never sees a key.
 */
import { otherSource, SOURCES, sourceName } from "./sources"
import type { VoiceCard } from "./ui/model"
import { VOICES, voiceName } from "./voices"

const choose = (entries: readonly Entry[], id: string) =>
  entries.map((entry) => ({ ...entry, enabled: entry.id === id }))

/** The one of a list in use: the first that is switched on. */
export const chosenOf = (entries: readonly Entry[]) => entries.find((entry) => entry.enabled !== false)?.id

/** The plugin's page in the app's settings. */
export const SETTINGS_PAGE = "voice"
export { SOURCES }

export type ListName = "engines" | "recognition" | "speech"
export type Tab = "general" | "recognition" | "speech"
export type Translate = (key: string, variables?: Record<string, string | number>) => string

export interface Entry {
  id?: string
  kind: string
  name?: string
  enabled?: boolean
  [param: string]: string | boolean | undefined
}
export type Lists = Record<ListName, Entry[]> & { systemVoice?: boolean }

export interface Trial {
  ready: boolean
  reason?: string
  ms: number
  firstSound?: number
}

export interface Connection {
  label: string
  kind: "key" | "signIn" | "env"
}

export interface PageData {
  lists: Lists
  /** Which lists these are, to say what a change was made from. */
  revision?: string
  names: Record<string, string>
  stored: boolean
  unreadable?: boolean
  connections: Record<string, Connection[]>
  detector: Trial
  found: Record<string, { code: "quota" | "unreachable" | "keyless" | "failed"; reason: string; at: number }>
  voices?: {
    directory: string
    reveal: string
    problem?: string
    model: boolean
    problems: Record<string, { code: string; value?: string }>
  }
  problem?: string
  /** The voices chosen before, the latest first. */
  recent?: string[]
}
export interface Replacing {
  folder: string
  kind: "base" | "custom"
  old: string
  /** The voices of the old trained model that the new one does not have. */
  speakers: string[]
}

/** What a model's folder says of it: how its weights are kept, and how much they are. */
export interface Facts {
  precision?: string
  bytes?: number
  family?: "drama3"
}

export interface SpeechModel {
  supported: boolean
  ready: boolean
  source?: "chosen" | "option" | "entry" | "downloaded" | "cache"
  path?: string
  environment: boolean
  uv: boolean
  bytes: number
  work?: { step: "env" | "model"; percent?: number; source?: string; folder?: string }
  failure?: {
    code: "stalled" | "download" | "differs" | "disk" | "env" | "noUv" | "folder"
    detail?: string
    source?: string
  }
  chosen: boolean
  chosenTrained: boolean
  /** The system has a voice of its own to read with. */
  system: boolean
  custom?: { path: string; speakers: string[] }
  problem?: { code: string; path: string }
  /** Why the folder just picked was not taken. */
  refused?: { code: string; path: string }
  /** By the folder of each model that is here. */
  facts?: Record<string, Facts>
  /** The folder that was picked would take another model's place: nothing is stored yet. */
  replaces?: Replacing
  from: { address: string; by: "page" | "option" | "env" | "default" }
  to: { folder: string; by: "page" | "env" | "default" }
  begun: boolean
}

/** A model of the Speech tab: a folder on this computer, or a service that reads. */
export interface ModelRow {
  key: string
  type: "base" | "custom" | "server"
  name: string
  /** A few words of what it is; or what is being done, or is still to be done, about it. */
  facts: string
  tone: "weak" | "bad"
  /** The folder, to be shown in the file manager; none when there is nothing there. */
  path?: string
  /** Added on this page, so that it can be removed; a service's entry is its own row. */
  removable: boolean
  entry?: string
  action?: "download" | "install" | "retry" | "cancel"
  /** Another source to fetch from, where the one picked could not be had. */
  other?: { address: string; name: string }
  /** The ids of its voices, as the list has them. */
  voices: string[]
  /** A recording can be added for it. */
  records: boolean
}

const DEFAULT_NAME = "Qwen3-TTS 1.7B"
/** The default model's folder: the plugin's own download, or a snapshot in a Hugging Face cache. */
const DEFAULT_FOLDER = /(^|[\\/]|--)Qwen3-TTS-12Hz-1\.7B-Base-8bit(@|[\\/]snapshots[\\/]|$)/
/** The room `uv sync` takes. */
const ENVIRONMENT = 6e8

/** A picked folder by its own name; a Hugging Face cache's folder by the model's. */
export const folderName = (folder: string) => modelName(folder).replace(/^models--.+?--/, "")

export function modelName(folder: string) {
  if (DEFAULT_FOLDER.test(folder)) return DEFAULT_NAME
  const cached = /models--.+?--([^\\/]+)[\\/]snapshots[\\/]/.exec(folder)
  return cached?.[1] ?? folder.split(/[\\/]/).findLast(Boolean) ?? folder
}

const gigabytes = (bytes: number) => (bytes / 1e9).toFixed(1)

const same = (one: string | undefined, other: string | undefined) =>
  !!one && !!other && shortPath(one) === shortPath(other)

const LOCAL_VOICES = new Set(["voice", "qwen", "speaker"])

/** The models there are, each with its voices: the folders first, then the services. */
export function modelRows(model: SpeechModel, data: PageData, t: Translate): ModelRow[] {
  const speech = data.lists.speech
  const base = model.ready ? model.path : undefined
  const facts = (type: "base" | "custom", folder: string) => {
    const known = model.facts?.[folder]
    const size = known?.bytes ? `${gigabytes(known.bytes)} GB` : ""
    const kind = known?.family === "drama3" ? "Drama 3" : type === "base" ? "Base" : "CustomVoice"
    return [kind, known?.precision, size].filter(Boolean).join(" · ")
  }
  const uv = model.environment || model.uv ? "" : ` ${t("page.model.failed.noUv")}`
  /** What is being done about it is said on the model it is for. */
  const pending = (): Pick<ModelRow, "facts" | "tone" | "action" | "other"> | undefined => {
    const { work, failure } = model
    if (work) {
      const doing =
        work.step === "env"
          ? t("page.model.installing")
          : t("page.model.downloading", { percent: work.percent ?? 0, source: work.source ?? "" })
      return {
        facts: [doing, work.folder && shortPath(work.folder)].filter(Boolean).join(" · "),
        tone: "weak",
        action: "cancel",
      }
    }
    if (failure) {
      // A source somebody picked is not left by itself: the other is offered.
      const picked = model.from.by !== "default" && ["stalled", "download", "differs"].includes(failure.code)
      const address = otherSource(model.from.address)
      return {
        facts: t(`page.model.failed.${failure.code}`, {
          detail: failure.detail ?? "",
          source: failure.source ?? sourceName(model.from.address),
        }),
        tone: "bad",
        action: "retry",
        ...(picked ? { other: { address, name: sourceName(address) } } : {}),
      }
    }
    return undefined
  }
  const install = (): Pick<ModelRow, "facts" | "tone" | "action"> => ({
    facts: t("page.model.needEnvironment") + uv,
    tone: "weak",
    action: "install",
  })
  /** A trained model needs no other: only what runs it. */
  const trainedWaits = !!model.custom && !model.environment && !model.ready

  /** The recordings with no model of their own are read by whichever Base model is in use. */
  const recordings = speech
    .filter((each) => each.kind === "voice" || each.kind === "qwen")
    .filter((each) => typeof each.model !== "string" || same(each.model, base))
    .map((each) => each.id!)

  const rows: ModelRow[] = []
  if (base)
    rows.push({
      key: "base",
      type: "base",
      name: modelName(base),
      // What was fetched says where it lies.
      facts: [facts("base", base), model.source === "downloaded" || model.source === "cache" ? shortPath(base) : ""]
        .filter(Boolean)
        .join(" · "),
      tone: "weak",
      path: base,
      removable: model.source === "chosen",
      voices: recordings,
      records: model.supported,
      ...(model.environment ? undefined : install()),
      ...pending(),
    })
  else if (model.supported)
    rows.push({
      key: "base",
      type: "base",
      name: DEFAULT_NAME,
      facts:
        t("page.model.missing", { size: gigabytes(model.bytes + (model.environment ? 0 : ENVIRONMENT)) }) +
        (trainedWaits ? "" : uv),
      tone: "weak",
      removable: false,
      voices: recordings,
      records: true,
      ...(trainedWaits ? undefined : { action: "download", ...pending() }),
    })
  const { custom } = model
  if (custom)
    rows.push({
      key: "custom",
      type: "custom",
      name: modelName(custom.path),
      facts: facts("custom", custom.path),
      tone: "weak",
      path: custom.path,
      removable: model.chosenTrained,
      voices: speech
        .filter((each) => each.kind === "speaker" && custom.speakers.includes(String(each.speaker)))
        .map((each) => each.id!),
      records: false,
      ...(trainedWaits ? { ...install(), ...pending() } : undefined),
    })
  // A voice can name a model of its own.
  for (const each of speech) {
    const folder = each.kind === "voice" || each.kind === "qwen" ? each.model : undefined
    if (typeof folder !== "string" || same(folder, base)) continue
    const known = rows.find((row) => same(row.path, folder))
    if (known) known.voices.push(each.id!)
    else
      rows.push({
        key: `folder:${folder}`,
        type: "base",
        name: modelName(folder),
        facts: facts("base", folder),
        tone: "weak",
        path: folder,
        removable: false,
        voices: [each.id!],
        records: false,
      })
  }
  for (const each of speech) {
    if (LOCAL_VOICES.has(each.kind)) continue
    const address = typeof each.url === "string" ? hostOf(each.url)?.host : undefined
    rows.push({
      key: `entry:${each.id}`,
      type: "server",
      name: data.names[`speech:${each.id}`] ?? each.kind,
      facts: each.kind === "elevenlabs" ? "ElevenLabs" : [t("page.model.server"), address].filter(Boolean).join(" · "),
      tone: "weak",
      removable: true,
      entry: each.id,
      voices: [each.id!],
      records: false,
    })
  }
  return rows
}

const usable = (data: PageData, id: string) => !data.voices?.problems[`speech:${id}`]

/** The voice a model is taken with: the one last used with it, else its first that can read. */
export function voiceFor(row: ModelRow, data: PageData) {
  const can = row.voices.filter((id) => usable(data, id))
  const chosen = chosenOf(data.lists.speech)
  if (chosen && can.includes(chosen)) return chosen
  return data.recent?.find((id) => can.includes(id)) ?? can[0]
}

/** The model the page shows the voices of: the one pressed, unless the voice in use has moved away from it. */
export function selectedModel(rows: readonly ModelRow[], data: PageData, pressed: string | undefined) {
  const chosen = chosenOf(data.lists.speech)
  const has = (row: ModelRow) => !!chosen && row.voices.includes(chosen)
  const picked = rows.find((row) => row.key === pressed)
  if (picked && (has(picked) || !chosen || !picked.voices.some((id) => usable(data, id)))) return picked
  return rows.find(has) ?? picked ?? rows[0]
}

/** Where the model on screen has no voice in use: what it needs, and what reads meanwhile. */
export function modelNotice(row: ModelRow, model: SpeechModel, data: PageData, t: Translate) {
  const chosen = chosenOf(data.lists.speech)
  if (chosen && row.voices.includes(chosen) && usable(data, chosen)) return undefined
  const system = model.system && data.lists.systemVoice !== false
  const reading = chosen && usable(data, chosen) ? data.names[`speech:${chosen}`] : undefined
  const meanwhile = reading
    ? t("page.model.reads", { name: reading })
    : t(system ? "page.model.nowSystem" : "page.model.nowSilent")
  if (!row.records || row.voices.length) return meanwhile
  const next = reading ? meanwhile : t(system ? "page.model.untilSystem" : "page.model.untilSilent")
  const need = t("page.model.record")
  // Chinese puts nothing between two sentences.
  return need.endsWith("。") ? `${need}${next}` : `${need} ${next}`
}

export type States = Record<string, { ready: boolean; reason?: string; lack?: string }>

export const KINDS: Record<ListName, readonly string[]> = {
  engines: ["grok", "local"],
  recognition: ["hex", "grok", "whisper", "openai"],
  speech: ["qwen", "remote", "openai", "elevenlabs"],
}

export interface Field {
  key: string
  type: "text" | "voice" | "connection"
  required?: boolean
  /** What an empty field stands for. */
  placeholder?: string
}

const text = (key: string, placeholder?: string): Field => ({ key, type: "text", placeholder })
const needed = (key: string, placeholder?: string): Field => ({ key, type: "text", placeholder, required: true })
/** xAI's own address, where a Grok entry without one of its own goes. */
const XAI = "https://api.x.ai/v1"
const GATEWAY = "https://gateway.example.com/v1"

const secret: Field[] = [{ key: "connection", type: "connection" }, text("keyEnv")]

const FIELDS: Record<string, Field[]> = {
  "engines/grok": [
    text("baseURL", GATEWAY),
    { key: "connection", type: "connection" },
    { key: "voice", type: "voice" },
    { key: "fallbackVoice", type: "voice" },
    text("model", "grok-voice-latest"),
  ],
  "engines/local": [],
  "recognition/hex": [text("program")],
  "recognition/grok": [text("baseURL", GATEWAY), { key: "connection", type: "connection" }],
  "recognition/whisper": [needed("url", "http://192.168.1.10:8177/inference")],
  "recognition/openai": [needed("url", "http://192.168.1.10:8000/v1"), needed("model"), ...secret],
  "speech/voice": [],
  "speech/qwen": [needed("model"), needed("refAudio"), needed("refText"), text("python")],
  "speech/remote": [needed("url", "http://192.168.1.10:8765"), text("voice"), ...secret],
  "speech/openai": [needed("url", "http://192.168.1.10:8000/v1"), needed("model"), needed("voice"), ...secret],
  "speech/elevenlabs": [
    needed("voice"),
    text("model", "eleven_flash_v2_5"),
    text("speed", "1.0"),
    ...secret,
    text("url", "https://api.elevenlabs.io"),
  ],
}

/** The parameters of an entry, its name first. */
export const fieldsOf = (list: ListName, kind: string): Field[] => [
  text("name"),
  ...(list === "speech" ? [text("about")] : []),
  ...(FIELDS[`${list}/${kind}`] ?? []),
]

/** The integration an entry's connection is looked for in. */
export const integrationOf = (entry: { kind: string; integration?: unknown }) =>
  entry.kind === "grok"
    ? "xai"
    : typeof entry.integration === "string"
      ? entry.integration
      : entry.kind === "elevenlabs"
        ? "elevenlabs"
        : "openai"

export function move(entries: readonly Entry[], id: string, by: -1 | 1): Entry[] {
  const next = entries.slice()
  const from = next.findIndex((entry) => entry.id === id)
  const to = from + by
  if (from < 0 || to < 0 || to >= next.length) return next
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

/** The entry being written: a new one until it is saved. */
export interface Draft {
  /** The revision of the lists the form was opened on. */
  revision?: string
  list: ListName
  id?: string
  kind: string
  values: Record<string, string>
  /** The way to Grok the user picked; until then it is told from the entry. Not stored. */
  way?: Way
}

export function draftOf(list: ListName, kind: string, entry?: Entry): Draft {
  const values: Record<string, string> = {}
  for (const field of fieldsOf(list, kind)) {
    const value = entry?.[field.key]
    values[field.key] = typeof value === "string" ? value : ""
  }
  return { list, id: entry?.id, kind, values }
}

/** How a Grok entry gets in. The entry holds no more than a connection and an address. */
export const WAYS = ["signIn", "key", "gateway"] as const
export type Way = (typeof WAYS)[number]

/** The host of an address, with the port where it is not the usual one; the app has no `URL`. */
export function hostOf(address: string) {
  const found = /^\s*(https?):\/\/(?:[^/?#@]*@)?([^/?#\s]+)/i.exec(address)
  if (!found) return undefined
  const host = found[2].toLowerCase().replace(found[1].toLowerCase() === "https" ? /:443$/ : /:80$/, "")
  return { secure: found[1].toLowerCase() === "https", host }
}

const XAI_HOST = hostOf(XAI)!.host

/** Whether an address is somebody's own: a sign-in is not sent there. */
export function isGateway(address: unknown) {
  if (typeof address !== "string" || !address.trim()) return false
  const at = hostOf(address)
  return !at?.secure || at.host !== XAI_HOST
}

const takes = (way: Way, connection: Connection) => (way === "signIn") === (connection.kind === "signIn")

export function wayOf(draft: Draft, data: PageData): Way {
  if (draft.way) return draft.way
  if (isGateway(draft.values.baseURL)) return "gateway"
  const all = data.connections.xai ?? []
  const named = draft.values.connection
  const first = named ? all.find((each) => each.label === named) : all[0]
  return first && first.kind !== "signIn" ? "key" : "signIn"
}

/** Why a Grok entry cannot get in, as far as its connections tell without a call. */
export function grokProblem(connection: unknown, gateway: boolean, all: readonly Connection[]) {
  const named = typeof connection === "string" && connection ? connection : undefined
  const meant = named ? all.filter((each) => each.label === named) : all
  if (!meant.length) return named ? "gone" : "none"
  return gateway && meant.every((each) => each.kind === "signIn") ? "signInAtGateway" : undefined
}

/** What the form of a Grok entry says of the way picked. */
export function grokForm(draft: Draft, data: PageData, t: Translate) {
  const all = data.connections.xai ?? []
  const way = wayOf(draft, data)
  const current = draft.values.connection ?? ""
  const gateway = way === "gateway"
  const said = (each: Connection) => `${each.label} — ${t(`page.connection.${each.kind}`)}`
  const own = all.filter((each) => takes(way, each))
  const known = all.find((each) => each.label === current)
  // What an entry that names none would try, in this order.
  const tried = gateway ? all.filter((each) => each.kind !== "signIn") : all
  const choices = [
    ...(tried.length
      ? [
          {
            value: "",
            label: t(tried.length > 1 ? "page.connection.autoFirst" : "page.connection.auto", { name: said(tried[0]) }),
          },
        ]
      : []),
    ...own.map((each) => ({ value: each.label, label: said(each) })),
    // One that is gone, or of another kind, stays what it is.
    ...(current && !own.some((each) => each.label === current)
      ? [{ value: current, label: known ? said(known) : t("page.connection.gone", { name: current }) }]
      : []),
  ]
  /** Nothing is connected that this way could use. */
  const connect = !own.length && !current
  const problem = connect ? undefined : grokProblem(current, gateway, all)
  const address = draft.values.baseURL ?? ""
  const host = !gateway ? XAI_HOST : isGateway(address) ? (hostOf(address)?.host ?? "") : ""
  return {
    way,
    choices,
    connect,
    problem: problem && t(`page.grok.${problem}`, { name: current }),
    sent:
      !connect && !problem && host ? t(!current && tried.length > 1 ? "page.sent.all" : "page.sent.one", { host }) : "",
  }
}

/** The entry a draft stands for: an empty field is left out, what has no field is kept. */
export function entryOf(draft: Draft, lists: Lists): Entry {
  const old = lists[draft.list].find((entry) => entry.id === draft.id)
  const entry: Entry = { ...old, kind: draft.kind }
  for (const [name, value] of Object.entries(draft.values)) {
    if (value.trim()) entry[name] = value.trim()
    else delete entry[name]
  }
  // A gateway's address does not stay behind when another way was picked.
  if (draft.way && draft.way !== "gateway" && isGateway(entry.baseURL)) delete entry.baseURL
  return entry
}

export const missingOf = (draft: Draft) =>
  fieldsOf(draft.list, draft.kind)
    .filter(
      (field) =>
        (field.required || (field.key === "baseURL" && draft.way === "gateway")) && !draft.values[field.key]?.trim(),
    )
    .map((field) => field.key)

export const fieldLabel = (list: ListName, kind: string, name: string, t: Translate) => {
  if (list === "speech" && kind === "qwen" && name === "model") return t("page.field.modelFolder")
  if (kind === "grok" && name === "baseURL") return t("page.field.gateway")
  if (kind === "elevenlabs" && name === "voice") return t("page.field.voiceID")
  return t(`page.field.${name}`)
}

/** The choices of a field that is one of a few, the empty one standing for what the entry would take anyway. */
export function choicesOf(field: Field, draft: Draft, data: PageData, t: Translate) {
  const current = draft.values[field.key] ?? ""
  const known =
    field.type === "voice"
      ? VOICES.map((id) => ({ value: id as string, label: voiceName(id) }))
      : (data.connections[integrationOf({ kind: draft.kind })] ?? []).map(({ label }) => ({ value: label, label }))
  // These take the active connection when none is named.
  const active = draft.kind === "elevenlabs"
  const none = field.type === "voice" ? "page.default" : active ? "page.activeConnection" : "page.noKey"
  return [
    { value: "", label: t(none) },
    ...known,
    // One written by hand, or a connection that is gone, stays what it is.
    ...(current && !known.some((option) => option.value === current) ? [{ value: current, label: current }] : []),
  ]
}

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

export const clock = (at: number) => {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

/** The voices of this computer as cards. */
export function localCards(
  data: PageData,
  t: Translate,
  previewing?: { voice: string; state: "loading" | "playing" },
  /** The voice a call is loading the model of. */
  loading?: string,
): VoiceCard[] {
  const chosen = chosenOf(data.lists.speech)
  return data.lists.speech.map((entry) => {
    const id = entry.id!
    const wrong = data.voices?.problems[`speech:${id}`]
    const found = data.found[`speech:${id}`]
    return {
      id,
      name: data.names[`speech:${id}`] ?? entry.kind,
      line:
        id === loading
          ? t("page.voice.loading")
          : typeof entry.about === "string"
            ? entry.about
            : found
              ? found.code === "failed"
                ? found.reason
                : t(`page.state.${found.code}`)
              : t(`page.short.${entry.kind}`),
      unusable: wrong && t(`page.voice.${wrong.code}`, { value: wrong.value ?? "" }),
      selected: id === chosen,
      preview: wrong ? undefined : previewing?.voice === id ? previewing.state : "idle",
    }
  })
}

/** The recognizers as cards, each with what is known of it. */
export function recognitionCards(
  data: PageData,
  states: States,
  t: Translate,
  busy: Set<string>,
  trials: Map<string, Trial>,
) {
  const chosen = chosenOf(data.lists.recognition)
  return data.lists.recognition.map((entry): VoiceCard => {
    const key = `recognition:${entry.id}`
    const state = entryState(
      // Off is what the others are by nature here, so it is not said.
      {
        list: "recognition",
        entry: { ...entry, enabled: true },
        data,
        states,
        trial: trials.get(key),
        busy: busy.has(key),
      },
      t,
    )
    return {
      id: entry.id!,
      name: data.names[key] ?? entry.kind,
      // Grok's says where the speech goes, which the engine of that name need not.
      line: [
        t(
          entry.kind !== "grok"
            ? `page.short.${entry.kind}`
            : isGateway(entry.baseURL)
              ? "page.short.grokHearsGateway"
              : "page.short.grokHears",
        ),
        state.text,
      ]
        .filter(Boolean)
        .join(" · "),
      selected: entry.id === chosen,
    }
  })
}

/** A path as it is shown: the home folder as `~`. */
export const shortPath = (path: string) => path.replace(/^\/(Users|home)\/[^/]+(?=\/)/, "~")

/** What is said of an entry under its name, and whether it is a fault. */
export function entryState(
  input: { list: ListName; entry: Entry; data: PageData; states: States; trial?: Trial; busy?: boolean },
  t: Translate,
): { text: string; tone: "weak" | "good" | "bad" } {
  const { list, entry, data, states, trial, busy } = input
  if (busy) return { text: t("page.testing"), tone: "weak" }
  if (trial) {
    if (!trial.ready) return { text: trial.reason ?? t("page.state.failed"), tone: "bad" }
    return {
      text:
        trial.firstSound === undefined
          ? t("page.state.readyIn", { time: seconds(trial.ms) })
          : t("page.state.firstSound", { time: seconds(trial.firstSound) }),
      tone: "good",
    }
  }
  // A voice of the folder says whether it can be used, on or off: its switch says which it is.
  const voice = entry.kind === "voice" || entry.kind === "speaker"
  const wrong = voice ? data.voices?.problems[`${list}:${entry.id}`] : undefined
  if (wrong)
    return {
      text: t(`page.voice.${wrong.code}`, { value: wrong.value ?? "" }),
      tone: entry.enabled === false ? "weak" : "bad",
    }
  if (entry.enabled === false && !voice) return { text: t("page.state.off"), tone: "weak" }
  if (entry.kind === "grok") {
    const why = grokProblem(entry.connection, isGateway(entry.baseURL), data.connections.xai ?? [])
    if (why) return { text: t(`page.grok.${why}`, { name: String(entry.connection ?? "") }), tone: "bad" }
  }
  const found = entry.enabled === false ? undefined : data.found[`${list}:${entry.id}`]
  if (found) {
    const what = found.code === "failed" ? found.reason : t(`page.state.${found.code}`)
    return { text: `${what} · ${clock(found.at)}`, tone: "bad" }
  }
  const state = states[`${list}:${entry.id}`]
  if (state?.lack) return { text: t(`lack.${state.lack}`), tone: "bad" }
  if (state && !state.ready) return { text: state.reason ?? t("page.state.failed"), tone: "bad" }
  if (state) return { text: t("page.state.ready"), tone: voice ? "weak" : "good" }
  return { text: entry.kind === "openai" ? t("page.state.untested") : "", tone: "weak" }
}

/** A search result of the settings leads to the tab it is on. */
export const tabOf = (target: string): Tab => (target === "recognition" || target === "speech" ? target : "general")

export interface PageSource {
  /** A method of the server part. */
  call<T>(method: string, input: Record<string, unknown>, timeout?: number): Promise<T>
  now(): number
  /** Runs something once after a while; a download is looked at again that way. */
  later?(ms: number, run: () => void): () => void
}

/** In seconds. */
const TRIAL_TIMEOUT = 60
/** What was read is asked for again after this long, when the page is looked at. */
const FRESH = 20_000

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

export class Page {
  tab: Tab = "general"
  data: PageData | undefined
  /** The speech model of this computer, and its download. */
  speechModel: SpeechModel | undefined
  private watching: (() => void) | undefined
  states: States = {}
  /** What a try of an entry found, by "list:id" or "draft". */
  trials = new Map<string, Trial>()
  busy = new Set<string>()
  draft: Draft | undefined
  /** What the next press removes: an entry, by "list:id", or all the lists with "reset". */
  removing: string | undefined
  /** What last went wrong, to say on the page. */
  error:
    | {
        key: "page.loadFailed" | "page.saveFailed" | "page.saveUnknown" | "page.required" | "page.conflict"
        detail: string
      }
    | undefined
  private loading: Promise<void> | undefined
  /** Changes go one after another, each made from what the one before it left. */
  private saving: Promise<unknown> = Promise.resolve()
  /** How many are on their way. */
  private pending = 0
  /** Counts the changes that were not taken: what was queued behind one is dropped with it. */
  private generation = 0
  /**
   * What the lists of each revision are now, by the changes of this page's own. A revision is
   * made from what the lists hold, so an edit can bring an earlier one back: the current one
   * has become nothing.
   */
  private became = new Map<string, string>()
  private loadedAt = 0
  private source: PageSource
  private changed: () => void

  constructor(source: PageSource, changed: () => void) {
    this.source = source
    this.changed = changed
  }

  /** Reads the lists, unless they were read a moment ago. */
  async refresh(force = false) {
    if (!force && (this.loading || (this.loadedAt && this.source.now() - this.loadedAt < FRESH))) return
    // What is being read may be from before a change.
    // oxlint-disable-next-line no-await-in-loop -- another may have started meanwhile
    while (this.loading) await this.loading
    this.loadedAt = this.source.now()
    this.loading = this.read()
    await this.loading
    this.loading = undefined
    this.changed()
  }

  private async read() {
    try {
      const data = await this.source.call<PageData>("lists", {})
      // With changes still on their way, what was read is from before them.
      if (!this.pending) {
        this.data = data
        if (data.revision !== undefined) this.became.delete(data.revision)
      }
      if (this.error?.key === "page.loadFailed") this.error = undefined
      this.changed()
      await this.askModel()
      // Some take a moment to answer, so the lists are shown first.
      this.states = (await this.source.call<{ states: States }>("states", {}, TRIAL_TIMEOUT)).states
    } catch (cause) {
      this.error = { key: "page.loadFailed", detail: reasonOf(cause) }
    }
  }

  /** The model pressed on the page, by its row's key. */
  pressed: string | undefined

  /** Shows a model's voices; says which of them it is to be taken with, where it has one that can read. */
  select(row: ModelRow) {
    this.pressed = row.key
    this.refused = undefined
    this.removing = undefined
    this.adding = undefined
    this.changed()
    return this.data && voiceFor(row, this.data)
  }

  /** An added model is removed at the second press. Its folder stays. */
  removeModel(folder: string) {
    const key = `model:${folder}`
    if (this.removing !== key) {
      this.removing = key
      return this.changed()
    }
    this.removing = undefined
    void this.askModel("reset", folder)
  }

  /** What was to be removed stays. */
  keep() {
    this.removing = undefined
    this.changed()
  }

  /** A recording being added: the file picked, and why it was last refused. */
  adding: { file?: string; refused?: { code: string; value?: string }; busy?: boolean } | undefined

  addingVoice(file?: string) {
    this.adding = { file: file ?? this.adding?.file }
    this.removing = undefined
    this.draft = undefined
    this.changed()
  }

  stopAdding() {
    this.adding = undefined
    this.changed()
  }

  /** Copies the recording picked into the voices folder with its words. It is not chosen by that. */
  async addVoice(words: string) {
    const held = this.adding
    if (!held?.file || held.busy) return false
    held.busy = true
    this.changed()
    let answer: { added?: string; refused?: string; value?: string }
    try {
      answer = await this.source.call("addVoice", { file: held.file, words })
    } catch (cause) {
      answer = { refused: "failed", value: reasonOf(cause) }
    }
    if (answer.refused || !answer.added) {
      this.adding = { file: held.file, refused: { code: answer.refused ?? "failed", value: answer.value } }
      this.changed()
      return false
    }
    this.adding = undefined
    await this.refresh(true)
    return true
  }

  /** Why the folder last picked was not taken. It stays until another choice, or the page is left. */
  refused: SpeechModel["refused"]

  /** Has the host draw the page again; set by the one that draws it. */
  redraw: (() => void) | undefined
  private seen = false
  private unwatch: (() => void) | undefined

  drawn() {
    this.seen = true
  }

  /**
   * Nothing says that the page was closed. While a refusal is up the page is asked to be drawn,
   * and one that is not drawn has been left.
   */
  private watchRefusal() {
    this.unwatch?.()
    this.unwatch = undefined
    if (!this.refused || !this.redraw) return
    this.seen = false
    this.redraw()
    this.unwatch = this.source.later?.(500, () => (this.seen ? this.watchRefusal() : this.dismiss()))
  }

  dismiss() {
    this.refused = undefined
    this.changed()
  }

  /** A picked folder that waits to be told it may take another's place. */
  replacing: Replacing | undefined

  /** Says yes or no to that. */
  async replace(yes: boolean) {
    const held = this.replacing
    this.replacing = undefined
    if (yes && held) await this.askModel("choose", held.folder, true)
    else this.changed()
  }

  /** The address being typed for the model to be fetched from; none when none is being. */
  mirror: string | undefined

  /** Takes an address as the source. One that is not an address is left to be put right. */
  async useSource(address: string) {
    if (!/^https?:\/\/[^/\s]+/.test(address.trim())) return this.changed()
    this.mirror = undefined
    await this.askModel("from", address.trim())
  }

  /** Takes another source and fetches from it. */
  async downloadFrom(address: string) {
    await this.askModel("from", address)
    await this.askModel("download")
  }

  /** Asks about the speech model, or has something done about it. */
  async askModel(
    action: "state" | "download" | "cancel" | "choose" | "reset" | "from" | "to" = "state",
    value?: string,
    replace?: boolean,
  ) {
    const before = this.speechModel
    if (action === "choose") {
      this.refused = undefined
      this.replacing = undefined
    }
    let failed = false
    try {
      const input = value ? { [action === "from" ? "endpoint" : "folder"]: value } : {}
      const answer = await this.source.call<SpeechModel>("model", { action, ...input, ...(replace ? { replace } : {}) })
      if (typeof answer?.supported !== "boolean") return
      this.speechModel = answer
      if (action === "choose") {
        this.refused = answer.refused
        this.replacing = answer.replaces
        this.watchRefusal()
      }
    } catch (cause) {
      failed = action !== "state"
      // Reading the lists again takes a failure to load back, and would take this one with it.
      this.error = failed
        ? { key: "page.saveUnknown", detail: "" }
        : { key: "page.loadFailed", detail: reasonOf(cause) }
    }
    this.watching?.()
    this.watching = undefined
    if (this.speechModel?.work) this.watching = this.source.later?.(1_000, () => void this.askModel())
    this.changed()
    // What the voices can be spoken with has changed.
    const settled = before?.work && !this.speechModel?.work
    // A folder picked to save into may hold the model already.
    if (settled || (!failed && (action === "choose" || action === "reset" || action === "to"))) await this.refresh(true)
  }

  show(tab: Tab) {
    this.tab = tab
    this.refused = undefined
    this.removing = undefined
    this.changed()
    // The server part may not have been up yet when the page was first looked at.
    if (this.error?.key === "page.loadFailed") void this.refresh(true)
  }

  /** Stores a change made from the lists of this revision. False when it was not taken. */
  private save(input: Record<string, unknown>, from = this.data?.revision) {
    const generation = this.generation
    this.pending++
    const next = this.saving.then(() => generation === this.generation && this.store(input, from))
    this.saving = next
    return next
  }

  private async store(input: Record<string, unknown>, from: string | undefined) {
    type Answer = { saved: boolean; reason?: string; conflict?: boolean; revision?: string }
    // A change made before this page's own last one was taken goes on from what that one left.
    const revision = from === undefined ? from : (this.became.get(from) ?? from)
    let answer: Answer
    try {
      answer = await this.source.call<Answer>("save", { ...input, revision })
    } catch {
      // What a call fails with names no cause: there is nothing in it for the user.
      answer = { saved: false }
    }
    if (!answer.saved) {
      this.generation++
      this.pending = 0
      this.error = answer.conflict
        ? { key: "page.conflict", detail: "" }
        : answer.reason
          ? { key: "page.saveFailed", detail: answer.reason }
          : { key: "page.saveUnknown", detail: "" }
      await this.refresh(true)
      return false
    }
    this.pending--
    if (revision !== undefined && answer.revision && answer.revision !== revision) {
      for (const [older, now] of this.became) if (now === revision) this.became.set(older, answer.revision)
      this.became.set(revision, answer.revision)
      this.became.delete(answer.revision)
    }
    if (this.data && answer.revision) this.data = { ...this.data, revision: answer.revision }
    this.error = undefined
    // What was tried may not be what is there now.
    this.trials.clear()
    if (this.pending) this.changed()
    else await this.refresh(true)
    return true
  }

  private write(list: ListName, entries: Entry[]) {
    if (!this.data) return Promise.resolve(false)
    this.removing = undefined
    const lists = { ...this.data.lists, [list]: entries }
    this.data = { ...this.data, lists }
    this.changed()
    return this.save({ lists })
  }

  toggle(list: ListName, id: string, enabled: boolean) {
    const entries = this.data?.lists[list] ?? []
    const next = entries.slice()
    const at = next.findIndex((entry) => entry.id === id)
    if (at >= 0) next[at] = Object.assign({}, next[at], { enabled })
    return this.write(list, next)
  }

  /** Puts one in use and no other; every entry keeps its place. */
  use(list: "recognition" | "speech", id: string) {
    const entries = this.data?.lists[list] ?? []
    if (!entries.some((entry) => entry.id === id)) return Promise.resolve(false)
    // What is shown are not the stored lists: a pick would put these in their place.
    if (this.data?.unreadable) {
      this.error = { key: "page.saveFailed", detail: this.data.problem ?? "" }
      this.changed()
      return Promise.resolve(false)
    }
    return this.write(list, choose(entries, id))
  }

  /** Whether the system's voice reads what the chosen one cannot. */
  standIn(on: boolean) {
    if (!this.data) return Promise.resolve(false)
    const lists = { ...this.data.lists, systemVoice: on }
    this.data = { ...this.data, lists }
    this.changed()
    return this.save({ lists })
  }

  move(list: ListName, id: string, by: -1 | 1) {
    return this.write(list, move(this.data?.lists[list] ?? [], id, by))
  }

  /** The first press asks, the second removes. */
  remove(list: ListName, id: string) {
    if (this.removing !== `${list}:${id}`) {
      this.removing = `${list}:${id}`
      this.changed()
      return Promise.resolve(false)
    }
    const entries = this.data?.lists[list] ?? []
    return this.write(
      list,
      entries.filter((entry) => entry.id !== id),
    )
  }

  edit(list: ListName, kind: string, id?: string) {
    this.adding = undefined
    this.draft = draftOf(
      list,
      kind,
      this.data?.lists[list].find((entry) => entry.id === id),
    )
    this.draft.revision = this.data?.revision
    this.removing = undefined
    this.error = undefined
    this.trials.delete("draft")
    this.changed()
  }

  set(name: string, value: string) {
    if (!this.draft || this.draft.values[name] === value) return
    this.draft.values[name] = value
    this.trials.delete("draft")
    this.changed()
  }

  /** Picks the way to Grok of the entry being written. */
  way(way: Way) {
    const { draft, data } = this
    if (!draft || !data || wayOf(draft, data) === way) return
    const all = data.connections.xai ?? []
    const first = all.find((each) => takes(way, each))
    draft.way = way
    // Naming none starts with the active one: where that is of another kind, one is named.
    draft.values.connection = way !== "gateway" && first && first !== all[0] ? first.label : ""
    this.trials.delete("draft")
    this.changed()
  }

  cancel() {
    this.draft = undefined
    this.error = undefined
    this.changed()
  }

  /** Says which fields are still empty. */
  private complete(draft: Draft) {
    const missing = missingOf(draft)
    if (!missing.length) return true
    this.error = { key: "page.required", detail: missing.join(",") }
    this.changed()
    return false
  }

  async commit() {
    const { draft, data } = this
    if (!draft || !data || !this.complete(draft)) return
    const entry = entryOf(draft, data.lists)
    const entries = data.lists[draft.list]
    const next = draft.id ? entries.map((each) => (each.id === draft.id ? entry : each)) : [...entries, entry]
    // The form stays, with what was typed, until the server has taken it.
    if (await this.save({ lists: { ...data.lists, [draft.list]: next } }, draft.revision)) {
      this.draft = undefined
      this.changed()
    }
  }

  /** Back to the plugin options, which gives up the stored lists: the first press asks. */
  reset() {
    if (this.removing !== "reset") {
      this.removing = "reset"
      this.changed()
      return Promise.resolve(false)
    }
    this.removing = undefined
    this.draft = undefined
    return this.save({ reset: true })
  }

  private async attempt(key: string, method: "test" | "play", input: Record<string, unknown>) {
    if (this.busy.has(key)) return
    this.busy.add(key)
    this.trials.delete(key)
    this.changed()
    let trial: Trial
    try {
      trial = await this.source.call<Trial>(method, input, TRIAL_TIMEOUT)
    } catch (cause) {
      trial = { ready: false, reason: reasonOf(cause), ms: 0 }
    }
    this.busy.delete(key)
    this.trials.set(key, trial)
    this.changed()
  }

  /** The entry as it is being written, or as it is stored. */
  private written(list: ListName, id: string | undefined) {
    if (id === undefined) return this.draft && this.complete(this.draft) && entryOf(this.draft, this.data!.lists)
    return this.data?.lists[list].find((entry) => entry.id === id)
  }

  test(list: ListName, id?: string) {
    const value = this.written(list, id)
    if (!value) return Promise.resolve()
    return this.attempt(id === undefined ? "draft" : `${list}:${id}`, "test", { entry: { list, value } })
  }

  play(id?: string) {
    const entry = this.written("speech", id)
    if (!entry) return Promise.resolve()
    return this.attempt(id === undefined ? "draft" : `speech:${id}`, "play", { entry })
  }
}

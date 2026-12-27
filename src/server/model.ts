/**
 * What local reading aloud needs on this computer: the speech model, found or fetched when it
 * is asked for, and the Python environment that runs it. Nothing is fetched by itself.
 */
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from "node:fs"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { fileUrl, HUGGING_FACE, sourceName } from "../../gui/sources"
import { Different, Stalled, Unreachable, download } from "./download"
import { proxyEnvironment, withoutPasswords, type ProxySources } from "./proxy"

export interface Manifest {
  repo: string
  revision: string
  files: { path: string; size: number; sha256: string }[]
}

const file = (name: string, size: number, sha256: string) => ({ path: name, size, sha256 })

export const DEFAULT_MODEL: Manifest = {
  repo: "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit",
  revision: "e7dd0585652209fa0d7783659aad4e8a324de11c",
  files: [
    file("config.json", 5522, "b14fba6bfd391968876248b843b095696b0188187a3d774a3bddc32544d15627"),
    file("generation_config.json", 245, "f1b90b4513f3b34c62851049e2492d7b4c5940daf1276f89c82b8ef04127f3aa"),
    file("merges.txt", 1671839, "599bab54075088774b1733fde865d5bd747cbcc7a547c5bc12610e874e26f5e3"),
    file("model.safetensors.index.json", 78070, "9592a7c0ac3261a6211978416ef1796d3841225ac0ff0f9d6bfb5d1a6b49e5e9"),
    file("preprocessor_config.json", 127, "efdde1022ea9d76928bf7a9cd53139138f5ba2e466e837f08f6105ab1af1c119"),
    file("tokenizer_config.json", 7344, "dc3c31c3bdaedd5016382bb3cbe07323026775ad51f5a4fb564505992ae4a670"),
    file("vocab.json", 2776833, "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"),
    file("speech_tokenizer/config.json", 2336, "ee65bb901c876664ab8707c487157aa1a6ee57c65969b28fb5ec9dc211e68167"),
    file("speech_tokenizer/configuration.json", 76, "6bc26d64eb5024b4d1dab5a52371958b429256d6c9d59787f1f5294a54e0cebd"),
    file(
      "speech_tokenizer/preprocessor_config.json",
      234,
      "fcb3805e597e786d4067706e602f6688524640f8d3396790e2e09b5942fcbdfb",
    ),
    file("model.safetensors", 2417320525, "b965c581ccf6aa852a4124feeb7a8a111542ee7b213139368b4cc7ba7fd4728b"),
    file(
      "speech_tokenizer/model.safetensors",
      682293092,
      "836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258",
    ),
  ],
}

/** The room the environment takes, and what is left free besides. */
const ENVIRONMENT = 1e9
const SPARE = 5e8

const ROOT = path.resolve(import.meta.dir, "..", "..")

/** Where the model is fetched from, and what says so: the page, the option, the environment, or nothing. */
export function sourceOf(chosen?: string, option?: string, environment = process.env.HF_ENDPOINT) {
  const address = (chosen || option || environment || HUGGING_FACE).replace(/\/+$/, "")
  const by = chosen ? "page" : option ? "option" : environment ? "env" : "default"
  return { address, by } as const
}

/** What the service imports: without these the environment is not whole. */
const PACKAGES = ["mlx", "mlx_audio", "numpy", "transformers"]

export const SUPPORTED = process.platform === "darwin" && process.arch === "arm64"

export const sizeOf = (manifest: Manifest) => manifest.files.reduce((total, each) => total + each.size, 0)

function dataDirectory() {
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "opencode-sayso", "models")
}

/** Where Hugging Face's own tools keep what they fetched. */
function hubCaches() {
  const { HF_HUB_CACHE, HF_HOME } = process.env
  return [
    ...(HF_HUB_CACHE ? [HF_HUB_CACHE] : []),
    ...(HF_HOME ? [path.join(HF_HOME, "hub")] : []),
    path.join(os.homedir(), ".cache", "huggingface", "hub"),
  ]
}

/** An app started from the Dock has few directories on its PATH. */
function findUv() {
  const home = os.homedir()
  return (
    Bun.which("uv") ??
    [
      path.join(home, ".local", "bin", "uv"),
      "/opt/homebrew/bin/uv",
      "/usr/local/bin/uv",
      path.join(home, ".cargo", "bin", "uv"),
    ].find((each) => existsSync(each))
  )
}

/** Free room on the disk that holds this directory, or the nearest one that is there. */
function freeAt(directory: string) {
  let at = directory
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at)
  const disk = statfsSync(at)
  return disk.bavail * disk.bsize
}

const sized = (name: string, size: number) => statSync(name, { throwIfNoEntry: false })?.size === size

export interface ModelsSource {
  manifest?: Manifest
  /** Where what is fetched is kept. */
  directory?: string
  /** The plugin's checkout, whose `local/` is the environment. */
  root?: string
  caches?: string[]
  uv?: () => string | undefined
  free?: (directory: string) => number
  supported?: boolean
  stall?: number
  proxy?: ProxySources
}

export type FailureCode = "stalled" | "download" | "differs" | "disk" | "env" | "noUv" | "folder"
export interface Failure {
  code: FailureCode
  detail?: string
  /** Who was being fetched from. */
  source?: string
}
export interface Work {
  step: "env" | "model"
  percent?: number
  source?: string
  /** Where the model is being saved. */
  folder?: string
}

export class Models {
  private under: (Work & { abort: AbortController }) | undefined
  private failed: Failure | undefined
  /** The making before, which may still be ending after it was given up. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(private readonly source: ModelsSource = {}) {}

  get manifest() {
    return this.source.manifest ?? DEFAULT_MODEL
  }

  get supported() {
    return this.source.supported ?? SUPPORTED
  }

  /** Where what is fetched is kept unless another folder was picked. */
  get folder() {
    return this.source.directory ?? dataDirectory()
  }

  private destination(folder = this.folder) {
    const { repo, revision } = this.manifest
    return path.join(folder, `${repo.split("/")[1]}@${revision.slice(0, 7)}`)
  }

  /** A download into this folder was begun and not finished. */
  begun(folder?: string) {
    const at = this.destination(folder)
    return (
      !this.whole(at) &&
      this.manifest.files.some(
        (each) => existsSync(path.join(at, each.path)) || existsSync(path.join(at, `${each.path}.part`)),
      )
    )
  }

  private whole(directory: string) {
    return this.manifest.files.every((each) => sized(path.join(directory, each.path), each.size))
  }

  /**
   * The default model where it is: fetched by the plugin, into the folder picked or its own, or
   * lying in a Hugging Face cache.
   */
  async found(folder?: string): Promise<{ directory: string; source: "downloaded" | "cache" } | undefined> {
    const own = [...(folder ? [this.destination(folder)] : []), this.destination()].find((at) => this.whole(at))
    if (own) return { directory: own, source: "downloaded" }
    const { repo, revision } = this.manifest
    for (const cache of this.source.caches ?? hubCaches()) {
      const directory = path.join(cache, `models--${repo.replaceAll("/", "--")}`, "snapshots", revision)
      if (this.whole(directory)) return { directory, source: "cache" }
    }
    return undefined
  }

  /**
   * There from before `uv sync` begins until it has ended well, beside the environment so that
   * making that anew does not take it away.
   */
  private get unfinished() {
    return path.join(this.source.root ?? ROOT, "local", ".venv.incomplete")
  }

  /** Whether the environment that runs a model is there, and whole. */
  environment() {
    if (existsSync(this.unfinished)) return false
    const venv = path.join(this.source.root ?? ROOT, "local", ".venv")
    if (!existsSync(path.join(venv, "bin", "python"))) return false
    const lib = path.join(venv, "lib")
    const version = existsSync(lib) ? readdirSync(lib).find((each) => each.startsWith("python")) : undefined
    return !!version && PACKAGES.every((each) => existsSync(path.join(lib, version, "site-packages", each)))
  }

  hasUv() {
    return !!(this.source.uv ?? findUv)()
  }

  work(): Work | undefined {
    if (!this.under) return undefined
    const { abort: _, ...work } = this.under
    return work
  }

  failure() {
    return this.failed
  }

  /**
   * Makes what is missing: the environment, then the model unless `model` says that one is
   * there. It goes on by itself; `work` and `failure` tell of it.
   */
  async start(
    options: {
      endpoint?: string
      /** Tried once where the first cannot be reached or stalls. */
      fallback?: string
      folder?: string
      model?: boolean
      environment?: boolean
    } = {},
  ) {
    if (this.under || !this.supported) return
    this.failed = undefined
    const under: NonNullable<Models["under"]> = { step: "env", abort: new AbortController() }
    this.under = under
    const environment = options.environment === false || this.environment()
    const model = options.model !== false && !(await this.found(options.folder))
    if (model) under.folder = this.destination(options.folder)
    // Two at once would write over each other's files.
    const made = this.last.then(() => this.make(under, { ...options, environment: !environment, model }))
    this.last = made.catch(() => undefined)
    void made
      .catch((cause: unknown) => {
        if (under.abort.signal.aborted) return
        const code =
          cause instanceof Failed
            ? cause.code
            : cause instanceof Stalled
              ? "stalled"
              : cause instanceof Different
                ? "differs"
                : under.step === "env"
                  ? "env"
                  : "download"
        const detail = withoutPasswords(cause instanceof Error ? cause.message : String(cause))
        this.failed = { code, ...(detail ? { detail } : {}), ...(under.source ? { source: under.source } : {}) }
      })
      .finally(() => {
        if (this.under === under) this.under = undefined
      })
  }

  cancel() {
    this.failed = undefined
    this.under?.abort.abort()
    this.under = undefined
  }

  private async make(
    under: NonNullable<Models["under"]>,
    wanted: { environment: boolean; model: boolean; endpoint?: string; fallback?: string; folder?: string },
  ) {
    under.abort.signal.throwIfAborted()
    const uv = (this.source.uv ?? findUv)()
    if (wanted.environment && !uv) throw new Failed("noUv")
    const destination = this.destination(wanted.folder)
    // A disk that is not connected is not to be made up on another one.
    if (wanted.model && wanted.folder && !existsSync(wanted.folder)) throw new Failed("folder")
    const left = wanted.model
      ? this.manifest.files.filter((each) => !sized(path.join(destination, each.path), each.size))
      : []
    const begun = left.reduce(
      (total, each) =>
        total + (statSync(path.join(destination, `${each.path}.part`), { throwIfNoEntry: false })?.size ?? 0),
      0,
    )
    const model = left.reduce((total, each) => total + each.size, 0) - begun
    const environment = wanted.environment ? ENVIRONMENT : 0
    // The environment is beside the plugin: on another disk, maybe, than a folder that was picked.
    const rooms = wanted.folder
      ? [
          [destination, model],
          [this.source.root ?? ROOT, environment],
        ]
      : [[destination, model + environment]]
    const free = this.source.free ?? freeAt
    for (const [at, needed] of rooms as [string, number][])
      if (needed && free(at) < needed + SPARE) throw new Failed("disk", `${(needed / 1e9).toFixed(1)} GB`)
    if (wanted.environment) await this.sync(uv!, under.abort.signal)
    if (!left.length) return

    under.step = "model"
    under.percent = 0
    const { repo, revision } = this.manifest
    const total = sizeOf(this.manifest)
    let done = total - left.reduce((sum, each) => sum + each.size, 0)
    let from = sourceOf(undefined, wanted.endpoint).address
    let { fallback } = wanted
    under.source = sourceName(from)
    mkdirSync(destination, { recursive: true })
    for (const each of left) {
      const fetched = () =>
        download(path.join(destination, each.path), {
          url: fileUrl(from, repo, revision, each.path),
          sha256: each.sha256,
          signal: under.abort.signal,
          stall: this.source.stall,
          proxy: this.source.proxy,
          progress: (percent) => (under.percent = Math.floor((done * 100 + each.size * percent) / total)),
        })
      // oxlint-disable-next-line no-await-in-loop -- one file after another
      await fetched().catch((cause: unknown) => {
        if (!(cause instanceof Unreachable) || !fallback || under.abort.signal.aborted) throw cause
        // Once, and for the files after it too. What was fetched of this one stays.
        from = fallback
        fallback = undefined
        under.source = sourceName(from)
        return fetched()
      })
      done += each.size
      under.percent = Math.floor((done * 100) / total)
    }
  }

  /** `uv sync` of the checkout's `local/`, which fetches Python too when there is none. */
  private async sync(uv: string, signal: AbortSignal) {
    signal.throwIfAborted()
    mkdirSync(path.dirname(this.unfinished), { recursive: true })
    writeFileSync(this.unfinished, "")
    const proxy = await proxyEnvironment(this.source.proxy)
    signal.throwIfAborted()
    // Not `--locked`: that refuses the lock where a package index of the user's own is set.
    const child = Bun.spawn([uv, "sync", "--project", path.join(this.source.root ?? ROOT, "local"), "--frozen"], {
      stdout: "ignore",
      stderr: "pipe",
      env: { ...process.env, ...proxy, VIRTUAL_ENV: undefined },
    })
    const stop = () => child.kill()
    signal.addEventListener("abort", stop)
    try {
      const said = await new Response(child.stderr).text()
      if ((await child.exited) !== 0) throw new Failed("env", said.trim().split("\n").pop()?.slice(0, 200))
      signal.throwIfAborted()
      rmSync(this.unfinished, { force: true })
    } finally {
      signal.removeEventListener("abort", stop)
    }
  }
}

class Failed extends Error {
  constructor(
    readonly code: FailureCode,
    detail = "",
  ) {
    super(detail)
  }
}

/** The one for this server: a download goes on whichever project asked for it. */
export const models = new Models()

export type ModelProblem =
  | "notFolder"
  | "noConfig"
  | "notQwen"
  | "voiceDesign"
  | "noSpeakers"
  | "incomplete"
  /** Chosen as a Base model, it holds another now. */
  | "notBase"
export type Inspected =
  | { kind: "base"; family?: "drama3" }
  | { kind: "custom"; speakers: string[] }
  | { problem: ModelProblem }

/** Which family a folder's model is of, where it is not Qwen3-TTS. */
export function familyOf(folder: string) {
  try {
    const config = JSON.parse(readFileSync(path.join(folder, "config.json"), "utf8")) as { model_type?: string }
    return config.model_type === "fish_drama3" ? ("drama3" as const) : undefined
  } catch {
    return undefined
  }
}

/** Whether a safetensors file is as long as its own header says: one half copied is not. */
function wholeWeights(tensorsFile: string) {
  let handle: number | undefined
  try {
    const size = statSync(tensorsFile).size
    handle = openSync(tensorsFile, "r")
    const length = Buffer.alloc(8)
    readSync(handle, length, 0, 8, 0)
    const header = Buffer.alloc(Number(length.readBigUInt64LE()))
    if (header.length + 8 > size) return false
    readSync(handle, header, 0, header.length, 8)
    const tensors = Object.values(JSON.parse(header.toString()) as Record<string, { data_offsets?: number[] } | null>)
    // `__metadata__` may be null.
    return size === 8 + header.length + Math.max(0, ...tensors.map((each) => each?.data_offsets?.[1] ?? 0))
  } catch {
    return false
  } finally {
    if (handle !== undefined) closeSync(handle)
  }
}

/** The type most of a safetensors file's tensors are kept in. */
function tensorType(tensorsFile: string) {
  let handle: number | undefined
  try {
    handle = openSync(tensorsFile, "r")
    const length = Buffer.alloc(8)
    readSync(handle, length, 0, 8, 0)
    const size = Number(length.readBigUInt64LE())
    if (size > 1e8) return undefined
    const header = Buffer.alloc(size)
    readSync(handle, header, 0, size, 8)
    const counts = new Map<string, number>()
    for (const each of Object.values(JSON.parse(header.toString()) as Record<string, { dtype?: string }>))
      if (each.dtype) counts.set(each.dtype, (counts.get(each.dtype) ?? 0) + 1)
    const [most] = [...counts].toSorted(([, a], [, b]) => b - a)
    return most && ({ BF16: "bf16", F16: "fp16", F32: "fp32" } as Record<string, string>)[most[0]]
  } catch {
    return undefined
  } finally {
    if (handle !== undefined) closeSync(handle)
  }
}

function weightsIn(directory: string) {
  try {
    return readdirSync(directory)
      .filter((each) => each.endsWith(".safetensors"))
      .map((each) => path.join(directory, each))
  } catch {
    return []
  }
}

/** What a model's folder says of it: how its weights are kept, and how much they are. */
export function factsOf(folder: string): { precision?: string; bytes?: number; family?: "drama3" } {
  const own = weightsIn(folder)
  if (!own.length) return {}
  const bytes = [...own, ...weightsIn(path.join(folder, "speech_tokenizer"))].reduce(
    (total, each) => total + (statSync(each, { throwIfNoEntry: false })?.size ?? 0),
    0,
  )
  let bits: number | undefined
  try {
    bits = (JSON.parse(readFileSync(path.join(folder, "config.json"), "utf8")) as { quantization?: { bits?: number } })
      .quantization?.bits
  } catch {
    // The weights still say their size.
  }
  const precision = bits ? `${bits}-bit` : tensorType(own[0])
  const family = familyOf(folder)
  return { ...(precision ? { precision } : {}), bytes, ...(family ? { family } : {}) }
}

/** Whether every weight file is there and whole: those the index names, where there is one. */
function weights(folder: string) {
  try {
    const index = path.join(folder, "model.safetensors.index.json")
    const names = existsSync(index)
      ? Object.values((JSON.parse(readFileSync(index, "utf8")) as { weight_map: Record<string, string> }).weight_map)
      : readdirSync(folder).filter((each) => each.endsWith(".safetensors"))
    return names.length > 0 && [...new Set(names)].every((each) => wholeWeights(path.join(folder, each)))
  } catch {
    return false
  }
}

/** Whether a model's folder has all that is read from it. */
function complete(directory: string) {
  const there = (...names: string[]) => names.every((name) => existsSync(path.join(directory, name)))
  return (
    weights(directory) &&
    weights(path.join(directory, "speech_tokenizer")) &&
    there("speech_tokenizer/config.json", "tokenizer_config.json") &&
    (there("vocab.json", "merges.txt") || there("tokenizer.json"))
  )
}

/** What a folder holds, by its config.json. */
export async function inspect(directory: string): Promise<Inspected> {
  if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return { problem: "notFolder" }
  let config: { model_type?: string; tts_model_type?: string; talker_config?: { spk_id?: object } }
  try {
    config = JSON.parse(await readFile(path.join(directory, "config.json"), "utf8"))
  } catch {
    return { problem: "noConfig" }
  }
  if (config?.model_type === "fish_drama3") {
    // It comes without an index of its weights, and with its codec beside them.
    const whole =
      weights(directory) &&
      ["codec.safetensors", "tokenizer.json"].every((name) => existsSync(path.join(directory, name)))
    return whole ? { kind: "base", family: "drama3" } : { problem: "incomplete" }
  }
  if (config?.model_type !== "qwen3_tts") return { problem: "notQwen" }
  const type = config.tts_model_type ?? "base"
  if (type === "voice_design") return { problem: "voiceDesign" }
  if (type !== "base" && type !== "custom_voice") return { problem: "notQwen" }
  if (!complete(directory)) return { problem: "incomplete" }
  if (type === "base") return { kind: "base" }
  const speakers = Object.keys(config.talker_config?.spk_id ?? {})
  return speakers.length ? { kind: "custom", speakers } : { problem: "noSpeakers" }
}

function foldersIn(directory: string) {
  try {
    return readdirSync(directory)
      .filter((each) => !each.startsWith("."))
      .map((each) => path.join(directory, each))
  } catch {
    return []
  }
}

/**
 * What a picked folder holds, and where. One without a config.json is looked into: the one
 * model inside it, or in the snapshots of a Hugging Face cache's folder, is taken.
 */
export async function locate(picked: string): Promise<(Inspected | { problem: "several" }) & { folder: string }> {
  const own = await inspect(picked)
  if (!("problem" in own) || own.problem !== "noConfig") return { ...own, folder: picked }
  const cached = path.basename(picked).startsWith("models--")
  const inside = foldersIn(cached ? path.join(picked, "snapshots") : picked).filter((each) =>
    existsSync(path.join(each, "config.json")),
  )
  const held = await Promise.all(inside.map(async (folder) => Object.assign(await inspect(folder), { folder })))
  const usable = held.filter((each) => !("problem" in each))
  if (usable.length === 1) return usable[0]
  if (usable.length) return { problem: "several", folder: picked }
  // What is wrong with the only one there is says more than that the outer folder has no config.
  return held.length === 1 ? { ...held[0], folder: picked } : { ...own, folder: picked }
}

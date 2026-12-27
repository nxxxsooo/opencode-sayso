/**
 * "Only my voice": whether what the microphone picked up was said by the user, once they have
 * read something aloud for the call to know their voice by. Of that reading a vector is kept
 * and no sound. A stretch is held back only when it is clearly someone else: in doubt, and
 * when it is too short to tell, it is let through.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import path from "node:path"

import { download, sha256, Stalled, type Download } from "./download"
import { SAMPLE_RATE } from "./realtime"
import { startRelay, type Relay } from "./relay"
import { alike, embedder, unit, type Embedder } from "./voice"

/** The speaker model: CAM++ for Chinese and English, published by 3D-Speaker under Apache-2.0. */
export const SPEAKER_MODEL = {
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
  sha256: "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b",
  file: "campplus-zh-en.onnx",
}

/**
 * How alike a stretch has to be to the enrolled voice, by the seconds of speech in it. The
 * figures hold for this model alone.
 */
export const EARS = {
  /** Less speech than this is not judged. */
  least: 1,
  /** From `least` to `long` seconds it is someone else below this. */
  short: 0.25,
  long: 1.5,
  /** And from `long` below this. */
  other: 0.3,
  /** The least speech to know a voice by, in seconds. */
  enrol: 10,
}

export interface Voiceprint {
  /** The model that made it, by its hash: a vector of another says nothing. */
  model: string
  vector: number[]
}

export interface Judgement {
  /** How alike it is to the enrolled voice; absent with too little speech to compare. */
  score?: number
  seconds: number
  /** Clearly someone else: it is not to be sent by itself. */
  other: boolean
}

export function judgement(score: number | undefined, seconds: number): Judgement {
  const least = seconds < EARS.long ? EARS.short : EARS.other
  return {
    ...(score === undefined ? {} : { score }),
    seconds,
    other: score !== undefined && seconds >= EARS.least && score < least,
  }
}

/** Compares a stretch, PCM16 mono at the wire rate, with the enrolled voice. */
export async function judge(speaker: Embedder, print: Voiceprint, pcm: Uint8Array) {
  const { vector, seconds } = await speaker.embed(pcm)
  return judgement(vector && alike(vector, Float32Array.from(print.vector)), seconds)
}

/** The voice of a reading: the mean of its thirds. Rejects when there is too little speech in it. */
export async function enrol(speaker: Embedder, pcm: Uint8Array): Promise<Voiceprint> {
  const third = Math.floor(pcm.length / 6) * 2
  const parts = await Promise.all([0, 1, 2].map((at) => speaker.embed(pcm.subarray(at * third, (at + 1) * third))))
  const seconds = parts.reduce((sum, part) => sum + part.seconds, 0)
  const vectors = parts.flatMap((part) => (part.vector ? [part.vector] : []))
  if (seconds < EARS.enrol || vectors.length < parts.length)
    throw new Error(
      `Only ${seconds.toFixed(0)} seconds of speech in ${(pcm.length / SAMPLE_RATE / 2).toFixed(0)}: read on for longer`,
    )
  const mean = vectors[0].map((_, index) => vectors.reduce((sum, vector) => sum + vector[index], 0))
  return { model: SPEAKER_MODEL.sha256, vector: Array.from(unit(mean)) }
}

/** What was stored, when it is a voice of the model in use. */
export function voiceprint(stored: unknown): Voiceprint | undefined {
  const print = stored as Partial<Voiceprint> | undefined
  if (print?.model !== SPEAKER_MODEL.sha256 || !Array.isArray(print.vector)) return undefined
  if (!print.vector.length || !print.vector.every((value) => Number.isFinite(value))) return undefined
  return { model: print.model, vector: print.vector }
}

/** Where the model comes from, and how long its download may stay silent. */
export type ModelSource = Partial<Pick<Download, "fetcher" | "stall" | "proxy">> & { model?: typeof SPEAKER_MODEL }

const fetched = async (file: string, hash: string) => {
  const there = Bun.file(file)
  return (await there.exists()) && sha256(await there.bytes()) === hash
}

/** The path of the model in `directory`, fetched and checked if it is not there yet. */
export async function speakerModel(
  directory: string,
  options: ModelSource & Pick<Download, "signal" | "progress"> = {},
) {
  const { model = SPEAKER_MODEL, ...how } = options
  const file = path.join(directory, model.file)
  if (!(await fetched(file, model.sha256))) await download(file, { ...how, url: model.url, sha256: model.sha256 })
  return file
}

export type DownloadFailure = "stalled" | "download"

/** A model download under way: one for each file, whoever asked for it. */
interface Fetching {
  percent: number
  /** Who waits for it. The last one to give up ends it. */
  wanted: Set<object>
  abort: AbortController
  done: Promise<unknown>
}

const fetching = new Map<string, Fetching>()
const failures = new Map<string, DownloadFailure>()

/** The longest reading that is taken, in bytes: a minute. */
const LONGEST = SAMPLE_RATE * 2 * 60

export interface EarsSource {
  /** Where the voice and the model are kept: on this computer, and the same for every project. */
  directory: string
  /** For a test: in place of the model. Nothing is downloaded then, unless `fetch` says from where. */
  load?: (signal: AbortSignal) => Promise<Embedder>
  fetch?: ModelSource
}

const PRINT = "voice.json"

/** What a sentence said to try the voice is taken for. */
export type Match = "yes" | "no" | "short"

/** How long what was read is held for him to keep it, in milliseconds. */
const HELD = 120_000

/** Each project's copy of the plugin, asked whether it has a call on. */
const inCall = new Set<() => boolean>()

/** Adds one to be asked; what comes back takes it out again. */
export function callsIn(probe: () => boolean) {
  inCall.add(probe)
  return () => void inCall.delete(probe)
}

export const callOn = () => [...inCall].some((probe) => probe())

/** The readings under way in this server, whichever project asked for them. */
const readings = new Set<Ears>()
/** Counts the calls that have started, and the removals of each voice file. */
let calls = 0
const removals = new Map<string, number>()
/** The voice files a reading is being made into. */
const saving = new Set<string>()
/** How often each voice file, its switch or its saving has changed. */
const changed = new Map<string, number>()
const change = (file: string) => void changed.set(file, (changed.get(file) ?? 0) + 1)

/** A call is starting: nothing that was being read in is kept. */
export function stopReadings() {
  calls++
  for (const each of readings) each.cancel()
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/**
 * The enrolled voice of this computer's user: read in through the audio helper, as a call
 * hears them, and compared with what is said on a call. Off until a voice is enrolled.
 */
export class Ears {
  private speaker: Promise<Embedder> | undefined
  private reading: { relay: Relay; pieces: Uint8Array[]; bytes: number; timer: Timer } | undefined
  private readonly closing = new AbortController()
  /** Counts the readings asked for and given up here. */
  private turn = 0
  /** What waits for the model's download here: the reading being taken, and calls. */
  private readonly forReading = {}
  private readonly forCall = {}

  constructor(private readonly source: EarsSource) {}

  private get model() {
    return path.join(this.source.directory, (this.source.fetch?.model ?? SPEAKER_MODEL).file)
  }

  private async there() {
    if (this.source.load && !this.source.fetch) return true
    return fetched(this.model, (this.source.fetch?.model ?? SPEAKER_MODEL).sha256)
  }

  /** Has the model downloaded, or waits with the others for the download under way. */
  private want(holder: object) {
    const file = this.model
    let under = fetching.get(file)
    if (!under) {
      const abort = new AbortController()
      const next: Fetching = { percent: 0, wanted: new Set(), abort, done: Promise.resolve() }
      failures.delete(file)
      fetching.set(file, next)
      next.done = speakerModel(this.source.directory, {
        ...this.source.fetch,
        signal: abort.signal,
        progress: (percent) => (next.percent = percent),
      })
        .catch((cause: unknown) => {
          if (!abort.signal.aborted) failures.set(file, cause instanceof Stalled ? "stalled" : "download")
          throw cause
        })
        .finally(() => {
          if (fetching.get(file) === next) fetching.delete(file)
        })
      next.done.catch(() => undefined)
      under = next
    }
    under.wanted.add(holder)
    return under.done
  }

  private unwant(holder: object) {
    const under = fetching.get(this.model)
    if (!under?.wanted.delete(holder) || under.wanted.size) return
    fetching.delete(this.model)
    under.abort.abort()
  }

  /** How far the model's download is, or why the last one ended. */
  downloading(): { download?: number; failure?: DownloadFailure } {
    const under = fetching.get(this.model)
    if (under) return { download: under.percent }
    const failure = failures.get(this.model)
    return failure ? { failure } : {}
  }

  private load() {
    const signal = this.closing.signal
    this.speaker ??= (this.source.load?.(signal) ?? embedder(this.model)).catch((cause: unknown) => {
      // Asked for again, it is tried again.
      this.speaker = undefined
      throw cause
    })
    return this.speaker
  }

  private get file() {
    return path.join(this.source.directory, PRINT)
  }

  /** The voice that was read in, whether or not it is switched on. */
  private stored(): (Voiceprint & { off?: boolean }) | undefined {
    try {
      const kept = JSON.parse(readFileSync(this.file, "utf8")) as { off?: boolean }
      const print = voiceprint(kept)
      return print && { ...print, ...(kept.off ? { off: true } : {}) }
    } catch {
      return undefined
    }
  }

  private write(print: Voiceprint & { off?: boolean }) {
    change(this.file)
    mkdirSync(this.source.directory, { recursive: true, mode: 0o700 })
    writeFileSync(this.file, JSON.stringify(print), { mode: 0o600 })
  }

  async enrolled() {
    return !!this.stored()
  }

  /** Whether a voice is read in and switched on. */
  on() {
    const print = this.stored()
    return !!print && !print.off
  }

  /** Switches the judging off, keeping the voice, or on again. */
  setOn(on: boolean) {
    const print = this.stored()
    if (print && !print.off !== on)
      this.write({ model: print.model, vector: print.vector, ...(on ? {} : { off: true }) })
  }

  /**
   * Whether only the user's voice is taken, as it stands now: a voice is read in and switched on,
   * or is being saved. Asked each time a permission is to be decided.
   */
  guarded() {
    return saving.has(this.file) || this.on()
  }

  /** Counts what has changed of "only my voice", for what may not outlast a change. */
  changes() {
    return changed.get(this.file) ?? 0
  }

  /** Readies the model for a call that is starting, so that its first stretch does not wait. */
  async ready() {
    if (!this.guarded()) return
    // Claimed at once: a reading given up as this call starts does not end the download.
    fetching.get(this.model)?.wanted.add(this.forCall)
    if (!(await this.there())) await this.want(this.forCall)
    await this.load()
  }

  /**
   * What the voice of a stretch is taken for; nothing when no voice is enrolled. One that
   * cannot be judged is let through.
   */
  async judge(pcm: Uint8Array, failed?: (reason: string) => void): Promise<Judgement | undefined> {
    const print = this.stored()
    if (!print || print.off) return undefined
    try {
      // What is said does not wait for a download: it goes through unchecked.
      if (!this.speaker && !(await this.there())) {
        void this.ready().catch(() => undefined)
        failed?.("The speaker model is still being downloaded")
        return judgement(undefined, 0)
      }
      return await judge(await this.load(), print, pcm)
    } catch (cause) {
      failed?.(reasonOf(cause))
      return judgement(undefined, 0)
    }
  }

  /** A reading is being held for this project: no call, removal or wait has ended it. */
  holding() {
    return this.reading !== undefined
  }

  /**
   * Takes a reading: the audio helper connects to what is returned and sends the microphone.
   * With the model still to be fetched, it says how far that is instead, to be asked again.
   */
  async start() {
    if (callOn()) throw new Error("A call is on")
    const before = calls
    const turn = ++this.turn
    const wanted = () => {
      if (calls !== before) throw new Error("A call is on")
      if (turn !== this.turn) throw new Error("The reading was given up")
    }
    const there = await this.there()
    wanted()
    if (!there) {
      void this.want(this.forReading).catch(() => undefined)
      return { download: fetching.get(this.model)?.percent ?? 0 }
    }
    await this.load()
    wanted()
    this.drop()
    const pieces: Uint8Array[] = []
    const relay = startRelay({
      audio: (pcm) => {
        const reading = this.reading
        if (!reading || reading.relay !== relay || reading.bytes >= LONGEST) return
        reading.pieces.push(Uint8Array.from(pcm))
        reading.bytes += pcm.length
      },
      closed: () => undefined,
    })
    const timer = setTimeout(() => this.cancel(), HELD)
    timer.unref()
    this.reading = { relay, pieces, bytes: 0, timer }
    readings.add(this)
    return { url: relay.url, token: relay.token }
  }

  /** Makes the voice of what was read and keeps it, and nothing of the sound. */
  async finish() {
    const reading = this.reading
    if (!reading) throw new Error("Nothing is being read in")
    this.cancel()
    const before = removals.get(this.file)
    saving.add(this.file)
    change(this.file)
    try {
      const print = await enrol(await this.load(), Buffer.concat(reading.pieces))
      // Nothing comes between the look and the writing, so that Remove wins.
      if (removals.get(this.file) !== before) throw new Error("The voice was removed meanwhile")
      this.write(print)
    } finally {
      saving.delete(this.file)
      change(this.file)
    }
  }

  /** Says whether what was read is the voice that was read in, and keeps nothing of it. */
  async check(): Promise<Match> {
    const reading = this.reading
    if (!reading) throw new Error("Nothing is being read in")
    this.cancel()
    const print = this.stored()
    if (!print) throw new Error("No voice is read in")
    const { score, seconds, other } = await judge(await this.load(), print, Buffer.concat(reading.pieces))
    if (score === undefined || seconds < EARS.least) return "short"
    return other ? "no" : "yes"
  }

  cancel() {
    this.turn++
    this.drop()
  }

  private drop() {
    this.unwant(this.forReading)
    if (!this.reading) return
    clearTimeout(this.reading.timer)
    this.reading.relay.close()
    this.reading = undefined
    readings.delete(this)
  }

  async remove() {
    removals.set(this.file, (removals.get(this.file) ?? 0) + 1)
    for (const each of readings) each.cancel()
    saving.delete(this.file)
    change(this.file)
    await rm(this.file, { force: true })
  }

  close() {
    this.closing.abort()
    this.unwant(this.forCall)
    this.cancel()
    void this.speaker?.then((speaker) => speaker.close()).catch(() => undefined)
  }
}

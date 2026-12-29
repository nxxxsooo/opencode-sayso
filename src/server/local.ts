/**
 * The local voice: the connection a call uses, made of parts on this side. Speech is cut
 * into stretches here (`vad.ts`), taken down by a recognizer (`recognize.ts`), and texts are
 * spoken by the first speaker that can (`speak.ts`).
 *
 * It reports what a connection to Grok reports and takes the same messages, so `Wire` and
 * `Direct` are the same for both. It never says a stretch is taken in (`committed`): there is
 * no model here that would start an answer of its own, and no speech is thrown away.
 */
import type { CallSettings } from "../shared/rpc"
import { loudness, silero, type Detector } from "./detector"
import type { Judgement } from "./ears"
import { wav } from "./pcm"
import { command, mentions } from "./phrases"
import { QWEN } from "./qwen"
import { ConnectError, SAMPLE_RATE, type GrokEvent, type Upstream } from "./realtime"
import { recognize, usable, type Recognizer } from "./recognize"
import { CutShort, demote, speakWith, type Speaker, SPEAK } from "./speak"
import { stretched } from "./stretch"
import { levels } from "./unheard"
import { Vad } from "./vad"

export const LOCAL = {
  /** How long after the microphone closed its last sound may still be on the way, in milliseconds. */
  cut: 100,
  /** The longest the words of a stretch wait for the check of whose voice it is, once they are in. */
  voice: 300,
  /**
   * How long the recognizers have to say at the start of a call that they can be used, while
   * the text-to-speech service loads: one may have a model of its own to load.
   */
  reach: 10_000,
  /** How long they have for the words of a stretch: less than `DIRECT.words`, so that they are never given up silently. */
  asr: 7_000,
  /** How long a speech output is kept for, at least, after one before it has had its time. */
  turn: 8_000,
  /** How long the speech outputs have at the start where nothing else says. */
  speakers: 60_000,
  /** How long the system's voice is left for, of the time a text has for its first sound. */
  reserve: 3_000,
  /** After so many texts in a row without the chosen voice, the system's reads until the call ends. */
  failures: 2,
  /** How often the call is told that a voice being tried is still loading: less than `WIRE.stall`. */
  keepalive: 5_000,
  /** How long a short sound under the call's own voice has to be taken down, in milliseconds. */
  short: 2_000,
  /** Words heard under the call's own voice are its echo when this share of their pairs is in what it was saying. */
  echo: 0.6,
}

/** One of a list stood in for another. */
export interface Change {
  list: "recognition" | "speech"
  from: string
  /** The entry that `from` names, where it has one. */
  fromID?: string
  to: string
  reason: string
}

export interface LocalConfig {
  /** The recognizers to try, first to last; asked for each stretch, as the choice may change. */
  recognizers(): Recognizer[]
  /** The chosen voice and after it the system's, where that stands in; asked for each text. */
  speakers(): Speaker[]
  /** A voice by the id of its entry, to say one text in without choosing it. */
  speaker?(id: string): Speaker | undefined
  /**
   * What `speakers` or `speaker` hands out is in use until the returned function is called;
   * `preview` names the voice that is being tried.
   */
  hold?(preview?: string): () => void
  /** Ends what `speaker` made. */
  close?(): void
  /** What tells speech from other sound: the Silero detector, or loudness alone (`detector.ts`). */
  detector: "silero" | "loudness"
}

/** A transcript as one line, empty when it is no words. */
export function words(text: string) {
  const line = text
    .replace(/(?<=[\p{Script=Han}，。？！])\s*\n\s*/gu, "")
    .replace(/\s+/g, " ")
    .trim()
  return /[\p{L}\p{N}]/u.test(line) ? line : ""
}

/** The words of a text one by one: a Chinese character, or a run of letters and digits. */
const parts = (text: string) => text.toLowerCase().match(/\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? []

/**
 * Whether `heard` is the call's own voice saying `said`: most of its words, pair by pair, are
 * in that text. One word alone is never taken for it: "stop" is what the user says over a
 * reading, whatever is being read.
 */
export function echoes(heard: string, said: string) {
  const mine = parts(heard)
  if (mine.length < 2) return false
  const theirs = parts(said)
  const pairs = new Set(theirs.slice(1).map((part, index) => `${theirs[index]} ${part}`))
  const found = mine.slice(1).filter((part, index) => pairs.has(`${mine[index]} ${part}`)).length
  return found / (mine.length - 1) >= LOCAL.echo
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const languageFor = (setting: CallSettings["language"]) => (setting === "auto" ? "auto" : setting.split("-")[0])

/**
 * Readies the first of them that can be used. Those that cannot are asked after the others
 * from then on, and each is named. They have until `until` between them: each may take what is
 * there but a turn kept for every one after it.
 */
export async function firstSpeaker(speakers: Speaker[], signal: AbortSignal, until = Date.now() + LOCAL.speakers) {
  const failures: { speaker: Speaker; cause: unknown }[] = []
  const order = speakers.slice()
  for (const [index, speaker] of order.entries()) {
    signal.throwIfAborted()
    const left = Math.max(0, until - Date.now())
    const others = order.length - index - 1
    const share = Math.floor(Math.max(left - others * LOCAL.turn, left / (others + 1)))
    const late = new AbortController()
    const timer = setTimeout(() => late.abort(new Error(`not ready after ${Math.round(share / 1000)} s`)), share)
    const within = AbortSignal.any([signal, late.signal])
    // Also for one that does not stop when it is told to.
    const stopped = new Promise<never>((_, reject) =>
      within.addEventListener("abort", () => reject(within.reason), { once: true }),
    )
    stopped.catch(() => undefined)
    try {
      // One at a time: a service is loaded only when the one before it cannot be used.
      // oxlint-disable-next-line no-await-in-loop
      await Promise.race([speaker.prepare(within), stopped])
      return failures.map((failure): Change => ({
        list: "speech",
        from: failure.speaker.name,
        fromID: failure.speaker.id,
        to: speaker.name,
        reason: reasonOf(failure.cause),
      }))
    } catch (cause) {
      if (signal.aborted) throw cause
      failures.push({ speaker, cause: late.signal.aborted ? late.signal.reason : cause })
      demote(speakers, speaker)
    } finally {
      clearTimeout(timer)
    }
  }
  if (failures.length === 1) throw failures[0].cause
  throw new ConnectError(
    `No speech output can be used: ${failures.map((each) => `${each.speaker.name}: ${reasonOf(each.cause)}`).join("; ")}`,
  )
}

/** What it resolves to, or nothing when that takes longer than this. */
export function inTime<T>(promise: Promise<T>, milliseconds: number) {
  let timer: Timer | undefined
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(resolve, milliseconds)))
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** Nothing can take speech down, so there is no call. */
export class Deaf extends ConnectError {}

export async function connectLocal(input: {
  config: LocalConfig
  /** Quiet after which a stretch of speech is taken as over, in milliseconds. */
  silence: number
  settings: Pick<CallSettings, "language"> & Partial<Pick<CallSettings, "speed" | "autoGain">>
  /** Why the call is on the local voice, to tell the user. */
  why?: NonNullable<Upstream["told"]>[number]
  signal?: AbortSignal
  /** When the call has to be set up by. */
  until?: number
  log?: (entry: Record<string, unknown>) => void
  /** Told whenever one of a list has stood in for another. */
  changed?: (change: Change) => void
  /** The chosen voice, by the id of its entry, gave no sound for a text, or not all of one. */
  failed?: (voice: string, reason: string) => void
  /** Whose voice a stretch is in, when only the user's own is taken (`ears.ts`). */
  judge?: (pcm: Uint8Array) => Promise<Judgement | undefined>
  /** Only the user's own voice is taken. */
  onlyMine?: () => boolean
  detector?: Detector
}): Promise<Upstream> {
  const { config, log } = input
  /** What the user is told as the call starts. */
  const notices: string[] = []
  const told: NonNullable<Upstream["told"]> = input.why ? [input.why] : []
  const hangup = new AbortController()
  const left = input.until === undefined ? LOCAL.reach : Math.max(1, input.until - Date.now())
  const reach = AbortSignal.timeout(Math.min(LOCAL.reach, left))
  const loading = input.signal ? AbortSignal.any([hangup.signal, input.signal]) : hangup.signal
  const speakers = config.speakers()
  const voice = speakers[0]?.name ?? ""
  const silent = () => {
    speakers.forEach((speaker) => speaker.close())
    config.close?.()
  }
  // The recognizers are asked while the text-to-speech service loads.
  const checking = Promise.resolve()
    .then(() => usable(config.recognizers(), input.signal ? AbortSignal.any([reach, input.signal]) : reach))
    .catch((cause: unknown) => new Deaf(`No speech recognition can be used: ${reasonOf(cause)}`))
  let detector = input.detector
  if (!detector && config.detector === "silero")
    detector = await silero().catch((cause: unknown) => {
      notices.push(`The speech detector could not be loaded, so noise may be taken for speech: ${reasonOf(cause)}`)
      return undefined
    })
  detector ??= loudness()
  const ready = await firstSpeaker(speakers, loading, input.until).catch((cause: unknown) =>
    cause instanceof Error ? cause : new Error(String(cause)),
  )
  const checked = await checking
  // Only what cannot listen is no call: one without a voice still takes down and sends.
  if (checked instanceof ConnectError || input.signal?.aborted) {
    detector.close?.()
    silent()
    if (input.signal?.aborted) throw new ConnectError("The call was cancelled")
    throw checked
  }
  if (ready instanceof Error) {
    log?.({ type: "local", unread: reasonOf(ready) })
    told.push({ message: `Nothing can be read aloud: ${reasonOf(ready)}`, code: "readUnavailable" })
  } else
    for (const change of ready) {
      told.push({
        message: `${change.from} cannot speak (${change.reason}), so ${change.to} does.`,
        code: "readInstead",
      })
      input.changed?.(change)
    }
  // One that cannot be used now is not waited for during the call.
  const recognizers = checked.found
  for (const why of checked.missing) {
    const [name, ...reason] = why.split(": ")
    // Before what is wrong with the voice: the strip keeps the last of these.
    told.splice(input.why ? 1 : 0, 0, {
      message: `${name} cannot take speech down (${reason.join(": ")}), so ${recognizers.map((each) => each.name).join(" or ")} does.`,
      code: "hearingInstead",
    })
    input.changed?.({ list: "recognition", from: name, to: recognizers[0].name, reason: reason.join(": ") })
  }
  log?.({
    type: "local",
    detector: detector.name,
    recognizers: recognizers.map((recognizer) => recognizer.name),
    speakers: speakers.map((speaker) => speaker.name),
    missing: checked.missing,
  })
  /** Whose failures are counted: another voice starts afresh, also one of the same name. */
  let counted = { key: speakers[0]?.id ?? voice, id: speakers[0]?.id, name: voice }
  /** Texts in a row the chosen voice gave no sound for. */
  let failures = 0
  /** Said once a call. */
  let stoodIn = false
  if (!(ready instanceof Error) && ready.length) {
    failures = 1
    stoodIn = true
  }

  let language = languageFor(input.settings.language)
  let speed = input.settings.speed ?? 1
  let handlers: Parameters<Upstream["listen"]>[0] | undefined
  let closed = false
  let stretches = 0
  let responses = 0
  /** Where the stretch under way is in the call. */
  let current = ""
  /** Transcripts are reported in the order their stretches were said. */
  let order: Promise<void> = Promise.resolve()
  const speaking = new Map<string, AbortController>()
  /** The texts it was last given to say, and the stretches that began while its voice sounded. */
  let said: string[] = []
  /** The texts another connection left sounding. */
  const recalled: string[] = []
  const under = new Set<string>()
  /** The stretches being recognised. */
  const pending = new Set<string>()
  /** Ends the recognition of the one short sound that may be under way. */
  let glancing: AbortController | undefined
  let shorts = 0

  const emit = (event: GrokEvent) => {
    if (!closed) handlers?.event(event)
  }
  const close = () => {
    if (closed) return
    closed = true
    hangup.abort()
    for (const text of speaking.values()) text.abort()
    silent()
    vad.close()
  }
  /** Who took the last stretch down, to tell the user when that changes. */
  let hearer = recognizers[0].name
  /** Each is told of as taking over only once. */
  const announced = new Set([hearer])
  /** Who may be asked now: those found usable at the start, unless another has been chosen since. */
  const askable = (send: boolean) => {
    const now = config.recognizers()
    const known = now.some((each) => recognizers.some((found) => found.name === each.name))
    return (known ? recognizers : now).filter((each) => send || !each.sends)
  }
  /** `send`: the audio may leave this computer. */
  const transcribe = (pcm: Uint8Array, send: boolean) => {
    let why = ""
    const may = askable(send)
    if (!may.length) return Promise.reject(new Error("no recognizer of this computer can take it down"))
    return recognize(may, wav(pcm), {
      language,
      signal: hangup.signal,
      budget: LOCAL.asr,
      log(entry) {
        log?.(entry)
        if (entry.type === "asr-failed") why = String(entry.detail)
        if (entry.type !== "asr" || entry.by === hearer) return
        const from = hearer
        // Kept on this computer on purpose, which is no failure to tell of.
        if (!send) return
        hearer = String(entry.by)
        if (announced.has(hearer)) return
        announced.add(hearer)
        emit({ kind: "error", message: `${hearer} is taking speech down now.`, code: "hearingInstead" })
        input.changed?.({ list: "recognition", from, to: hearer, reason: why })
      },
    }).then(words)
  }

  /** The words of a stretch are in. */
  const took = (itemID: string, text: string, whose?: Judgement) => {
    pending.delete(itemID)
    // Its own voice, come back through the microphone, is not what the user said.
    const echo = under.delete(itemID) && [...recalled, ...said].some((own) => echoes(text, own))
    if (echo) {
      log?.({ type: "local", echo: itemID, text })
      emit({ kind: "error", message: `Left out, as the call's own voice was heard saying it: ${text}` })
    }
    emit({ kind: "user-transcript", itemID, text: echo ? "" : text, ...(whose ? { voice: whose } : {}) })
  }
  /** They could not be taken down. The call goes on: the stretch is left out, and the user is told to say it again. */
  const missed = (itemID: string, reason: string) => {
    pending.delete(itemID)
    under.delete(itemID)
    log?.({ type: "local", unheard: itemID, reason })
    emit({ kind: "error", message: `Speech recognition failed: ${reason}`, code: "hearingUnavailable" })
    emit({ kind: "user-unheard", itemID })
  }

  /**
   * A sound under the call's own voice too short to stop it for. It is taken down beside the
   * reading, and counts only if it is all of a phrase that stops or hangs up, which is not in
   * what was being read. One at a time: what comes meanwhile is dropped.
   */
  const glance = async (pcm: Uint8Array) => {
    const note = (outcome: string) => log?.({ type: "local", short: pcm.length / ((SAMPLE_RATE * 2) / 1000), outcome })
    if (glancing || pending.size) return note("dropped")
    const stop = (glancing = new AbortController())
    const reading = [...recalled, ...said]
    try {
      const whose = await input.judge?.(pcm).catch(() => undefined)
      const only = !!input.onlyMine?.()
      // With only the user's voice taken, what is not told to be theirs stays on this computer.
      const theirs = whose?.score !== undefined && !whose.other
      const may = askable(!only || theirs)
      if (stop.signal.aborted || whose?.other || !may.length) return note("not taken down")
      const signal = AbortSignal.any([hangup.signal, stop.signal])
      const text = words(await recognize(may, wav(pcm), { language, signal, budget: LOCAL.short }))
      if (stop.signal.aborted) return
      const asked = command(text)
      if (asked !== "hangup" && asked !== "stop") return note("no phrase")
      if (reading.some((each) => mentions(each, text))) return note("in what was read")
      if (only && !theirs) {
        note("whose voice cannot be told")
        return emit({
          kind: "error",
          message: `Too short to tell whose voice it was, so it was not acted on: ${text}`,
        })
      }
      note(asked)
      emit({ kind: "user-phrase", itemID: `local_short_${++shorts}`, text, ...(whose ? { voice: whose } : {}) })
    } catch {
      note("not taken down")
    } finally {
      if (glancing === stop) glancing = undefined
    }
  }

  const vad = new Vad(
    input.silence,
    {
      rejected: (sound) => log?.({ type: "local", rejected: sound }),
      short: (pcm) => void glance(pcm),
      started: (at, own) => {
        // They are speaking: the recognizers are for that.
        glancing?.abort()
        glancing = undefined
        current = `local_${++stretches}`
        if (own) under.add(current)
        emit({ kind: "speech-started", itemID: current, audioStartMs: at })
      },
      stopped: (pcm, at) => {
        const itemID = current
        emit({ kind: "speech-stopped", itemID, audioEndMs: at })
        pending.add(itemID)
        const whose = input.judge?.(pcm).catch(() => undefined)
        // Beside the recognizer, so that it costs no time, except where only the user's voice
        // is taken: nothing leaves this computer until it is told to be theirs.
        const send =
          input.onlyMine?.() && whose
            ? whose.then((each) => each?.score !== undefined && !each.other)
            : Promise.resolve(!input.onlyMine?.())
        const heard = send.then((may) => transcribe(pcm, may))
        heard.catch(() => undefined)
        // Told at once, so that nothing waits for the words of someone else.
        const tell = async () => {
          // Nobody waits for the words of someone else; once they have gone through, it is too late.
          if ((await whose)?.other && pending.delete(itemID)) emit({ kind: "user-other", itemID })
        }
        void tell()
        order = order.then(() =>
          heard.then(
            async (text) => took(itemID, text, whose && (await inTime(whose, LOCAL.voice))),
            (cause: unknown) => missed(itemID, reasonOf(cause)),
          ),
        )
      },
      failed: (cause) => {
        log?.({ type: "local", detector: "loudness", reason: reasonOf(cause) })
        emit({
          kind: "error",
          message: `The speech detector failed, so noise may be taken for speech: ${reasonOf(cause)}`,
        })
      },
    },
    detector,
    levels(input.settings.autoGain).own,
  )

  /** Speaks a text, reporting it the way Grok reports a text it was given to say. */
  const say = async (text: string, preview?: string) => {
    const id = `local_say_${++responses}`
    const stop = new AbortController()
    speaking.set(id, stop)
    said = [...said.slice(-1), text]
    const han = /\p{Script=Han}/u.test(text)
    const all = Array.from(text.trim())
    let shown = 0
    /** The words go along with the sound, about as fast as they are spoken, to tell what of them was heard. */
    const show = (upTo: number) => {
      const next = Math.min(all.length, Math.max(shown, upTo))
      if (next === shown) return
      emit({ kind: "assistant-delta", responseID: id, itemID: id, text: all.slice(shown, next).join("") })
      shown = next
    }
    emit({ kind: "response-created", responseID: id })
    show(1)
    const began = Date.now()
    /** How long its first sound took, and how much sound has come, in bytes. */
    let first: number | undefined
    let bytes = 0
    const release = config.hold?.(preview)
    /** The chosen voice and the system's; or, to try a voice, that one alone. */
    const tried = preview === undefined ? undefined : config.speaker?.(preview)
    let line = preview === undefined ? config.speakers() : tried ? [tried] : []
    const own = line.find((each) => !each.system)
    if (preview === undefined && own && (own.id ?? own.name) !== counted.key) {
      counted = { key: own.id ?? own.name, id: own.id, name: own.name }
      failures = 0
    }
    if (preview === undefined && failures >= LOCAL.failures && line.some((each) => each.system))
      line = line.filter((each) => each.system)
    let by = line[0]?.name ?? ""
    /** The system's voice took this text over. */
    let fell = false
    const failed = (reason: string) => {
      failures++
      input.failed?.(counted.id ?? counted.name, reason)
      // From now on it is the system's, so the voice the call is on is no more the chosen one.
      if (failures === LOCAL.failures)
        input.changed?.({ list: "speech", from: counted.name, fromID: counted.id, to: line.at(-1)!.name, reason })
    }
    const done = () => {
      show(all.length)
      emit({ kind: "assistant-done", itemID: id, text })
      emit({ kind: "response-done", responseID: id, status: "completed" })
    }
    // A voice being tried may have its model to load: it gets that long, and the call is
    // told meanwhile that the text is on its way.
    const loads = preview !== undefined && !!tried?.service
    const waiting = loads
      ? setInterval(() => {
          if (!bytes) emit({ kind: "assistant-delta", responseID: id, itemID: id, text: "" })
        }, LOCAL.keepalive)
      : undefined
    try {
      // A text of nothing but signs has no sound.
      if (/[\p{L}\p{N}]/u.test(text)) {
        // Its own copy: one that failed is asked first again at the next text.
        const made = speakWith([...line], text, {
          signal: stop.signal,
          call: hangup.signal,
          reserve: LOCAL.reserve,
          ...(loads ? { budget: QWEN.load + SPEAK.first } : {}),
          took(speaker, why) {
            by = speaker.name
            fell = true
            log?.({ type: "local", speaker: by, why })
            failed(why)
            if (stoodIn) return
            stoodIn = true
            emit({ kind: "error", message: `${why}. ${by} reads instead.`, code: "readInstead" })
          },
        })
        // No service of the list is relied on to take a speed: the sound is stretched here.
        const sound = stretched(made, speed)
        for await (const pcm of sound) {
          if (stop.signal.aborted) return
          first ??= Date.now() - began
          bytes += pcm.length
          show(Math.floor((bytes / (SAMPLE_RATE * 2)) * (han ? 4.5 : 14)))
          emit({ kind: "audio", responseID: id, itemID: id, audio: Buffer.from(pcm).toString("base64") })
        }
      }
      if (stop.signal.aborted) return
      if (preview === undefined && !fell && bytes && line[0] && !line[0].system) failures = 0
      done()
    } catch (cause) {
      if (stop.signal.aborted) return
      // The call goes on without this text, and the next one is tried again.
      log?.({ type: "local", unread: reasonOf(cause) })
      if (cause instanceof CutShort) {
        if (preview === undefined && line[0] && !line[0].system) failed(reasonOf(cause))
        const message = `${reasonOf(cause)}. It broke off part way.`
        emit({ kind: "error", message, code: "readUnavailable" })
        return emit({ kind: "response-done", responseID: id, status: "broken" })
      }
      // Who says that it was not read is whoever asked for it: not every text needs saying so.
      emit({ kind: "response-done", responseID: id, status: "unread" })
    } finally {
      clearInterval(waiting)
      release?.()
      speaking.delete(id)
      // Sound that takes longer to make than to play has gaps in it.
      log?.({
        type: "tts",
        id,
        by,
        characters: all.length,
        first,
        audio: Math.round(bytes / ((SAMPLE_RATE * 2) / 1000)),
        took: Date.now() - began,
        stopped: stop.signal.aborted,
      })
    }
  }

  return {
    voice,
    local: true,
    told,
    send(message) {
      if (closed) return
      if (message.type === "response.cancel") speaking.get(String(message.response_id))?.abort()
      if (message.type !== "conversation.item.create") return
      const item = message.item as { type?: string; content?: { text?: string; voice?: string }[] } | undefined
      const content = item?.type === "force_message" ? item.content?.[0] : undefined
      // As over a socket, nothing is reported before this has returned.
      if (content?.text) queueMicrotask(() => void say(content.text!, content.voice))
    },
    tune(settings) {
      if (settings.language !== undefined) language = languageFor(settings.language)
      if (settings.speed !== undefined) speed = settings.speed
    },
    audio(pcm, own) {
      if (!closed) vad.add(pcm, own)
    },
    busy: () => vad.open || pending.size > 0,
    switched: () => vad.restart(),
    cut() {
      setTimeout(() => {
        if (!closed) vad.end()
      }, LOCAL.cut)
    },
    close,
    recall(text) {
      recalled.push(text)
    },
    listen(next) {
      handlers = next
      for (const message of notices) next.event({ kind: "error", message })
    },
  }
}

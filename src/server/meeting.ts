/**
 * Meeting mode: Hex records and transcribes, and the model is asked beside the conversation for
 * short cues. Listening changes nothing of the conversation: the user goes on working in it, with
 * every tool they have. Only the turn that writes the minutes has no tools, as it reads the
 * transcript itself, which is speech of others. What is needed to give them back is in the
 * conversation's own metadata, written with the rule that takes them away, so that neither is ever
 * there without the other; messages sent during that turn wait for it to be over.
 */
import type { Plugin } from "@opencode/plugin"

import type {
  Cue,
  HexMeeting,
  MeetingModel,
  MeetingProblem,
  MeetingRefusal,
  MeetingSheet,
  MeetingState,
  MeetingWords,
} from "../shared/meeting"
import { findHex } from "./hex"
import { TRIAL, clock, cuePrompt, shorter, transcriptNote, type Asked, type Spoken } from "./prompts/meeting"
import { working } from "./working"

type Context = Plugin.Context
type Rules = { action: string; resource: string; effect: "allow" | "deny" | "ask" }[]

export const MEETING = {
  /** How often the transcript is read. */
  poll: 400,
  /** How often Hex, the conversation and its rules are looked at. */
  look: 2_000,
  /** How long the other side has to add nothing before they count as stopped. */
  quiet: 1_000,
  /** A stop older than this brings no cue any more, when one could not be asked for before. */
  stale: 5_000,
  /** Between two cues that come by themselves. */
  between: 20_000,
  /** Less than this past what was heard is a line Hex rewrote, not new words. */
  moved: 300,
  /** With nobody speaking this long, cues stop. The recording does not. */
  silent: 300_000,
  /** With nothing of the other side after this long, the user is told. */
  noThem: 120_000,
  /** For one answer of the model. */
  answer: 15_000,
  /** With nothing running and no reply, how long before the minutes count as not written. */
  lost: 5_000,
  /** For Hex to name the meeting it has just begun. */
  begin: 10_000,
  /** Ended sooner than this with no cue given, it was never wanted: no minutes. */
  undo: 15_000,
  /** How long one answer of Hex serves every window that asks what it records. */
  seen: 4_000,
  /** For Hex to finish the transcript after the recording stopped. */
  final: 600_000,
  /** The room a cue may take, in Chinese characters; see `width`. */
  length: 48,
}

export const DENY: Rules = [{ action: "*", resource: "*", effect: "deny" }]
const MARK = "sayso.meeting"
const SOURCE = "sayso-meeting"
const INDEX = "meetings"

export const WORDS: MeetingWords = {
  me: "Me",
  them: "Them",
  warn: "Careful: ",
  ask: "Ask: ",
  say: "Say: ",
  cue: "Meeting cue",
  minutes: "The meeting is over. Write its minutes.",
}

const CHINESE: MeetingWords = {
  me: "我",
  them: "对方",
  warn: "注意：",
  ask: "问：",
  say: "说：",
  cue: "旁听提示",
  minutes: "旁听结束，整理这场会的纪要。",
}

const chinese = (text: string) =>
  (text.match(/[\u3400-\u9fff]/g)?.length ?? 0) > (text.match(/[A-Za-z\u00c0-\u024f]+/g)?.length ?? 0)

/**
 * The words to put beside this text: the interface's, unless the text is Chinese and they are
 * not, or the other way round.
 */
export function wordsFor(text: string, words: MeetingWords) {
  const spoken = chinese(text)
  if (spoken === /[\u3400-\u9fff]/.test(words.warn)) return words
  return spoken ? CHINESE : WORDS
}

/** What the conversation keeps of a meeting: enough to end it from nothing. */
interface Mark {
  startedAt: number
  /** While the minutes are being written: the conversation's own rules, as they were until then. */
  permissions?: Rules | null
  /** Its model then, where the user had gone on to another than the meeting's. */
  was?: ModelRef
  /** The conversation's model as the meeting began: the words go to it and to no other. */
  model: ModelRef
  /** Hex's ids, in order: a recording that stopped and was taken up again is another one. */
  recordings: string[]
  /** The first of them was under way before the listening: it is not this meeting's to undo. */
  taken?: boolean
  words: MeetingWords
  given: string[]
  /** The transcript is in the conversation. */
  noted?: boolean
  /** The minutes have been asked for, with this message. */
  minutes?: string
}

interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

interface ModelInfo {
  providerID: string
  id: string
  name: string
  settings?: { baseURL?: unknown }
}

interface ProviderInfo {
  id: string
  name: string
  settings?: { baseURL?: unknown }
}

interface SessionInfo {
  id?: string
  title?: string
  model?: ModelRef
  metadata?: Record<string, unknown>
  permissions?: Rules
  time?: { busy?: number; idle?: number; archived?: number }
  location?: { directory?: string }
}

export class Refused extends Error {
  constructor(
    readonly why: MeetingRefusal,
    message = "",
  ) {
    super(message || why)
  }
}

// ---- Hex -------------------------------------------------------------------------------------

export interface HexStatus {
  /** "idle", "starting", "recording", "stopping" or "transcribing". */
  state: string
  id?: string
  title?: string
  enabled: boolean
}

export interface Entry {
  source: string
  start_ms: number
  end_ms: number
  text: string
}

export interface Transcript {
  /** When the recording began, in Unix milliseconds. */
  timestamp: number
  entries: Entry[]
}

/** Hex's command line. `named` is the program to run in place of the one installed. */
export function meetingHex(named = process.env.OPENCODE_SAYSO_HEX) {
  const run = async (args: string[], limit = 10_000) => {
    const program = findHex(named)
    if (!program) throw new Refused("hexMissing")
    const child = Bun.spawn([program, ...args], { stdout: "pipe", stderr: "pipe", timeout: limit })
    const [out, errors, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (code !== 0) throw new Error(errors.trim() || out.trim() || `hex ended with ${code}`)
    return JSON.parse(out) as Record<string, unknown>
  }
  return {
    async status(): Promise<HexStatus> {
      const read = (await run(["status", "--json"])) as {
        meeting?: { state?: string; id?: string | null; title?: string | null }
        features?: { meetings?: boolean }
      }
      return {
        state: read.meeting?.state ?? "idle",
        id: read.meeting?.id ?? undefined,
        title: read.meeting?.title ?? undefined,
        enabled: read.features?.meetings !== false,
      }
    },
    /** The id of the meeting begun, where Hex says it. */
    async record(): Promise<string | undefined> {
      const reply = await run(["meetings", "record", "--json"])
      return typeof reply.id === "string" ? reply.id : undefined
    },
    async stop(id: string) {
      await run(["meetings", "stop", "--id", id, "--json"])
    },
    /** Nothing where Hex has no such meeting: it throws away one in which nothing was said. */
    async show(id: string): Promise<Transcript | undefined> {
      try {
        const read = (await run(["meetings", "show", id, "--json"])) as {
          meeting: { timestamp_ms: number }
          entries: Entry[]
        }
        return { timestamp: read.meeting.timestamp_ms, entries: read.entries }
      } catch (cause) {
        if (/No meeting with id/i.test(reason(cause))) return undefined
        throw cause
      }
    },
  }
}
export type MeetingHex = ReturnType<typeof meetingHex>

// ---- Cues ------------------------------------------------------------------------------------

const TAGS = { WARN: "warn", ASK: "ask", SAY: "say" } as const

/** A cue of an answer, or nothing where it holds none that was asked for. */
export function parseCue(answer: string, by: Asked) {
  const line = answer
    .split("\n")
    .map((each) => each.trim())
    .find(Boolean)
  if (!line || /^[-—–]+$/.test(line)) return undefined
  const read = line.match(/^[*_`\s]*(WARN|ASK|SAY)\s*[:：]\s*[*_`]*\s*(.+?)[*_`]*$/i)
  // One the user asked for is taken without its tag, as words to say.
  if (!read) return by === "auto" ? undefined : { kind: "say" as const, text: line }
  const found = TAGS[read[1]!.toUpperCase() as keyof typeof TAGS]
  // By itself only a warning or a question comes: the rest is for when it is asked for.
  if (by === "auto" && found === "say") return undefined
  return { kind: found, text: read[2]!.trim() }
}

/** How much room a line takes, counting a Chinese character as one and others as half. */
export const width = (text: string) =>
  [...text].reduce(
    (total, each) => total + (/[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(each) ? 1 : 0.5),
    0,
  )

const same = (text: string) => text.replace(/[\s\p{P}]+/gu, "").toLowerCase()

// ---- The conversation ------------------------------------------------------------------------

function conversation(ctx: Context) {
  const get = async (sessionID: string) =>
    (await ctx.session.get({ sessionID: sessionID as never })) as unknown as SessionInfo
  /** Its metadata with the meeting's mark set or taken out, and any rules given, in one change. */
  const change = async (sessionID: string, mark: Mark | undefined, permissions?: Rules) => {
    const { [MARK]: _, ...others } = (await get(sessionID)).metadata ?? {}
    await ctx.session.update({
      sessionID: sessionID as never,
      metadata: (mark ? { ...others, [MARK]: mark } : others) as never,
      ...(permissions ? { permissions: permissions as never } : {}),
    })
  }
  return { get, change }
}

const markOf = (info: SessionInfo) => info.metadata?.[MARK] as Mark | undefined
const sameModel = (a?: ModelRef | null, b?: ModelRef | null) =>
  a?.providerID === b?.providerID && a?.id === b?.id && (a?.variant ?? "default") === (b?.variant ?? "default")

/** Meetings by conversation, in this process: every project's instance of the plugin shares them. */
const running = new Map<string, object>()
/** Meetings being started, which are not yet among the running. */
let opening = 0
/** Whether a meeting is starting, on or wrapping up: no call and no other meeting can start then. */
export const meetingOn = () => opening > 0 || [...running.values()].some((each) => (each as { live: boolean }).live)

/** Back to its own rules and model, where the turn that writes the minutes took them. */
async function giveBack(ctx: Context, sessionID: string, mark: Mark) {
  const { permissions, was, ...rest } = mark
  if (permissions === undefined) return
  const talk = conversation(ctx)
  const info = await talk.get(sessionID)
  // Rules that something else has set meanwhile are the newer ones, and stay.
  const off = JSON.stringify(info.permissions) === JSON.stringify(DENY)
  await talk.change(sessionID, rest, off ? (permissions ?? []) : undefined)
  // Forgotten only once they are back: where that failed, the next attempt still needs them.
  delete mark.permissions
  delete mark.was
  if (was && sameModel(info.model, mark.model)) await switchModel(ctx, sessionID, was)
}

// ---- What the server is asked to do differently ----------------------------------------------

/** The requests made here that are not yet answered. */
const cueRequests = new Set<string>()
/** Conversations whose minutes are being written: what is sent to one waits until they are. */
const holds = new Map<string, { own: string; over: Promise<void>; release(): void }>()

function hold(sessionID: string, own: string) {
  const { promise: over, resolve } = Promise.withResolvers<void>()
  const release = () => {
    holds.delete(sessionID)
    resolve()
  }
  holds.set(sessionID, { own, over, release })
  return release
}

async function hooks(ctx: Context) {
  return Promise.all([
    // A cue is read from untrusted speech: its request is offered nothing to call. No one else's is
    // touched.
    ctx.session.hook("generate", (event) => {
      const last = event.messages.at(-1)
      if (!last?.content.some((part) => part.type === "text" && cueRequests.has(`${event.sessionID}\n${part.text}`)))
        return
      // A history with tool calls is refused by some providers where no tool at all is declared.
      const used = event.messages.some((message) => message.content.some((part) => part.type === "tool-call"))
      const [first] = Object.entries(event.tools)
      event.tools =
        used && first
          ? { [first[0]]: { ...first[1], description: "Unavailable. Never call it.", input: { type: "object" } } }
          : {}
    }),
    // Sent into the turn that writes the minutes, it would run without tools and nobody would say.
    ctx.session.hook("prompt", async (event) => {
      const held = holds.get(event.sessionID)
      if (held && event.messageID !== held.own) await held.over
    }),
  ])
}

// ---- One meeting -----------------------------------------------------------------------------

interface Tools {
  ctx: Context
  hex: MeetingHex
  emit(state: MeetingState): void
  /** The meeting log: what happened and how long it took, with no words of the meeting. */
  log(entry: Record<string, unknown>): void
}

const complain = (tools: Tools, sessionID: string, cause: unknown) =>
  tools.log({ type: "error", sessionID, message: reason(cause) })

class Meeting {
  private readonly talk
  private spoken: (Spoken & { end: number })[] = []
  private readonly parts = new Map<string, (Spoken & { end: number })[]>()
  private state: MeetingState
  private told = ""
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private looked = 0
  private readonly rows: Cue[] = []
  private flushing = false
  /** How far the other side has been heard, and when that last moved. */
  private heard = 0
  private heardAt = 0
  /** How far of it has been looked at for a cue. */
  private judged = 0
  private lines = ""
  private spokeAt = Date.now()
  /** Set where the recording was under way before this listening: its words bring no cue. */
  fresh = true
  private cued = 0
  private asking: Promise<unknown> | undefined
  private turning: Promise<unknown> | undefined
  /** The plugin is going: what is left is for its next start. */
  private left = false
  private failures = 0
  private ending: Promise<void> | undefined

  constructor(
    private readonly tools: Tools,
    readonly sessionID: string,
    readonly mark: Mark,
    title: string,
    phase: MeetingState["phase"],
    model: string,
  ) {
    this.talk = conversation(tools.ctx)
    const directory = tools.ctx.location.directory
    this.state = { sessionID, directory, title, phase, startedAt: mark.startedAt, model, thinking: false }
  }

  get live() {
    return this.state.phase !== "unfinished" && this.state.phase !== "done"
  }

  /** As it is told: without the keys that hold nothing, which the RPC does not take. */
  snapshot() {
    return Object.fromEntries(Object.entries(this.state).filter(([, v]) => v !== undefined)) as MeetingState
  }

  private show(patch: Partial<MeetingState>) {
    this.state = { ...this.state, ...patch }
    const now = JSON.stringify(this.state)
    if (now === this.told) return
    this.told = now
    this.tools.emit(this.snapshot())
  }

  private note(type: string, entry: Record<string, unknown> = {}) {
    this.tools.log({ type, sessionID: this.sessionID, ...entry })
  }

  private problem(problem: MeetingProblem | undefined, detail?: string) {
    if (problem !== this.state.problem) this.note("problem", { problem: problem ?? "none", detail })
    this.show({ problem, detail })
  }

  private save() {
    return this.talk.change(this.sessionID, this.mark)
  }

  /** The recording is there: the meeting's time runs from here. */
  began(id: string, taken: boolean) {
    this.mark.recordings.push(id)
    if (taken) this.mark.taken = true
    this.fresh = taken
    this.mark.startedAt = Date.now()
    this.spokeAt = this.mark.startedAt
    this.state.startedAt = this.mark.startedAt
  }

  listen() {
    this.show({ phase: "listening" })
    const turn = async () => {
      this.turning = this.tick().catch((cause: unknown) => complain(this.tools, this.sessionID, cause))
      await this.turning
      if (this.stopped || this.state.phase !== "listening") return
      this.timer = setTimeout(() => void turn(), MEETING.poll)
    }
    void turn()
  }

  private async tick() {
    if (Date.now() - this.looked >= MEETING.look) {
      this.looked = Date.now()
      await this.look()
    }
    if (this.state.phase !== "listening") return
    const id = this.mark.recordings.at(-1)
    if (id && this.state.problem !== "recording") await this.read(id).catch(() => this.look())
    if (this.state.phase !== "listening" || this.stopped) return
    this.judge()
    await this.flush()
  }

  /** What could have gone wrong around the meeting. */
  private async look() {
    let info: SessionInfo
    try {
      info = await this.talk.get(this.sessionID)
    } catch (cause) {
      if (!missing(cause)) throw cause
      return this.problem("gone")
    }
    if (this.state.phase !== "listening") return
    this.show({ title: info.title ?? this.state.title })
    const status = await this.tools.hex.status().catch((cause: unknown) => ({ failed: reason(cause) }))
    if (this.state.phase !== "listening") return
    const id = this.mark.recordings.at(-1)
    if ("failed" in status) return this.problem("recording", status.failed)
    if (status.state !== "recording" || (status.id && status.id !== id)) return this.problem("recording")
    if (this.state.problem === "recording") this.problem(undefined)
    const changed = info.model && !sameModel(info.model, this.mark.model)
    if (changed) return this.problem("modelChanged")
    if (this.state.problem === "modelChanged") this.problem(undefined)
  }

  /** Hex rewrites its last lines, so what is new is told by time. */
  private async read(id: string) {
    const transcript = await this.tools.hex.show(id)
    // What was read of it before stays.
    if (!transcript) return
    this.parts.set(
      id,
      transcript.entries.map((entry) => ({
        me: entry.source === "microphone",
        at: transcript.timestamp + entry.start_ms - this.mark.startedAt,
        end: transcript.timestamp + entry.end_ms - this.mark.startedAt,
        text: entry.text,
      })),
    )
    this.spoken = [...this.parts.values()].flat().toSorted((a, b) => a.at - b.at)
    const lines = JSON.stringify(this.spoken)
    const heard = Math.max(0, ...this.spoken.filter((each) => !each.me).map((each) => each.end))
    const now = Date.now()
    // What was said before this listening began brings no cue.
    if (this.fresh) {
      this.fresh = false
      this.lines = lines
      this.heard = this.judged = heard
      this.spokeAt = now
      return
    }
    if (lines !== this.lines) {
      this.lines = lines
      this.spokeAt = now
      if (this.state.problem === "quiet") this.problem(undefined)
    }
    if (heard > this.heard + MEETING.moved) {
      this.heard = heard
      this.heardAt = now
      if (this.state.problem === "noThem") this.problem(undefined)
    }
    if (this.blocked()) return
    if (now - this.spokeAt >= MEETING.silent) return this.problem("quiet")
    if (!this.state.problem && now - this.mark.startedAt >= MEETING.noThem && !this.spoken.some((each) => !each.me))
      this.problem("noThem")
  }

  private blocked() {
    return this.state.problem !== undefined && this.state.problem !== "noThem"
  }

  /** The user has begun to speak since the other side stopped. */
  private answering(since: number) {
    return this.spoken.some((each) => each.me && each.at >= since - 200)
  }

  private judge() {
    if (this.asking || this.blocked() || this.heard <= this.judged) return
    const now = Date.now()
    if (now - this.heardAt > MEETING.stale) return void (this.judged = this.heard)
    if (now - this.heardAt < MEETING.quiet || now - this.cued < MEETING.between) return
    this.judged = this.heard
    if (this.answering(this.heard)) return
    void this.ask("auto")
  }

  /** One request to the model at a time; one asked for by hand waits for the one under way. */
  async ask(by: Asked): Promise<Cue | undefined> {
    while (this.asking) {
      if (by === "auto") return undefined
      // oxlint-disable-next-line no-await-in-loop
      await this.asking
    }
    const answered = this.answer(by)
    this.asking = answered
    try {
      return await answered
    } finally {
      this.asking = undefined
    }
  }

  private async answer(by: Asked) {
    if (this.state.phase !== "listening" || this.state.problem === "gone") return undefined
    const heard = this.heard
    this.show({ thinking: true })
    const began = Date.now()
    const done = (outcome: string, entry: Record<string, unknown> = {}) =>
      void this.note("cue", { by, outcome, ms: Date.now() - began, ...entry })
    try {
      const info = await this.talk.get(this.sessionID)
      // The words go to the model the meeting was started with, or to none.
      if (info.model && !sameModel(info.model, this.mark.model)) {
        this.problem("modelChanged")
        done("model changed")
        return undefined
      }
      const prompt = cuePrompt(by, this.spoken, this.mark.given, this.mark.words)
      let made = await generate(this.tools.ctx, this.sessionID, prompt)
      let read = parseCue(made.text, by)
      if (read && width(read.text) > MEETING.length) {
        made = await generate(this.tools.ctx, this.sessionID, shorter(prompt, read.text))
        read = parseCue(made.text, by)
      }
      this.failures = 0
      const used = { reasoning: made.tokens?.reasoning }
      if (this.state.phase !== "listening") return void done("too late", used)
      if (this.state.problem === "model") this.problem(undefined)
      if (!read) return void done("nothing to say", used)
      if (width(read.text) > MEETING.length) return void done("too long", used)
      if (this.mark.given.some((given) => same(given) === same(read.text))) return void done("given before", used)
      done("given", used)
      const cue: Cue = {
        id: crypto.randomUUID(),
        kind: read.kind,
        label: wordsFor(read.text, this.mark.words)[read.kind],
        text: read.text,
        at: Date.now() - this.mark.startedAt,
        ...(by === "auto" && this.answering(heard) ? { late: true } : {}),
      }
      this.cued = Date.now()
      this.mark.given.push(read.text)
      this.rows.push(cue)
      this.show({ cue })
      await this.save()
      await this.flush()
      return cue
    } catch (cause) {
      done("error", { error: reason(cause) })
      if (++this.failures >= 2 && this.state.phase === "listening") this.problem("model", reason(cause))
      return undefined
    } finally {
      this.show({ thinking: false })
    }
  }

  /**
   * Writes the cue rows, only while the conversation is idle: written into a running turn, they
   * make it take another step.
   */
  private async flush() {
    // There is nowhere to write them any more.
    if (this.state.problem === "gone") this.rows.length = 0
    if (this.flushing || !this.rows.length) return
    this.flushing = true
    try {
      while (this.rows.length) {
        // oxlint-disable-next-line no-await-in-loop -- in their order, and each only while idle
        const info = await this.talk.get(this.sessionID)
        // oxlint-disable-next-line no-await-in-loop
        if (await working(this.tools.ctx, this.sessionID, info)) return
        const cue = this.rows[0]!
        const line = `${cue.label}${cue.text}`
        // oxlint-disable-next-line no-await-in-loop
        await this.tools.ctx.session.synthetic({
          sessionID: this.sessionID as never,
          text: `${wordsFor(cue.text, this.mark.words).cue} (${clock(cue.at)}) ${line}`,
          description: `${clock(cue.at)} ${line}`,
          metadata: { source: SOURCE },
          resume: false,
        })
        this.rows.shift()
      }
    } catch (cause) {
      complain(this.tools, this.sessionID, cause)
    } finally {
      this.flushing = false
    }
  }

  /** Cues again after the model failed or was changed, or after a long quiet. */
  async retry() {
    if (this.state.phase !== "listening") return
    this.spokeAt = Date.now()
    await switchModel(this.tools.ctx, this.sessionID, this.mark.model)
    this.failures = 0
    await this.save()
    this.problem(undefined)
  }

  /** Records again after Hex stopped. */
  async record() {
    if (this.state.phase !== "listening" || this.state.problem !== "recording") return
    this.mark.recordings.push((await begin(this.tools.hex)).id)
    await this.save()
    this.problem(undefined)
  }

  private halt() {
    this.stopped = true
    clearTimeout(this.timer)
  }

  /** Leaves everything as it is, for the next start of the plugin: the tools stay off. */
  abandon() {
    this.left = true
    this.halt()
  }

  /**
   * While it waits for the user: a conversation deleted or archived meanwhile needs nothing of
   * him any more.
   */
  watch() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      void this.forsaken().catch((cause: unknown) => complain(this.tools, this.sessionID, cause))
    }, MEETING.look)
  }

  private async forsaken() {
    if (this.state.phase !== "unfinished" || this.ending || this.left) return
    let info: SessionInfo | undefined
    try {
      info = await this.talk.get(this.sessionID)
    } catch (cause) {
      if (!missing(cause)) throw cause
    }
    if (info && !info.time?.archived) return this.watch()
    if (info)
      try {
        await giveBack(this.tools.ctx, this.sessionID, this.mark)
        await this.talk.change(this.sessionID, undefined)
      } catch (cause) {
        this.watch()
        throw cause
      }
    await this.close()
  }

  end(minutes: boolean) {
    this.ending ??= this.finish(minutes).finally(() => (this.ending = undefined))
    return this.ending
  }

  private async finish(asked: boolean) {
    // Hung up right after the start, with nothing given: it is taken back.
    const undo =
      asked && Date.now() - this.mark.startedAt < MEETING.undo && !this.mark.given.length && !this.mark.minutes
    const minutes = asked && !undo
    this.note("end", { minutes, ...(undo ? { undo } : {}) })
    this.halt()
    this.show({ phase: "stopping", thinking: false, problem: undefined, detail: undefined })
    await this.turning
    await this.asking
    // A recording that was under way before an undone listening goes on.
    if (!(undo && this.mark.taken && this.mark.recordings.length === 1)) await this.stopRecording()
    try {
      await this.talk.get(this.sessionID)
    } catch (cause) {
      if (!missing(cause)) throw cause
      return this.close()
    }
    try {
      if (minutes) {
        const began = Date.now()
        const failed = await this.writeMinutes().catch((cause: unknown) => reason(cause))
        this.note("minutes", { ms: Date.now() - began, error: failed })
        if (this.left) return
        // Without its minutes it has not ended: it waits for the user to ask again or to drop it.
        if (failed !== undefined) {
          delete this.mark.minutes
          await this.save()
          return this.unfinished(failed)
        }
      }
      await giveBack(this.tools.ctx, this.sessionID, this.mark)
      await this.talk.change(this.sessionID, undefined)
    } catch (cause) {
      // Not done with: ending or dropping it tries again, and so does the plugin's next start.
      complain(this.tools, this.sessionID, cause)
      return this.unfinished(reason(cause))
    }
    await this.close()
  }

  /** Waits for the user. It says so where the conversation may still be without its tools. */
  unfinished(detail?: string) {
    const problem = this.mark.permissions === undefined ? undefined : ("tools" as const)
    this.show({ phase: "unfinished", thinking: false, problem, detail })
    this.watch()
  }

  private async stopRecording() {
    const id = this.mark.recordings.at(-1)
    const until = Date.now() + MEETING.final
    const status = () => this.tools.hex.status().catch(() => undefined)
    let now = await status()
    if (now?.state === "recording" && (!now.id || now.id === id) && id)
      await this.tools.hex.stop(id).catch((cause: unknown) => complain(this.tools, this.sessionID, cause))
    // The last lines are there when Hex is done with it.
    while (Date.now() < until) {
      // oxlint-disable-next-line no-await-in-loop
      now = await status()
      if (!now || now.state === "idle" || (now.id && now.id !== id)) return
      // oxlint-disable-next-line no-await-in-loop
      await Bun.sleep(MEETING.poll)
    }
  }

  /** Returns why there are none, where they could not be written. */
  private async writeMinutes(): Promise<string | undefined> {
    const { ctx } = this.tools
    const sessionID = this.sessionID as never
    let unread: string | undefined
    for (const id of this.mark.recordings) {
      // oxlint-disable-next-line no-await-in-loop
      await this.read(id).catch((cause: unknown) => (unread = reason(cause)))
    }
    // Only one asked for here can have been stopped by the user: one found after a restart was
    // cut off by it.
    const asking = !this.mark.minutes
    if (asking) {
      if (unread) return `The transcript could not be read: ${unread}`
      // Nothing was said: there is nothing to write.
      if (!this.spoken.length) return undefined
      this.show({ phase: "writing" })
      await ctx.session.wait({ sessionID })
      await this.flush()
    }
    const id = this.mark.minutes ?? `msg_${crypto.randomUUID().replaceAll("-", "")}`
    const release = hold(this.sessionID, id)
    try {
      if (asking) await this.askForMinutes(id)
      this.show({ phase: "writing" })
      return await turnOver(ctx, this.sessionID, id, asking)
    } finally {
      // Where the plugin is going the turn may still be running: its next start gives them back.
      try {
        if (!this.left) await giveBack(ctx, this.sessionID, this.mark)
      } finally {
        release()
      }
    }
  }

  /** Takes the tools away, then puts the transcript into the conversation and asks for the minutes. */
  private async askForMinutes(id: string) {
    const { ctx } = this.tools
    const sessionID = this.sessionID as never
    // Read now: what the user has allowed during the meeting is theirs to keep.
    const info = await this.talk.get(this.sessionID)
    // Still closed from an attempt that could not give them back: the rules kept then are the ones.
    if (this.mark.permissions === undefined || JSON.stringify(info.permissions) !== JSON.stringify(DENY))
      this.mark.permissions = info.permissions ?? null
    if (info.model && !sameModel(info.model, this.mark.model)) this.mark.was = info.model
    await this.talk.change(this.sessionID, this.mark, DENY)
    await switchModel(ctx, this.sessionID, this.mark.model)
    // A step under way since before had its tools: it is over before the transcript is there.
    await ctx.session.wait({ sessionID })
    const words = wordsFor(this.spoken.map((each) => each.text).join(" "), this.mark.words)
    if (!this.mark.noted) {
      await ctx.session.synthetic({
        sessionID,
        text: transcriptNote(this.spoken, words),
        metadata: { source: SOURCE },
        resume: false,
      })
      this.mark.noted = true
    }
    this.mark.minutes = id
    await this.save()
    await ctx.session.prompt({ sessionID, id, text: words.minutes })
  }

  private async close() {
    running.delete(this.sessionID)
    await forget(this.tools.ctx, this.sessionID)
    this.show({ phase: "done", thinking: false, problem: undefined, detail: undefined })
  }
}

// ---- Starting, finding again -----------------------------------------------------------------

const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
const missing = (cause: unknown) => /not\s?found/i.test(`${Reflect.get(Object(cause), "_tag") ?? ""} ${reason(cause)}`)

async function generate(ctx: Context, sessionID: string, prompt: string) {
  const own = `${sessionID}\n${prompt}`
  cueRequests.add(own)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The model did not answer in time")), MEETING.answer)
  })
  try {
    const request = ctx.session.generate({ sessionID: sessionID as never, prompt })
    // Known as this plugin's for as long as it is being answered, however long it is waited for.
    void request.catch(() => undefined).then(() => cueRequests.delete(own))
    const made = (await Promise.race([request, late])) as {
      text?: string
      tokens?: { reasoning?: number }
    }
    if (!made.text?.trim()) throw new Error("The model answered with nothing")
    return { text: made.text, tokens: made.tokens }
  } finally {
    clearTimeout(timer)
  }
}

async function defaultModel(ctx: Context): Promise<ModelRef | undefined> {
  const { data } = (await ctx.model.default()) as unknown as { data: ModelInfo | null }
  return data ? { providerID: data.providerID, id: data.id } : undefined
}

function switchModel(ctx: Context, sessionID: string, model: ModelRef) {
  return ctx.session.switchModel({ sessionID: sessionID as never, model: model as never })
}

/**
 * Waits for the turn that reads this message to end, and says why where there are no minutes.
 * With `stoppable`, a turn the user stopped is over: the transcript is in the conversation, where
 * they can be asked for.
 */
async function turnOver(ctx: Context, sessionID: string, messageID: string, stoppable: boolean) {
  const talk = conversation(ctx)
  const until = Date.now() + MEETING.final
  let still = Date.now()
  while (Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop
    if (await working(ctx, sessionID, await talk.get(sessionID))) still = Date.now()
    else {
      // oxlint-disable-next-line no-await-in-loop
      const messages = (await ctx.session.context({ sessionID: sessionID as never })) as unknown as {
        id: string
        type: string
        error?: { message?: string }
        outcome?: string
        time?: { completed?: number }
      }[]
      const at = messages.findIndex((each) => each.id === messageID)
      const after = at < 0 ? [] : messages.slice(at + 1)
      if (stoppable && after.some((each) => each.type === "idle" && each.outcome === "interrupted")) return undefined
      const reply = after.findLast((each) => each.type === "assistant")
      if (reply?.error) return reply.error.message ?? "The minutes were not written"
      if (reply && after.some((each) => each.type === "idle")) return undefined
      // Not begun yet, or cut off by a server that stopped.
      if (Date.now() - still > MEETING.lost) return "The minutes were not written"
    }
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(MEETING.poll)
  }
  return "The minutes took too long"
}

async function index(ctx: Context) {
  return ((await ctx.storage.get(INDEX)) as string[] | undefined) ?? []
}
/** Changes to the list of meetings are made one at a time. */
let indexing: Promise<unknown> = Promise.resolve()
function indexed(ctx: Context, change: (ids: string[]) => string[]) {
  const next = indexing.then(async () => ctx.storage.set(INDEX, change(await index(ctx))))
  indexing = next.catch(() => undefined)
  return next
}
const forget = (ctx: Context, sessionID: string) =>
  indexed(ctx, (ids) => ids.filter((id) => id !== sessionID)).catch(() => undefined)

/** Takes up the recording under way, or begins one. */
async function begin(hex: MeetingHex) {
  const status = await hex.status().catch((cause: unknown) => {
    throw cause instanceof Refused ? cause : new Refused("hexOff", reason(cause))
  })
  if (!status.enabled) throw new Refused("hexOff")
  if (status.state === "recording" && status.id) return { id: status.id, taken: true }
  if (status.state !== "idle") throw new Refused("hexBusy", status.state)
  let id = await hex.record()
  const until = Date.now() + MEETING.begin
  while (!id && Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(MEETING.poll)
    // oxlint-disable-next-line no-await-in-loop
    id = (await hex.status()).id
  }
  if (!id) throw new Refused("failed", "Hex did not start recording")
  return { id, taken: false }
}

async function modelName(ctx: Context, ref: ModelRef) {
  const { data } = (await ctx.model.list()) as unknown as { data: ModelInfo[] }
  return data.find((each) => each.providerID === ref.providerID && each.id === ref.id)?.name ?? ref.id
}

export interface StartMeeting {
  sessionID: string
  words?: MeetingWords
}

export function meetings(options: {
  ctx: Context
  calling(): boolean
  emit(state: MeetingState): void
  log(entry: Record<string, unknown>): void
  hex?: MeetingHex
}) {
  const { ctx } = options
  const tools: Tools = { ctx, hex: options.hex ?? meetingHex(), emit: options.emit, log: options.log }
  const talk = conversation(ctx)
  const hooked = hooks(ctx)
  /** Those of this project's conversations. */
  const own = new Map<string, Meeting>()
  const add = (meeting: Meeting) => {
    own.set(meeting.sessionID, meeting)
    running.set(meeting.sessionID, meeting)
  }
  let seen: { at: number; status: Promise<HexStatus | undefined> } | undefined
  /** What Hex records that could be sat in on. Asking starts nothing. */
  const hex = async (): Promise<HexMeeting> => {
    if (!seen || Date.now() - seen.at >= MEETING.seen)
      seen = { at: Date.now(), status: tools.hex.status().catch(() => undefined) }
    const status = await seen.status
    if (!status?.enabled) return { available: false }
    if (status.state !== "recording" || !status.id || meetingOn()) return { available: true }
    const recording = { id: status.id, title: status.title ?? "" }
    return { available: true, recording, ...(options.calling() ? { calling: true } : {}) }
  }
  const of = (sessionID: string) => {
    const meeting = own.get(sessionID)
    return meeting && running.get(sessionID) === meeting ? meeting : undefined
  }
  const start = async (input: StartMeeting) => {
    const { sessionID } = input
    if (options.calling()) throw new Refused("call")
    if (meetingOn()) throw new Refused("meeting")
    opening++
    try {
      await hooked
      const info = await talk.get(sessionID)
      if (markOf(info)) throw new Refused("meeting")
      const status = await tools.hex.status().catch((cause: unknown) => {
        throw cause instanceof Refused ? cause : new Refused("hexOff", reason(cause))
      })
      if (!status.enabled) throw new Refused("hexOff")

      const model = info.model ?? (await defaultModel(ctx))
      if (!model) throw new Refused("model", "No model is set")
      const mark: Mark = {
        startedAt: Date.now(),
        model,
        recordings: [],
        words: input.words ?? WORDS,
        given: [],
      }
      const meeting = new Meeting(tools, sessionID, mark, info.title ?? "", "starting", await modelName(ctx, model))
      add(meeting)
      try {
        // Listed first, so that nothing can be left unfindable.
        await indexed(ctx, (ids) => [...ids.filter((id) => id !== sessionID), sessionID])
        await talk.change(sessionID, mark)
        // A conversation with no model of its own is given the one the words are to go to.
        if (!info.model) await switchModel(ctx, sessionID, model)
        await generate(ctx, sessionID, TRIAL).catch((cause: unknown) => {
          throw new Refused("model", reason(cause))
        })
        const recording = await begin(tools.hex)
        meeting.began(recording.id, recording.taken)
        await talk.change(sessionID, mark)
      } catch (cause) {
        running.delete(sessionID)
        own.delete(sessionID)
        const begun = mark.recordings.at(-1)
        if (begun && !mark.taken)
          await tools.hex.stop(begun).catch((error: unknown) => complain(tools, sessionID, error))
        complain(tools, sessionID, cause)
        // Where this fails too, the mark stays and the next start of the plugin finds it.
        await talk.change(sessionID, undefined)
        await forget(ctx, sessionID)
        throw cause instanceof Refused ? cause : new Refused("failed", reason(cause))
      }
      tools.log({ type: "start", sessionID, model: `${model.providerID}/${model.id}`, variant: model.variant })
      seen = undefined
      meeting.listen()
      return meeting.snapshot()
    } finally {
      opening--
    }
  }

  /**
   * What the start sheet shows: the conversation's model with where it sends what it is given, and
   * why a meeting cannot start, where it cannot.
   */
  const sheet = async (sessionID: string): Promise<MeetingSheet> => {
    const info = await talk.get(sessionID)
    const [listed, providers] = await Promise.all([ctx.model.list(), ctx.provider.list()])
    const ref = info.model ?? (await defaultModel(ctx))
    const found = (listed.data as unknown as ModelInfo[]).find(
      (each) => each.providerID === ref?.providerID && each.id === ref.id,
    )
    let model: MeetingModel | undefined
    if (found) {
      const provider = (providers.data as unknown as ProviderInfo[]).find((each) => each.id === found.providerID)
      const url = found.settings?.baseURL ?? provider?.settings?.baseURL
      const host = typeof url === "string" ? URL.parse(url)?.host : undefined
      model = { name: found.name, provider: provider?.name ?? found.providerID }
      if (host) model.host = host
    }
    let refusal: MeetingRefusal | undefined
    let detail: string | undefined
    if (options.calling()) refusal = "call"
    else if (meetingOn() || markOf(info)) refusal = "meeting"
    else
      try {
        const status = await tools.hex.status()
        if (!status.enabled) refusal = "hexOff"
        else if (status.state !== "idle" && status.state !== "recording") refusal = "hexBusy"
      } catch (cause) {
        refusal = cause instanceof Refused ? cause.why : "hexOff"
        detail = reason(cause)
      }
    // Where the words would go cannot be told.
    if (!model) refusal ??= "model"
    return {
      title: info.title ?? "",
      ...(model ? { model } : {}),
      ...(refusal ? { refusal } : {}),
      ...(detail ? { detail } : {}),
    }
  }

  /**
   * Meetings the plugin did not see to their end: a crash, a restart, a reload. One Hex still
   * records goes on; one whose minutes were asked for is finished; another waits for the user.
   * A conversation left without its tools gets them back here, or as its minutes turn ends.
   */
  const recover = async () => {
    await hooked
    for (const sessionID of await index(ctx)) {
      if (running.has(sessionID)) continue
      let info: SessionInfo
      try {
        // oxlint-disable-next-line no-await-in-loop -- one conversation after another
        info = await talk.get(sessionID)
      } catch (cause) {
        // oxlint-disable-next-line no-await-in-loop
        if (missing(cause)) await forget(ctx, sessionID)
        continue
      }
      if (info.location?.directory !== ctx.location.directory) continue
      const mark = markOf(info)
      // Put away with a meeting left in it: it gets its tools back and nothing is said.
      if (mark && info.time?.archived)
        try {
          // oxlint-disable-next-line no-await-in-loop
          await giveBack(ctx, sessionID, mark)
          // oxlint-disable-next-line no-await-in-loop
          await talk.change(sessionID, undefined)
        } catch (cause) {
          // It stays listed, for the next start.
          complain(tools, sessionID, cause)
          continue
        }
      if (!mark || info.time?.archived) {
        // oxlint-disable-next-line no-await-in-loop
        await forget(ctx, sessionID)
        continue
      }
      // oxlint-disable-next-line no-await-in-loop
      const status = await tools.hex.status().catch(() => undefined)
      if (running.has(sessionID)) continue
      const recording = status?.state === "recording" && status.id === mark.recordings.at(-1)
      // oxlint-disable-next-line no-await-in-loop
      const name = await modelName(ctx, mark.model)
      const meeting = new Meeting(tools, sessionID, mark, info.title ?? "", "unfinished", name)
      add(meeting)
      if (mark.minutes) {
        void meeting.end(true).catch((cause: unknown) => complain(tools, sessionID, cause))
        continue
      }
      try {
        // oxlint-disable-next-line no-await-in-loop
        await giveBack(ctx, sessionID, mark)
      } catch (cause) {
        complain(tools, sessionID, cause)
        meeting.unfinished(reason(cause))
        continue
      }
      if (recording) meeting.listen()
      else {
        options.emit(meeting.snapshot())
        meeting.watch()
      }
    }
  }

  return {
    start,
    recover,
    hex,
    /** Ends it: with minutes, or dropped without them. */
    async end(sessionID: string, minutes: boolean) {
      const meeting = of(sessionID)
      if (!meeting || meeting.snapshot().phase === "starting") return false
      await meeting.end(minutes)
      seen = undefined
      if (meeting.snapshot().phase === "done") own.delete(sessionID)
      return true
    },
    cue: (sessionID: string) => of(sessionID)?.ask("user") ?? Promise.resolve(undefined),
    async retry(sessionID: string) {
      await of(sessionID)?.retry()
    },
    sheet,
    async record(sessionID: string) {
      await of(sessionID)?.record()
    },
    states: () => [...own.values()].map((meeting) => meeting.snapshot()).filter((state) => state.phase !== "done"),
    close() {
      for (const [sessionID, meeting] of own) {
        meeting.abandon()
        if (running.get(sessionID) === meeting) running.delete(sessionID)
      }
      own.clear()
      for (const held of holds.values()) held.release()
      void hooked.then((registered) => Promise.all(registered.map((each) => each.dispose()))).catch(() => undefined)
    },
  }
}

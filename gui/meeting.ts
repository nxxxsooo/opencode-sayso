/**
 * The window's side of meeting mode: what the server says is under way, what the user does to it,
 * and what the strip says of it. The meeting itself lives in the server and goes on without any
 * window; nothing here records or listens.
 */
import type { HexMeeting, MeetingRefusal, MeetingSheet, MeetingState, MeetingWords } from "../src/shared/meeting"
import type { RpcResponse } from "./host"
import { INTRO_MS, type ButtonView } from "./ui/model"

const EVENT = "rpc.sayso.meeting"
/** Seconds. */
const TIMEOUT = 15
/** A start tries the model and waits for Hex. */
const START = 60
/** Ending waits for the transcript and for the minutes to be written. */
const END = 300
/** How long "nothing to add" stays on the strip. */
const NOTE_MS = 4_000
/** How long until a start refused for a call just ended is asked for again. */
const AGAIN_MS = 500
/** How often a call that was just ended may still be told of as on. */
const CALL_TRIES = 20

export interface MeetingDesk {
  rpc(method: string, input: unknown, directory: string | undefined, timeout: number): Promise<RpcResponse>
  events(prefix: string, listener: (type: string, data: unknown) => void): () => void
  now(): number
}

export class MeetingError extends Error {
  readonly why?: MeetingRefusal
  constructor(message: string, why?: MeetingRefusal) {
    super(message)
    this.why = why
  }
}

type Json = Record<string, unknown>
const record = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined

/**
 * What the strip is on its way to: a meeting being started, or a call that connects once the
 * meeting's minutes are written.
 */
export interface Moving {
  to: "meeting" | "call"
  sessionID: string
  directory: string
}

export type Meetings = ReturnType<typeof createMeetings>

export function createMeetings(desk: MeetingDesk) {
  const states = new Map<string, MeetingState>()
  const listeners = new Set<() => void>()
  /** The conversation where the last button brought nothing, and until when that is said. */
  let empty: { sessionID: string; until: number } | undefined
  let moving: Moving | undefined
  let hex: HexMeeting = { available: false }
  const changed = () => listeners.forEach((listener) => listener())
  const apply = (state: MeetingState) => {
    if (state.phase !== "done") return void states.set(state.sessionID, state)
    states.delete(state.sessionID)
    // What it recorded has stopped or is for the next look to say.
    hex = { available: hex.available }
  }
  function move(to: Moving["to"], sessionID: string, directory: string) {
    moving = { to, sessionID, directory }
    changed()
    return moving
  }
  const going = () => moving
  /** Forgets where the strip was on its way to; with `mine`, only if that is still where. */
  function arrived(mine?: Moving) {
    if (!moving || (mine && moving !== mine)) return
    moving = undefined
    changed()
  }
  const off = desk.events(EVENT, (type, data) => {
    const state = record(data)
    if (type !== EVENT || !state || typeof state.sessionID !== "string") return
    apply(state as unknown as MeetingState)
    changed()
  })

  async function call<T>(method: string, input: unknown, directory: string, timeout = TIMEOUT) {
    const response = await desk.rpc(method, input, directory, timeout)
    const body = record(response.json)
    if (response.ok && record(body?.output)) return body!.output as T
    const data = record(body?.data) ?? record(record(body?.error)?.data)
    const why = data?.why as MeetingRefusal | undefined
    const message = [data?.message, body?.message, record(body?.error)?.message, response.error].find(
      (each) => typeof each === "string" && each,
    ) as string | undefined
    throw new MeetingError(message ?? `HTTP ${response.status}`, why)
  }

  const directoryOf = (sessionID: string) => states.get(sessionID)?.directory ?? ""
  const live = () => [...states.values()].find((each) => each.phase !== "unfinished")

  return {
    live,
    of: (sessionID: string) => states.get(sessionID),
    /** The one the strip above this conversation is about: its own, else the one under way. */
    shown: (sessionID: string | undefined) =>
      (sessionID ? states.get(sessionID) : undefined) ?? live() ?? [...states.values()][0],
    nothingNew: (sessionID: string) => empty?.sessionID === sessionID && desk.now() < empty.until,
    onChange(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    dispose() {
      off()
      listeners.clear()
    },
    /**
     * Asks a project what is under way there. It also starts the server part for that project,
     * which is when a meeting left unfinished is found.
     */
    async refresh(directory: string) {
      const { meetings } = await call<{ meetings: MeetingState[] }>("meetings", {}, directory)
      for (const [sessionID, state] of states) if (state.directory === directory) states.delete(sessionID)
      meetings.forEach(apply)
      changed()
    },
    sheet: (sessionID: string, directory: string) =>
      call<MeetingSheet>("meetingSheet", { sessionID }, directory, START),
    moving: going,
    move,
    arrived,
    hex: () => hex,
    async look(directory: string) {
      const next = await call<HexMeeting>("meetingHex", {}, directory).catch(() => ({ available: false }))
      if (JSON.stringify(next) === JSON.stringify(hex)) return
      hex = next
      changed()
    },
    /**
     * Starts one. Given up where `mine` is no longer where the strip is going. `afterCall`: a call
     * of this window has just been ended.
     */
    async start(mine: Moving, words: MeetingWords, afterCall = false) {
      const { sessionID, directory } = mine
      try {
        let tries = 0
        // It is given up from outside, by forgetting or changing where the strip is going.
        while (going() === mine) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- one try after another
            const state = await call<MeetingState>("meetingStart", { sessionID, words }, directory, START)
            apply(state)
            // Given up while it was being asked for: taken back.
            // oxlint-disable-next-line no-await-in-loop
            if (moving !== mine) await call<unknown>("meetingEnd", { sessionID, minutes: true }, directory, END)
            return
          } catch (error) {
            const why = error instanceof MeetingError ? error.why : undefined
            if (!(why === "call" && afterCall && ++tries < CALL_TRIES)) throw error
            // oxlint-disable-next-line no-await-in-loop -- one try after another
            await new Promise<void>((resolve) => setTimeout(() => resolve(), AGAIN_MS))
          }
        }
      } finally {
        arrived(mine)
      }
    },
    /** Resolves once the conversation's meeting is over, or has been left unfinished. */
    settled(sessionID: string) {
      const over = () => (states.get(sessionID)?.phase ?? "unfinished") === "unfinished"
      if (over()) return Promise.resolve()
      return new Promise<void>((resolve) => {
        const listener = () => {
          if (!over()) return
          listeners.delete(listener)
          resolve()
        }
        listeners.add(listener)
      })
    },
    end: (sessionID: string, minutes: boolean) =>
      call("meetingEnd", { sessionID, minutes }, directoryOf(sessionID), END),
    async cue(sessionID: string) {
      const { cue } = await call<{ cue?: unknown }>("meetingCue", { sessionID }, directoryOf(sessionID), START)
      if (cue) return
      empty = { sessionID, until: desk.now() + NOTE_MS }
      changed()
    },
    retry: (sessionID: string) => call("meetingRetry", { sessionID }, directoryOf(sessionID), TIMEOUT),
    record: (sessionID: string) => call("meetingRecord", { sessionID }, directoryOf(sessionID), START),
  }
}

// ---- What the strip says ---------------------------------------------------------------------

export type MeetingAction =
  | "go"
  | "call"
  | "end"
  | "cue"
  | "retry"
  | "back"
  | "record"
  | "still"
  | "minutes"
  | "dismiss"
  | "close"
  | "cancel"
  | "sitIn"
  | "quiet"

export interface MeetingView {
  tone: "success" | "warning" | "danger" | "neutral"
  /** What stands at the head of the strip: the character listening, thinking or resting, or a sign. */
  indicator: "listen" | "work" | "rest" | "error"
  title: string
  /** Beside the title, or under it where it is to be acted on. */
  detail?: string
  important: boolean
  /** The title's and the character's tooltip. */
  help?: string
  cue?: { text: string; age: string; dim: boolean; late: boolean }
  actions: MeetingAction[]
}

export const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
}

type Translate = (key: string, variables?: Record<string, string | number>) => string

export function meetingView(input: {
  state: MeetingState
  /** The conversation on screen. */
  sessionID: string | undefined
  now: number
  nothingNew?: boolean
  /** A call can be had in its place. */
  switchable?: boolean
  t: Translate
}): MeetingView {
  const { state, now, t } = input
  const elsewhere = state.sessionID !== input.sessionID
  const title = state.title || t("ui.otherSession")
  const go: MeetingAction[] = elsewhere ? ["go"] : []
  const view = (part: Partial<MeetingView> & { title: string }): MeetingView => ({
    tone: "neutral",
    indicator: "rest",
    important: false,
    actions: go,
    ...part,
  })
  // One left unfinished stays in its own conversation: elsewhere it is a line that can be closed.
  if (state.phase === "unfinished" && elsewhere)
    return view({
      tone: "warning",
      indicator: "error",
      title: t("meeting.unfinishedElsewhere"),
      help: title,
      actions: ["close"],
    })
  if (state.phase === "unfinished")
    return view({
      tone: "warning",
      title: t("meeting.unfinished"),
      detail:
        state.problem === "tools"
          ? t("meeting.toolsOff")
          : state.detail
            ? t("meeting.unfinishedWhy", { detail: state.detail })
            : t("meeting.notWritten"),
      important: true,
      actions: ["minutes", "dismiss"],
    })
  if (state.phase === "stopping" || state.phase === "writing")
    return view({
      indicator: "work",
      title: t(state.phase === "writing" ? "meeting.writing" : "meeting.stopping"),
      detail: t(state.phase === "writing" ? "meeting.writingNote" : "meeting.stoppingNote"),
    })
  if (state.phase === "starting") return view({ indicator: "work", title: t("meeting.starting"), actions: [] })

  const problem = (tone: "warning" | "danger", name: string, detail: string, actions: MeetingAction[]): MeetingView =>
    view({
      tone,
      indicator: tone === "danger" ? "error" : "rest",
      title: t(name),
      detail,
      important: true,
      actions: [...go, ...actions, "end"],
    })
  switch (state.problem) {
    case "recording":
      return problem("danger", "meeting.recordingStopped", t("meeting.recordingStoppedNote"), ["record"])
    case "gone":
      return view({
        tone: "danger",
        indicator: "error",
        title: t("meeting.gone"),
        detail: t("meeting.goneNote"),
        important: true,
        actions: ["end"],
      })
    case "model":
      return problem("warning", "meeting.model", state.detail ?? t("meeting.modelNote"), ["retry"])
    case "modelChanged":
      return problem("warning", "meeting.modelChanged", t("meeting.modelChangedNote"), ["back"])
    case "quiet":
      return problem("warning", "meeting.quiet", t("meeting.quietNote"), ["still"])
  }
  const noThem = state.problem === "noThem"
  const where = elsewhere ? t("meeting.cuesIn") : undefined
  const age = state.cue ? Math.max(0, Math.round((now - state.startedAt - state.cue.at) / 1000)) : 0
  const cue =
    elsewhere || !state.cue
      ? {}
      : {
          cue: {
            text: `${state.cue.label}${state.cue.text}`,
            age: t("meeting.ago", { time: age < 90 ? t("meeting.seconds", { count: age }) : clock(age * 1000) }),
            dim: !!state.cue.late || age > 60,
            late: !!state.cue.late,
          },
        }
  // The way to a call is first, so that no other button moves as it comes and goes.
  const actions: MeetingAction[] = [...go, ...(elsewhere ? [] : (["cue"] as const)), "end"]
  if (noThem)
    return view({
      tone: "warning",
      title: t("meeting.noThem"),
      detail: where ?? t("meeting.noThemNote"),
      help: elsewhere ? title : undefined,
      important: true,
      ...cue,
      actions,
    })
  const doing = state.thinking ? t("ui.thinking") : input.nothingNew ? t("meeting.nothingNew") : undefined
  // For its first seconds it says where the words go.
  const since =
    now - state.startedAt < INTRO_MS && state.model
      ? t("meeting.sentTo", { model: state.model })
      : clock(now - state.startedAt)
  return view({
    tone: "success",
    indicator: state.thinking ? "work" : "listen",
    title: t("meeting.listening"),
    detail: where ?? [since, ...(doing ? [doing] : [])].join(" · "),
    help: elsewhere ? title : t("meeting.listeningNote"),
    ...cue,
    actions: input.switchable ? ["call", ...actions] : actions,
  })
}

/** The strip while it is on its way to a meeting or to a call. */
export function movingView(moving: Moving, sessionID: string | undefined, t: Translate): MeetingView {
  const go: MeetingAction[] = moving.sessionID === sessionID ? [] : ["go"]
  const toCall = moving.to === "call"
  return {
    tone: "neutral",
    indicator: "work",
    title: t(toCall ? "meeting.switch.writing" : "meeting.starting"),
    important: false,
    actions: [...go, ...(toCall ? (["cancel"] as const) : [])],
  }
}

/** The row that offers to sit in on what Hex is recording. */
export function offerView(recording: { title: string }, t: Translate): MeetingView {
  return {
    tone: "neutral",
    indicator: "rest",
    title: recording.title ? t("meeting.offer", { title: recording.title }) : t("meeting.offerUntitled"),
    important: false,
    actions: ["sitIn", "quiet"],
  }
}

/** The composer's button while a meeting is on: as in a call, it ends it. */
export function meetingButton(
  state: MeetingState | undefined,
  sessionID: string | undefined,
  t: Translate,
): ButtonView | undefined {
  if (!state || state.phase === "unfinished" || state.phase === "done") return undefined
  if (state.phase !== "listening") {
    const label = t(`meeting.${state.phase}`)
    return { kind: "closing", label, help: label, disabled: true }
  }
  const label =
    state.sessionID === sessionID
      ? t("meeting.action.end")
      : t("meeting.endElsewhere", { title: state.title || t("ui.otherSession") })
  return { kind: "live", label, help: label, disabled: false }
}

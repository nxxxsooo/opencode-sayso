/**
 * One voice call as an interface sees it: its state, the audio helper, the heartbeats that
 * keep it alive on the server, and every way it ends. The terminal and the desktop app both
 * run this; what differs between them (how the server is reached, how the helper is started,
 * the language, the timers) comes in through `CallHost`.
 *
 * The desktop app loads this folder as it is, so nothing here may import a package or use
 * anything newer than ES2021.
 */
import { HelperError, type HelperCallbacks, type HelperEvent, type HelperLink } from "./helper"
import { END_CODES, type MessageKey, type Variables } from "./messages"
import { MicKey } from "./mickey"
import type { Timers } from "./timers"

export type Phase = "idle" | "connecting" | "live" | "closing" | "error"
export type TaskStatus = "queued" | "running" | "done" | "failed" | "cancelled"
export type Location = { directory: string; workspaceID?: string }
/** In a direct call the user's words go to the session on screen; in a conversation Grok talks with them. */
export type Mode = "direct" | "conversation"
/** Why words said on a direct call did not become a message. */
export type DropReason =
  | "nothing"
  | "withdrawn"
  | "no_session"
  | "remote"
  | "failed"
  | "permission"
  | "screen"
  | "unheard"
  | "voice"
/** Who listens and speaks on a call. */
export type Engine = "cloud" | "local"
/** A new session's page, and what is chosen there for the session that words said on it make. */
export type NewPage = {
  id: string
  directory: string
  agent?: string
  model?: { providerID: string; id: string; variant?: string }
}
export const onLocal = (state: { engine?: Engine }) => state.engine === "local"
export type ListName = "engines" | "recognition" | "speech"
/**
 * One entry of a list stood in for another. `code` is why, by name: no quota or account left
 * ("quota"), the service cannot serve now ("unreachable"), no key connected ("keyless"), or anything else ("failed").
 */
export interface Fallback {
  list: ListName
  code: "quota" | "unreachable" | "keyless" | "failed" | "notLoaded"
  from: string
  to: string
  reason: string
}
/** What is listening and speaking, by the names of the entries. */
export interface Using {
  engine: string
  voice: string
  /** The voice chosen, while its model is loaded, and the id of its entry. */
  loading?: string
  loadingID?: string
  switching?: string
  /** The local engine listens with Grok: what is said is sent to xAI. */
  toXai?: boolean
}
/** What the server says of the engines and the voice, for the settings to show. */
export interface Setup {
  /** In the order a call tries them. */
  engines: { id: string; name: string; kind: "grok" | "local"; enabled: boolean; ready?: boolean }[]
  /** The voice of the first cloud engine. */
  voice: string
  /** The first speaker of the local engine. */
  localVoice?: string
  /** Direct mode: whether the local engine is set up. `reason` says why it is not. */
  local?: { ready: boolean; reason?: string }
  problem?: string
}

/** How the user wants a call to go, besides the voice. */
export interface CallSettings {
  speed: number
  language: string
  polish: boolean
  hold?: number
  autoGain?: boolean
}
/** What the interface that owns the call has on screen. */
export type Screen = {
  sessionID?: string
  remote?: boolean
  page?: NewPage
  /** The new session's page that was typed on and sent, and is this session now. */
  from?: string
}

/** The message the user is making on a direct call, until it is sent or dropped. */
export interface Draft {
  id: string
  state: "speaking" | "holding" | "muted" | "parked"
  text: string
  /** When a held message goes, or a parked one is dropped. */
  until?: number
  /** Why it is parked, when it is not for want of a session on screen. */
  reason?: DropReason
  detail?: string
}

export type Entry =
  | {
      id: string
      kind: "user" | "assistant"
      text: string
      /** When each character arrived, for interfaces that animate them in. */
      arrivals: number[]
      final: boolean
      at: number
      /** From a previous call; shown dimmed. */
      past?: boolean
    }
  | { id: string; kind: "task"; taskID: string; text: string; status: TaskStatus; detail?: string; at: number }
  | {
      id: string
      kind: "notice"
      text: string
      tone: "info" | "error"
      at: number
      /** Words left out on that call, which can still be sent under this name. */
      keep?: { callID: string; id: string }
    }

export interface CallState {
  phase: Phase
  callID?: string
  sessionID?: string
  location?: Location
  voice?: string
  model?: string
  mode?: Mode
  engine?: Engine
  /** An engine before the one in use could not take the call. */
  switched?: boolean
  using?: Using
  /** What stood in for what on this call, the latest of each list. */
  fallbacks?: Fallback[]
  /** The one just told of, for as long as the strip says why. */
  note?: Fallback
  /** What the server last had to tell, by name, for as long as the strip says it. */
  told?: MessageKey
  /** The connection changed and words were lost, for as long as the strip says to say them again. */
  missed?: boolean
  /** Direct mode: what the user is saying, or has said and can still take back. */
  draft?: Draft
  /** The newest words held back as someone else's voice, and when. */
  leftOut?: { id: string; text: string; at: number }
  call?: number
  muted: boolean
  startedAt: number
  liveAt: number
  /** The microphone as the device delivers it, before noise suppression: 0 to 1. */
  inputLevel: number
  /** The microphone as Grok hears it: 0 to 1. */
  micLevel: number
  speakerLevel: number
  /** When Grok's voice was last heard from the speaker. */
  spokeAt?: number
  voiceActivity?: string
  mainActivity?: string
  queued: number
  devices?: { input: string; output: string }
  /** The system is asking the user to let this app use the microphone. */
  asking?: string
  /** The microphone that has delivered no sound at all for a while. */
  noInput?: string
  /**
   * The connection to Grok dropped and is being made again. The phase is "connecting" until
   * it is back; the call, its audio and its transcript stay.
   */
  reconnecting?: boolean
  entries: Entry[]
  error?: string
  /** Increments on every change so views can skip redundant work. */
  revision: number
  /** The message whose passage is being read again. */
  replaying?: string
  /** Hung up, with the microphone closed: only the passage being read is left. */
  hungUp?: boolean
  /** Where the last message of a direct call went, and when. */
  sent?: { sessionID: string; at: number }
}

export interface Started {
  callID: string
  url: string
  token: string
  model: string
  voice: string
  mode: Mode
  engine?: Engine
  switched?: boolean
  using?: Using
  fallbacks?: Fallback[]
  call: number
  previous: { role: "user" | "assistant"; text: string }[]
  notices?: string[]
  codes?: string[]
  /** A call in another window was ended to make room for this one. */
  moved?: boolean
}

/** What the server reports about a call, by the name of its event. */
export type ServerEvent =
  | {
      name: "state"
      callID: string
      state: "closed" | "error" | "reading"
      message?: string
      code?: string
      detail?: string
    }
  | { name: "notice"; callID: string; message: string; code?: string }
  | {
      name: "link"
      callID: string
      state: "reconnecting" | "restored"
      detail?: string
      /** Who took the call up again, when that is someone else than before. */
      engine?: Engine
      switched?: boolean
      voice?: string
      missed?: boolean
    }
  | { name: "transcript"; callID: string; role: "user" | "assistant"; text: string; final: boolean }
  | { name: "task"; callID: string; taskID: string; text: string; status: TaskStatus; detail?: string }
  | { name: "activity"; callID: string; scope: "voice" | "main"; busy: boolean; label?: string }
  | {
      name: "draft"
      callID: string
      id: string
      state: Draft["state"] | "sent" | "dropped"
      text: string
      sessionID?: string
      reason?: DropReason
      detail?: string
      until?: number
    }
  | { name: "control"; callID: string; action: "mute" }
  | { name: "opened"; callID: string; sessionID: string; page: string }
  | { name: "replaying"; callID: string; messageID?: string }
  | ({ name: "using"; callID: string; fallback?: Fallback; moved?: boolean } & Using)

/** How a reading with no call on ended. */
export type ReadingEvent = {
  readID: string
  state: "playing" | "standIn" | "done" | "stopped" | "failed"
  message?: string
  code?: "grokDown" | "grokDownSystem"
}
export type ReadAnswer = {
  started: boolean
  reason?: string
  code?: "readUnavailable" | "inCall" | "inMeeting"
  readID?: string
  url?: string
  token?: string
}

export interface CallRpc {
  start(
    input: {
      sessionID?: string
      page?: NewPage
      voice?: string
      fresh?: boolean
      settings?: CallSettings
      engine?: string
    },
    location: Location,
  ): Promise<Started>
  /** `finish`: the user hangs up, and the reply says whether a passage is still being read. */
  stop(callID: string, location: Location | undefined, finish?: boolean): Promise<unknown>
  alive(callID: string, location: Location | undefined): Promise<{ active: boolean }>
  say(callID: string, text: string, location: Location | undefined): Promise<unknown>
  /** Direct mode: what is on screen now. */
  screen(callID: string, screen: Screen, location: Location | undefined): Promise<unknown>
  /** Direct mode: send a waiting message now, or drop it; `keep` sends words that were left out. */
  draft(
    callID: string,
    action: "send" | "discard" | "keep",
    id: string,
    location: Location | undefined,
  ): Promise<unknown>
  /** Direct mode: the microphone is held open by its key, or has been let go. */
  hold(callID: string, open: boolean, location: Location | undefined, tap?: boolean, stops?: boolean): Promise<unknown>
  mute(callID: string, muted: boolean, location: Location | undefined): Promise<unknown>
  /** Changes a running call's settings, without starting it again. */
  settings?(callID: string, patch: Partial<CallSettings>, location: Location | undefined): Promise<{ applied: boolean }>
  /** Direct mode: read the passage of an answer again. */
  replay?(
    callID: string,
    sessionID: string,
    messageID: string,
    location: Location | undefined,
  ): Promise<{ started: boolean }>
  /** Reads all of an answer: in the call named, or with none by the speech list alone. */
  read?(
    input: { callID?: string; sessionID: string; messageID: string; readID: string; speed?: number; engine?: string },
    location: Location | undefined,
  ): Promise<ReadAnswer>
  preview?(
    input: { callID?: string; voice: string; text: string; readID: string; speed?: number },
    location: Location | undefined,
  ): Promise<ReadAnswer>
  unread?(callID: string | undefined, location: Location | undefined, readID?: string): Promise<unknown>
  readings?(handler: (event: ReadingEvent) => void): () => void
  /** Every event of every call on this server. The result stops listening. */
  listen(handler: (event: ServerEvent) => void): () => void
}

export interface CallHost {
  /** The speed chosen, for a reading with no call on. */
  speed?(): number
  /** The engine a call would be on, by the id of its entry: what reads with no call on. */
  engine?(): string | undefined
  /** A meeting is being recorded, which hears this computer: nothing is read aloud. */
  meeting?(): boolean
  /** Whether the microphone's level is to be raised, as the switch stands now. */
  autoGain?(): boolean
  /** Whether calls start muted and wait for the key, as the switch stands now. */
  pushToTalk?(): boolean
  rpc: CallRpc
  /** Starts the audio helper. Throws when it cannot. */
  helper(callbacks: HelperCallbacks): HelperLink
  text(key: MessageKey, variables?: Variables): string
  /** Something to say even when the call's own view is not on screen. */
  toast(message: string, kind: "ended" | "failed" | "no-input" | "reconnecting"): void
  timers: Timers
  /** A file as the microphone or the speaker (headless testing), and whether to lower other apps. */
  audio?: { input?: unknown; output?: unknown; duck?: boolean }
  /** Shows the session made for what was said on a new session's page. */
  opened?(sessionID: string, page: string): void
  /** The key that hangs up, named in the greeting. */
  shortcut?(): string | undefined
}

export interface StartInput {
  /** None on a new session's page, where `page` is. */
  sessionID?: string
  page?: NewPage
  location: Location
  voice?: string
  fresh?: boolean
  settings?: CallSettings
  /** The one engine to use, in place of the list's order. */
  engine?: string
  /** The call is to go to the local voice at once, for what is said while it starts. */
  expectLocal?: boolean
  /** Whether the microphone starts muted, where that is not left to the switch. */
  muted?: boolean
  /** Runs before anything else; a failure ends the attempt. */
  prepare?(): Promise<void>
}

/** What is said of words that did not become a message, by the server's reason. */
const UNSENT: Record<Exclude<DropReason, "nothing">, MessageKey> = {
  voice: "unsentVoice",
  screen: "unsentScreen",
  withdrawn: "unsentWithdrawn",
  no_session: "unsentNoSession",
  remote: "unsentRemote",
  failed: "unsentFailed",
  permission: "unsentPermission",
  unheard: "unsentUnheard",
}

export const HEARTBEAT_EVERY = 5_000
/** How long the strip says why one stood in for another. */
export const NOTE_FOR = 6_000
/** This many heartbeats in a row without an answer and the call is given up on. */
export const HEARTBEATS_MISSED = 3
/** A microphone that delivers no sound at all for this long gets a warning. */
export const NO_INPUT_AFTER = 5_000

const initial = (): CallState => ({
  phase: "idle",
  muted: false,
  startedAt: 0,
  liveAt: 0,
  inputLevel: 0,
  micLevel: 0,
  speakerLevel: 0,
  queued: 0,
  reconnecting: false,
  entries: [],
  revision: 0,
})

let entryCounter = 0
const nextID = () => `e${++entryCounter}`

/** Arrival times for `next`, reusing the timestamps of any shared prefix with `previous`. */
export function arrivalsFor(previous: string, previousArrivals: readonly number[], next: string, now: number) {
  const prev = [...previous]
  const chars = [...next]
  let shared = 0
  while (shared < prev.length && shared < chars.length && prev[shared] === chars[shared]) shared++
  const arrivals = previousArrivals.slice(0, shared)
  for (let index = shared; index < chars.length; index++) {
    // Stagger new characters so a burst of text ripples in rather than popping.
    arrivals.push(now + Math.min(90, (index - shared) * 6))
  }
  return arrivals
}

export type Stage = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "closing" | "error"

/** Sound from the speaker above this level is Grok's voice. */
const AUDIBLE = 0.12
const ECHO = 300
/** While a reply is being played, the pauses between its words and sentences are part of it. */
export const SPEAKING_HOLD = 2_500
/** Once the reply is over, or was cut off, the last of its sound has this long to end. */
export const SPEAKING_TAIL = 350

/**
 * Whether Grok is speaking: from the first sound of a reply to its end, not word by word. The
 * level alone drops in every pause, so the reply still open in the transcript, which the
 * server closes when it has been heard or cut off, says whether a pause is only a pause.
 */
export function speaking(state: CallState, now: number) {
  if (state.phase !== "live" || state.spokeAt === undefined) return false
  return now - state.spokeAt <= (replying(state) ? SPEAKING_HOLD : SPEAKING_TAIL)
}

/** Whether a reply is still open in the transcript. A task or a notice may have been added after it. */
export function replying(state: CallState) {
  for (let i = state.entries.length - 1; i >= 0 && i >= state.entries.length - 6; i--) {
    const entry = state.entries[i]
    if (entry.kind === "assistant" && !entry.final) return true
  }
  return false
}

/** What the call is doing right now, in the words an interface shows. */
export function stageOf(state: CallState, now: number): Stage {
  if (state.phase !== "live") return state.phase
  if (speaking(state, now)) return "speaking"
  if (state.voiceActivity) return "thinking"
  // In a direct call nobody thinks on the line: the session's work shows as its activity.
  if (state.mode === "direct") return "listening"
  // Their words are in and Grok's have not begun.
  const last = state.entries[state.entries.length - 1]
  if (last && last.kind === "user" && last.final && !last.past) return "thinking"
  return "listening"
}

export class CallCore {
  readonly state: CallState = initial()
  private readonly host: CallHost
  private readonly listeners = new Set<() => void>()
  private helper: HelperLink | undefined
  private unlisten: (() => void) | undefined
  private starting: number | undefined
  private generation = 0
  private disposed = false
  private tearingDown = false
  private torn: Promise<void> | undefined
  /** How often the user has hung up: a start still waiting for a call to end is withdrawn by it. */
  private hangUps = 0
  /** A hang-up that lets the reading finish has not been answered yet. */
  private finishing = false
  private stopPulse: (() => void) | undefined
  private stopNote: (() => void) | undefined
  private stopMissed: (() => void) | undefined
  private stopTold: (() => void) | undefined
  /** Heartbeats sent since the server last answered one. */
  private missed = 0
  private silentSince: number | undefined
  private noInputEntry: string | undefined
  /** The helper has its audio link to the server. */
  private linked = false
  /** Withdraws the wait for the server's word after the helper lost its audio link. */
  private cancelUnlinked: (() => void) | undefined
  /** What is on screen, and what the server was last told is. */
  private shown: Screen = {}
  private told: string | undefined

  private readonly key: MicKey
  /** The last thing told the server of the key or the mute, while it is unanswered. */
  private sending: Promise<void> | undefined

  constructor(host: CallHost) {
    this.host = host
    this.key = new MicKey({
      timers: host.timers,
      muted: () => this.state.muted,
      mute: (muted) => this.setMuted(muted),
      open: (open, tap) => this.tellKey(open, tap),
      hold: () => this.tellKey(true, false, true),
      // The speaker's echo outlasts its sound a little.
      sounding: () => {
        const { spokeAt } = this.state
        return spokeAt !== undefined && host.timers.now() - spokeAt < ECHO
      },
    })
    this.unlisten = host.rpc.listen((event) => this.onServerEvent(event))
  }

  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private changed() {
    this.state.revision++
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // A broken view must not break the call.
      }
    }
  }

  private set(patch: Partial<CallState>) {
    Object.assign(this.state, patch)
    this.changed()
  }

  /** Says why one stood in for another, for a while. */
  private note(note: Fallback) {
    this.stopNote?.()
    this.set({ note })
    this.stopNote = this.host.timers.after(NOTE_FOR, () => this.set({ note: undefined }))
  }

  /** Says what the server has to tell in the interface's words, on the strip for a while as well. */
  private tell(code: MessageKey) {
    this.notice(this.host.text(code), "error")
    this.stopTold?.()
    this.set({ told: code })
    this.stopTold = this.host.timers.after(NOTE_FOR, () => this.set({ told: undefined }))
  }

  private sayAgain() {
    this.stopMissed?.()
    this.set({ missed: true })
    this.stopMissed = this.host.timers.after(NOTE_FOR, () => this.set({ missed: undefined }))
  }

  private onServerEvent(event: ServerEvent) {
    const closing = this.state.phase === "closing" && !(this.finishing && event.name === "state")
    if (this.disposed || !this.active || closing || event.callID !== this.state.callID) return
    switch (event.name) {
      case "state": {
        if (event.state === "reading") return this.windDown()
        const key = event.code ? END_CODES[event.code] : undefined
        // The one that carries a time carries it as its detail.
        const time = event.code === "noQuotaUntil" ? clockTime(Number(event.detail)) : ""
        const message = key ? this.host.text(key, { detail: event.detail ?? "", time }) : event.message
        if (event.state === "error") void this.teardown(message ?? this.host.text("failed"))
        else void this.teardown(undefined, message)
        return
      }
      case "notice":
        if (event.code) this.tell(event.code as MessageKey)
        else this.notice(event.message, "error")
        return
      case "link": {
        if (event.state === "restored") {
          this.state.reconnecting = false
          if (event.engine) {
            this.state.engine = event.engine
            this.state.switched = event.switched
            if (event.voice) this.state.voice = event.voice
          }
          this.settleLive()
          if (event.missed) this.sayAgain()
          return
        }
        // The server keeps the call and makes the connection again. Until it says so nobody
        // is listening, which is what "connecting" tells the user.
        this.set({ phase: "connecting", reconnecting: true, voiceActivity: undefined })
        const message = this.host.text("reconnecting", { detail: event.detail ?? "" })
        this.notice(message, "error")
        this.host.toast(message, "reconnecting")
        return
      }
      case "transcript":
        this.transcript(event.role, event.text, event.final)
        return
      case "task":
        this.task(event.taskID, event.text, event.status, event.detail)
        return
      case "activity": {
        const label = event.busy ? (event.label ?? "working") : undefined
        this.set(event.scope === "voice" ? { voiceActivity: label } : { mainActivity: label })
        return
      }
      case "draft": {
        if (event.state !== "sent" && event.state !== "dropped") {
          const { id, state, text, until, reason, detail } = event
          return this.set({ draft: { id, state, text, until, ...(reason ? { reason, detail } : {}) } })
        }
        // Word of an earlier message can come after a newer one has begun.
        if (this.state.draft?.id === event.id) this.set({ draft: undefined })
        if (event.state === "sent" && event.sessionID)
          this.set({ sent: { sessionID: event.sessionID, at: this.host.timers.now() } })
        // A message that went shows as its task. Words that went nowhere are said to have.
        if (event.state === "dropped" && event.reason === "voice")
          this.set({ leftOut: { id: event.id, text: event.text, at: this.host.timers.now() } })
        if (event.state === "dropped" && event.reason && event.reason !== "nothing")
          this.notice(
            this.host.text(UNSENT[event.reason], { text: event.text, detail: event.detail ?? "" }),
            event.reason === "withdrawn" || event.reason === "voice" || event.reason === "screen" ? "info" : "error",
            event.reason === "voice" && this.state.callID ? { callID: this.state.callID, id: event.id } : undefined,
          )
        return
      }
      case "using": {
        const { engine, voice, loading, loadingID, switching, moved, fallback } = event
        // Where he has chosen an engine, nothing stands in for another any more.
        const stale = fallback?.list ?? (moved ? "engines" : undefined)
        const kept = (this.state.fallbacks ?? []).filter((each) => each.list !== stale)
        const using = {
          engine,
          voice,
          ...(loading ? { loading, loadingID } : {}),
          ...(switching ? { switching } : {}),
          ...(event.toXai ? { toXai: true } : {}),
        }
        this.set({ using, fallbacks: fallback ? [...kept, fallback] : kept, ...(moved ? { note: undefined } : {}) })
        if (fallback) this.note(fallback)
        return
      }
      case "opened":
        this.host.opened?.(event.sessionID, event.page)
        return
      case "replaying":
        this.set({ replaying: event.messageID })
        return
      case "control":
        // Said by voice. Only the button, or the key, unmutes.
        if (event.action === "mute" && !this.state.muted) this.toggleMute()
        return
    }
  }

  /**
   * What the interface shows now. On a direct call the server is told, because what the user
   * says goes to the session that was on screen when they began to say it.
   */
  screen(screen: Screen) {
    this.shown = screen
    this.tellScreen()
  }

  private tellScreen() {
    const { callID, location } = this.state
    if (!callID || this.state.mode !== "direct" || !this.active) return
    const telling = JSON.stringify([
      callID,
      this.shown.sessionID,
      this.shown.remote === true,
      this.shown.page,
      this.shown.from,
    ])
    if (telling === this.told) return
    this.told = telling
    void this.host.rpc.screen(callID, this.shown, location).catch(() => {
      // Told again with the next change.
      if (this.told === telling) this.told = undefined
    })
  }

  /**
   * Sends a waiting message of a direct call now, or drops it: the one named, which is the one
   * the user saw when they chose, or else the one shown now.
   */
  async draft(action: "send" | "discard", id = this.state.draft?.id) {
    const { callID, location } = this.state
    if (!callID || !this.active || !id) return
    await this.host.rpc.draft(callID, action, id, location).catch(() => undefined)
  }

  /** Sends words that were left out as someone else's. Once: its buttons go. */
  async keep(id: string) {
    const { callID, location, leftOut } = this.state
    if (!callID || !this.active) return
    for (const entry of this.state.entries)
      if (entry.kind === "notice" && entry.keep?.callID === callID && entry.keep.id === id) delete entry.keep
    this.set({ leftOut: leftOut?.id === id ? undefined : leftOut })
    await this.host.rpc.draft(callID, "keep", id, location).catch(() => undefined)
  }

  /** Changes the running call's settings. False when they only apply from the next call. */
  async settings(patch: Partial<CallSettings>) {
    const { callID, location, phase } = this.state
    if (!this.active || phase === "closing") return undefined
    if (!callID) return false
    const answer = await this.host.rpc.settings?.(callID, patch, location).catch(() => undefined)
    return answer?.applied ?? false
  }

  /** Reads the passage of an answer again. False when it could not be started. */
  async replay(sessionID: string, messageID: string) {
    const { callID, location } = this.state
    if (!callID || !this.active) return false
    const answer = await this.host.rpc.replay?.(callID, sessionID, messageID, location).catch(() => undefined)
    return answer?.started ?? false
  }

  get active() {
    return this.state.phase === "connecting" || this.state.phase === "live" || this.state.phase === "closing"
  }

  /** Whether this session is the one in the current call. */
  owns(sessionID: string | undefined) {
    return !!sessionID && this.active && sessionID === this.state.sessionID
  }

  /** The call is live once the helper is linked and Grok is connected, the first time and again. */
  private settleLive() {
    if (this.state.phase !== "connecting" || !this.linked || this.state.reconnecting) return
    // A call is as long as it has been since it first connected.
    const again = this.state.liveAt !== 0
    this.set({ phase: "live", liveAt: this.state.liveAt || this.host.timers.now() })
    if (again) return this.notice(this.host.text("reconnected"), "info")
    const first = this.state.fallbacks?.[0]
    if (first) this.note(first)
    const shortcut = this.host.shortcut?.()
    if (this.state.mode === "direct")
      return this.notice(
        shortcut ? this.host.text("connectedDirectShortcut", { shortcut }) : this.host.text("connectedDirect"),
        "info",
      )
    this.notice(shortcut ? this.host.text("connectedShortcut", { shortcut }) : this.host.text("connected"), "info")
  }

  /** Resolves once the call being hung up has ended, or is only reading. */
  private closed() {
    return new Promise<void>((resolve) => {
      const off = this.onChange(() => {
        if (this.state.phase === "closing") return
        off()
        resolve()
      })
    })
  }

  async start(input: StartInput) {
    // Asked for in the moment of hanging up: it starts once that call has ended.
    if (this.state.phase === "closing") {
      const asked = this.hangUps
      await this.closed()
      if (asked !== this.hangUps) return
    }
    if (this.tearingDown) await this.torn
    // A new call does not wait for what the last one is still reading.
    if (this.state.hungUp && this.active) await this.stop()
    if (this.disposed || this.active || this.starting !== undefined) return
    const generation = ++this.generation
    this.starting = generation
    const current = () => !this.disposed && this.generation === generation
    const { sessionID, page, location } = input
    this.silentSince = undefined
    this.noInputEntry = undefined
    this.linked = false
    // Nothing of the call before may stay, least of all its ID: the server's late word about
    // that call would be taken for this one's.
    const revision = this.state.revision
    for (const key of Object.keys(this.state)) delete (this.state as unknown as Record<string, unknown>)[key]
    Object.assign(this.state, initial(), {
      phase: "connecting" as Phase,
      sessionID,
      location,
      startedAt: this.host.timers.now(),
      muted: input.muted ?? this.host.pushToTalk?.() === true,
      revision,
      ...(input.expectLocal ? { engine: "local" as const } : {}),
    })
    this.notice(this.host.text(input.expectLocal ? "connectingLocal" : "connecting"), "info")
    try {
      await input.prepare?.()
      if (!current()) return
      const helper = this.host.helper({
        onEvent: (event) => {
          if (current() && this.helper === helper) this.onHelperEvent(event)
        },
        onExit: (code, stderr) => {
          if (!current() || this.helper !== helper) return
          this.key.lost()
          this.helper = undefined
          // It was not asked to go. Only a helper that leaves in good order is no failure.
          if (this.active) {
            const detail = stderr.trim().split("\n").pop() || (code === null ? "it was ended" : `exit code ${code}`)
            void this.stop(code === 0 ? undefined : this.host.text("helperStopped", { detail }))
          }
        },
      })
      this.helper = helper
      // Told before any device is open, so nothing is heard first.
      if (this.state.muted) helper.mute(true)
      const audio = this.host.audio ?? {}
      // A file needs nobody's leave. An older helper cannot say, and is taken at its word later.
      const access = audio.input ? undefined : await helper.access().catch(() => undefined)
      if (!current()) return
      if (access && (access.microphone === "denied" || access.microphone === "restricted"))
        throw this.denied(access.app)
      const opening = helper.start({
        input: audio.input,
        output: audio.output,
        duck: audio.duck,
        autoGain: this.host.autoGain?.(),
      })
      if (access && access.microphone === "undetermined") {
        // The system asks the user now. Grok is not called, and nothing is paid for, until
        // they have answered: a call that waits on a prompt would time out on the server.
        this.set({ asking: access.app ?? this.host.text("thisApp") })
        await opening
        if (!current()) return
      }
      // The devices open while Grok connects, so neither waits for the other.
      const [devices, started] = await Promise.allSettled([
        opening,
        this.host.rpc.start(
          {
            sessionID,
            ...(page ? { page } : {}),
            voice: input.voice,
            fresh: input.fresh,
            settings: input.settings,
            ...(input.engine ? { engine: input.engine } : {}),
          },
          location,
        ),
      ])
      if (started.status === "rejected") throw started.reason
      const call = started.value
      if (!current() || devices.status === "rejected") {
        // stop() could not know the call ID while this request was pending.
        await this.host.rpc.stop(call.callID, location).catch(() => undefined)
        if (devices.status === "rejected") throw devices.reason
        return
      }
      const past = call.previous.map((turn): Entry => ({
        id: nextID(),
        kind: turn.role,
        text: turn.text,
        arrivals: [],
        final: true,
        at: 0,
        past: true,
      }))
      this.set({
        callID: call.callID,
        voice: call.voice,
        model: call.model,
        mode: call.mode,
        engine: call.engine,
        switched: call.switched,
        using: call.using,
        fallbacks: call.fallbacks,
        call: call.call,
        entries: [...past, ...this.state.entries],
      })
      this.tellScreen()
      if (call.moved) this.notice(this.host.text("takenOver"), "info")
      for (const notice of call.notices ?? []) this.notice(notice, "info")
      this.heartbeat(call.callID)
      await helper.connect(call.url, call.token)
      if (!current()) return
      this.linked = true
      // A key that was down as the last call went is only pressed again once this helper has seen it up.
      if (this.key.awaiting) helper.hold()
      this.settleLive()
      for (const code of call.codes ?? []) this.tell(code as MessageKey)
    } catch (error) {
      if (current()) await this.teardown(this.describe(error))
    } finally {
      if (this.starting === generation) this.starting = undefined
    }
  }

  private denied(app: string | undefined) {
    return new Error(this.host.text("microphoneDenied", { app: app ?? this.host.text("thisApp") }))
  }

  private describe(error: unknown) {
    if (error instanceof HelperError && error.code === "microphone-denied") return this.denied(error.app).message
    const refused = error as { type?: unknown; data?: Unavailable } | undefined
    if (refused?.type === "unavailable") return unavailableText(this.host.text, refused.data)
    return describeError(error)
  }

  /**
   * Ends the call and starts it again where it was: in its own session and place, whichever
   * session is on screen. For what belongs to the connection, such as the voice.
   */
  async restart(input: {
    voice?: string
    fresh?: boolean
    settings?: CallSettings
    engine?: string
    expectLocal?: boolean
    prepare?(location: Location): Promise<void>
  }) {
    const { sessionID, location } = this.state
    const prepare = input.prepare
    if (!this.active || this.state.hungUp || (!sessionID && this.state.mode !== "direct") || !location) return
    await this.stop()
    // Read once a press that was under way has ended.
    const { muted } = this.state
    await this.start({
      sessionID,
      location,
      muted,
      voice: input.voice,
      fresh: input.fresh,
      settings: input.settings,
      engine: input.engine,
      expectLocal: input.expectLocal,
      prepare: prepare && (() => prepare(location)),
    })
  }

  /**
   * The user hangs up. A passage being read is read to its end; hanging up again, or
   * `stop`, ends it at once.
   */
  hangUp(): Promise<void> {
    this.hangUps++
    const { callID, location, phase, mode, hungUp } = this.state
    if (hungUp || phase !== "live" || mode !== "direct" || !callID) return this.stop()
    return this.finishReading(callID, location)
  }

  /** The one control: hangs up the running call; with none, or one that is ending, `start`s one. */
  toggle(start: () => Promise<unknown>): Promise<unknown> {
    return this.active && this.state.phase !== "closing" ? this.hangUp() : start()
  }

  private async finishReading(callID: string, location: Location | undefined) {
    this.key.end()
    this.helper?.deafen()
    this.set({ phase: "closing" })
    // The passage may be over before the server has answered, and it says so only once.
    this.finishing = true
    const reply = (await this.host.rpc.stop(callID, location, true).catch(() => undefined)) as
      | { reading?: boolean }
      | undefined
    this.finishing = false
    if (this.state.callID !== callID || !this.active) return
    if (reply?.reading) return this.windDown()
    await this.teardown()
  }

  /** The microphone closes, and the call stays only to read. */
  private windDown() {
    if (!this.state.hungUp) {
      this.key.end()
      this.helper?.deafen()
    }
    this.set({
      phase: "live",
      hungUp: true,
      draft: undefined,
      leftOut: undefined,
      asking: undefined,
      noInput: undefined,
      voiceActivity: undefined,
      mainActivity: undefined,
      inputLevel: 0,
      micLevel: 0,
    })
  }

  async stop(failure?: string) {
    this.invalidateStart()
    if (!this.active) return
    this.key.end()
    this.set({ phase: "closing" })
    const { callID, location } = this.state
    if (callID) await this.host.rpc.stop(callID, location).catch(() => undefined)
    // A later call is not this one's to end.
    if (this.state.callID !== callID) return
    await this.teardown(failure)
  }

  private invalidateStart() {
    const attempt = this.generation
    this.generation++
    if (this.starting === attempt) this.starting = undefined
  }

  private async teardown(failure?: string, reason?: string) {
    if (this.state.phase === "idle" || this.state.phase === "error" || this.tearingDown) return
    this.invalidateStart()
    this.tearingDown = true
    try {
      this.torn = this.finishTeardown(failure, reason)
      await this.torn
    } finally {
      this.tearingDown = false
    }
  }

  /** Tells the server this window still owns the call, so abandoned calls get cleaned up. */
  private heartbeat(callID: string) {
    this.stopPulse?.()
    this.missed = 0
    this.stopPulse = this.host.timers.every(HEARTBEAT_EVERY, () => void this.checkAlive(callID))
  }

  private async checkAlive(callID: string) {
    const current = () => this.state.callID === callID && this.active
    if (!current()) {
      this.stopPulse?.()
      this.stopPulse = undefined
      return
    }
    // One that never comes back is as bad as one that fails.
    if (this.missed >= HEARTBEATS_MISSED) return this.lostServer(callID)
    this.missed++
    const reply = await this.host.rpc.alive(callID, this.state.location).catch(() => undefined)
    if (!current()) return
    if (!reply) {
      if (this.missed >= HEARTBEATS_MISSED) await this.lostServer(callID)
      return
    }
    this.missed = 0
    // The server no longer knows this call (e.g. it restarted): close it here too.
    if (!reply.active) await this.teardown(undefined, this.host.text("closed"))
  }

  /**
   * The server cannot be reached, so nothing said now gets anywhere: end the call here, which
   * closes the helper, and with it the microphone and the ducking of other audio.
   */
  private async lostServer(callID: string) {
    // Not waited for: it may never answer. The server ends a call nobody keeps alive anyway.
    void this.host.rpc.stop(callID, this.state.location).catch(() => undefined)
    await this.teardown(this.host.text("lostServer"))
  }

  private async finishTeardown(failure?: string, reason?: string) {
    this.stopNote?.()
    this.state.note = undefined
    this.stopMissed?.()
    this.state.missed = undefined
    this.stopTold?.()
    this.state.told = undefined
    this.stopPulse?.()
    this.stopPulse = undefined
    this.cancelUnlinked?.()
    this.cancelUnlinked = undefined
    this.key.end()
    const helper = this.helper
    this.helper = undefined
    await helper?.close().catch(() => helper.kill())
    const lasted = this.state.liveAt ? this.host.timers.now() - this.state.liveAt : 0
    this.silentSince = undefined
    this.noInputEntry = undefined
    this.linked = false
    this.set({
      reconnecting: false,
      hungUp: undefined,
      phase: failure ? "error" : "idle",
      error: failure,
      voiceActivity: undefined,
      mainActivity: undefined,
      draft: undefined,
      leftOut: undefined,
      asking: undefined,
      noInput: undefined,
      inputLevel: 0,
      micLevel: 0,
      speakerLevel: 0,
      spokeAt: undefined,
    })
    if (failure) {
      this.notice(failure, "error")
      this.host.toast(failure, "failed")
      return
    }
    const duration = !lasted
      ? undefined
      : lasted < 60_000
        ? this.host.text("underMinute")
        : this.host.text("minutes", { minutes: Math.max(1, Math.round(lasted / 60_000)) })
    const variables = { reason: reason?.toLowerCase() ?? "", duration: duration ?? "" }
    const summary = this.host.text(
      reason ? (duration ? "endedReasonAfter" : "endedReason") : duration ? "endedAfter" : "ended",
      variables,
    )
    this.notice(summary, "info")
    this.host.toast(summary, "ended")
  }

  /** What the call is doing right now. */
  stage(): Stage {
    return stageOf(this.state, this.host.timers.now())
  }

  toggleMute() {
    if (!this.active || this.state.hungUp) return
    this.key.drop()
    this.setMuted(!this.state.muted)
  }

  /** Push to talk was switched on during a call. */
  muteForTalk() {
    if (!this.active || this.state.hungUp) return
    this.key.drop()
    this.setMuted(true)
  }

  /** The shortcut went down: a tap mutes or unmutes, held it does so for as long as it is held. */
  micKey() {
    // With no helper to watch for its release, the key does nothing.
    const helper = this.helper
    // Only while live: before that the strip does not show the microphone, which may not open unseen.
    if (this.state.phase !== "live" || this.state.hungUp || !helper?.watching || !this.key.down()) return
    try {
      helper.hold()
    } catch {
      this.key.lost()
    }
  }

  /** The window the key was pressed in lost focus. */
  micKeyLost() {
    this.key.lost()
  }

  /** Two requests under way at once may arrive the other way round: one waits for the one before. */
  private inOrder(send: () => Promise<unknown>) {
    const sent = this.sending ? this.sending.then(send) : send()
    const answered: Promise<void> = sent
      .catch(() => undefined)
      .then(() => undefined)
      .finally(() => {
        if (this.sending === answered) this.sending = undefined
      })
    this.sending = answered
  }

  private tellKey(open: boolean, tap?: boolean, stops?: boolean) {
    const { callID, location, mode } = this.state
    if (callID && mode === "direct") this.inOrder(() => this.host.rpc.hold(callID, open, location, tap, stops))
  }

  private setMuted(muted: boolean) {
    this.set({ muted })
    this.helper?.mute(muted)
    // A message in the making is not sent on its own while muted.
    const { callID, location, mode } = this.state
    if (callID && mode === "direct") this.inOrder(() => this.host.rpc.mute(callID, muted, location))
    this.watchInput(false)
  }

  async say(text: string) {
    const callID = this.state.callID
    if (!callID || !this.active) return
    await this.host.rpc.say(callID, text, this.state.location).catch(() => undefined)
    const now = this.host.timers.now()
    this.entry({ id: nextID(), kind: "user", text, arrivals: arrivalsFor("", [], text, now), final: true, at: now })
  }

  private onHelperEvent(event: HelperEvent) {
    switch (event.type) {
      case "levels":
        // Levels arrive 20 times a second; views animate on their own clock, so skip listeners.
        this.state.inputLevel = Number(event.input) || 0
        this.state.micLevel = Number(event.mic) || 0
        this.state.speakerLevel = Number(event.speaker) || 0
        if (this.state.speakerLevel > AUDIBLE) this.state.spokeAt = this.host.timers.now()
        this.watchInput(event.silent === true)
        this.key.level(Number(event.mic) || 0)
        return
      case "released":
        this.key.up()
        return
      case "access":
        if (event.microphone !== "asking") return
        this.set({ asking: typeof event.app === "string" ? event.app : this.host.text("thisApp") })
        this.notice(this.host.text("microphoneAsking", { app: this.state.asking ?? "" }), "info")
        return
      case "audio": {
        const input = event.input as { name?: string } | undefined
        const output = event.output as { name?: string } | undefined
        this.set({
          asking: undefined,
          devices: { input: input?.name ?? "microphone", output: output?.name ?? "speaker" },
        })
        return
      }
      case "disconnected": {
        this.key.lost()
        // The server says why the call ended; this covers the case where it cannot. The wait
        // belongs to this helper's call: it ends with it and can never hang up another.
        const helper = this.helper
        this.cancelUnlinked?.()
        this.cancelUnlinked = this.host.timers.after(2_000, () => {
          this.cancelUnlinked = undefined
          if (helper && this.helper === helper && this.active) void this.stop(this.host.text("linkClosed"))
        })
        return
      }
      case "warning":
        this.notice(String(event.message), "info")
        return
      case "error":
        this.key.lost()
        if (event.fatal) void this.stop(String(event.message))
        return
    }
  }

  /**
   * A microphone that is switched off, out of range or muted on the device still delivers
   * audio: all zeros. The helper reports that apart from the quiet of a room, and after a few
   * seconds of it the user is told, until sound arrives. Muting here is not a dead microphone.
   */
  private watchInput(silent: boolean) {
    if (this.state.phase !== "live" || this.state.muted || this.state.hungUp || !silent) {
      this.silentSince = undefined
      if (this.state.noInput === undefined) return
      const stale = this.noInputEntry
      this.noInputEntry = undefined
      this.set({ noInput: undefined, entries: this.state.entries.filter((entry) => entry.id !== stale) })
      return
    }
    const now = this.host.timers.now()
    if (this.silentSince === undefined) this.silentSince = now
    if (this.state.noInput !== undefined || now - this.silentSince < NO_INPUT_AFTER) return
    const device = this.state.devices?.input ?? this.host.text("theMicrophone")
    const message = this.host.text("noInput", { device })
    this.noInputEntry = nextID()
    this.state.noInput = device
    this.entry({ id: this.noInputEntry, kind: "notice", text: message, tone: "error", at: now })
    this.host.toast(message, "no-input")
  }

  private entry(entry: Entry) {
    this.set({ entries: [...this.state.entries.slice(-199), entry] })
  }

  private notice(text: string, tone: "info" | "error", keep?: { callID: string; id: string }) {
    this.entry({ id: nextID(), kind: "notice", text, tone, at: this.host.timers.now(), ...(keep ? { keep } : {}) })
  }

  private transcript(role: "user" | "assistant", text: string, final: boolean) {
    const now = this.host.timers.now()
    const entries = this.state.entries
    let open: Extract<Entry, { kind: "user" | "assistant" }> | undefined
    for (let i = entries.length - 1; i >= 0 && i >= entries.length - 6; i--) {
      const candidate = entries[i]
      if (candidate.kind === role && !candidate.final) {
        open = candidate
        break
      }
    }
    if (!open) {
      const clean = final ? text.trim() : text.trimStart()
      if (!clean) return
      this.entry({ id: nextID(), kind: role, text: clean, arrivals: arrivalsFor("", [], clean, now), final, at: now })
      return
    }
    const next = final ? text.trim() : text.trimStart()
    if (final && !next) {
      this.set({ entries: entries.filter((entry) => entry !== open) })
      return
    }
    open.arrivals = arrivalsFor(open.text, open.arrivals, next, now)
    open.text = next
    open.final = final
    this.changed()
  }

  private task(taskID: string, text: string, status: TaskStatus, detail?: string) {
    const existing = this.state.entries.find(
      (entry): entry is Extract<Entry, { kind: "task" }> => entry.kind === "task" && entry.taskID === taskID,
    )
    if (existing) {
      existing.status = status
      existing.detail = detail
    } else {
      this.state.entries = [
        ...this.state.entries.slice(-199),
        { id: nextID(), kind: "task", taskID, text, status, detail, at: this.host.timers.now() },
      ]
    }
    this.state.queued = this.state.entries.filter((entry) => entry.kind === "task" && entry.status === "queued").length
    this.changed()
  }

  async dispose() {
    this.disposed = true
    this.unlisten?.()
    this.unlisten = undefined
    await this.stop()
    this.listeners.clear()
  }
}

const two = (value: number) => String(value).padStart(2, "0")

/**
 * A date and time of day. Written out by hand: the desktop app's runtime formats no dates of
 * its own, and gives a UTC timestamp instead.
 */
export function clockTime(milliseconds: number) {
  const at = new Date(milliseconds)
  return `${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** What the server says of a call that could not start for want of a voice service. */
export interface Unavailable {
  quota?: boolean
  unreachable?: boolean
  lack?: string
  keyless?: boolean
  until?: number
}

export function unavailableText(text: CallHost["text"], why: Unavailable | undefined) {
  if (why?.lack)
    return text(why.keyless ? "startLackingKeyless" : "startLacking", { why: text(`lack.${why.lack}` as MessageKey) })
  if (why?.unreachable) return text("startNoGrok")
  if (!why?.quota) return text("startUnavailable")
  return why.until ? text("startNoQuotaUntil", { time: clockTime(why.until) }) : text("startNoQuota")
}

/** Readable text for errors from the helper, RPC or network, which are not always Errors. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  if (error && typeof error === "object") {
    const value = error as { message?: unknown; data?: { message?: unknown }; error?: unknown }
    if (typeof value.message === "string") return value.message
    if (typeof value.data?.message === "string") return value.data.message
    if (value.error !== undefined && value.error !== error) return describeError(value.error)
    try {
      return JSON.stringify(error)
    } catch {}
  }
  return String(error)
}

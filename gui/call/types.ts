/**
 * What a call is made of, as the two interfaces and the server see it: its state, the server's
 * methods and events, and what the interface that owns the call has to provide.
 */
import type { HelperLink, HelperListener } from "./helper"
import type { MessageKey, Variables } from "./messages"
import type { Timers } from "./timers"

/**
 * Where a call is in its life. It is asked for and `connecting` until the helper and the server
 * are linked, then `live`. While the server makes the voice's connection again it is
 * `reconnecting`. A hang-up in the middle of a passage leaves it `reading`, the microphone
 * closed, until the passage is over. It is `closing` while it is taken down, and then `idle`, or
 * `error` where it ended in failure.
 */
export type Phase = "idle" | "connecting" | "live" | "reconnecting" | "reading" | "closing" | "error"
export type TaskStatus = "queued" | "running" | "done" | "failed" | "cancelled"
export type Location = { directory: string; workspaceID?: string }
/** Why words said on a call did not become a message. */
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
  /** Whether the local engine is set up. `reason` says why it is not. */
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

/** How a message sent to a working session is delivered. */
export type FollowUp = "steer" | "queue"

/** The message the user is making on a call, until it is sent or dropped. */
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

/** What every line of a call's transcript has: a name, and when it was put there. */
interface Written {
  id: string
  at: number
}

/** A turn: what the user is taken to have said, or what was read to them. */
export interface Turn extends Written {
  kind: "user" | "assistant"
  text: string
  /** Not while more of it may come. */
  final: boolean
  /** When each character arrived, for interfaces that animate them in. */
  arrivals: number[]
}

/** A message made of what was said, and what has become of it in the session. */
export interface Task extends Written {
  kind: "task"
  taskID: string
  text: string
  status: TaskStatus
  detail?: string
}

/** Something the call has to say of itself. */
export interface Notice extends Written {
  kind: "notice"
  text: string
  tone: "info" | "error"
  /** Words left out on that call, which can still be sent under this name. */
  keep?: { callID: string; id: string }
}

export type Entry = Turn | Task | Notice

/** Which call this is, where it was begun and since when. Times are 0 until then. */
export interface CallIdentity {
  callID?: string
  sessionID?: string
  location?: Location
  /** Its number among the calls of the session. */
  call?: number
  /** When it was asked for, which also tells it from the call before. */
  startedAt: number
  /** When it first went live: its length is counted from here, over reconnections. */
  liveAt: number
}

/** Who listens and speaks on it. */
export interface CallService {
  voice?: string
  model?: string
  engine?: Engine
  /** An engine before the one in use could not take the call. */
  switched?: boolean
  using?: Using
  /** What stood in for what on this call, the latest of each list. */
  fallbacks?: Fallback[]
}

/** The sound devices, as the helper has them. */
export interface CallAudio {
  devices?: { input: string; output: string }
  muted: boolean
  /** The system is asking the user to let this app use the microphone. */
  asking?: string
  /** The microphone that has delivered no sound at all for a while. */
  noInput?: string
  levels: Levels
  /** When the voice was last heard from the speaker. */
  spokeAt?: number
}

/** How loud it is just now, 0 to 1. It changes 20 times a second, and is no change of the call. */
export interface Levels {
  /** The microphone as the device delivers it, before noise suppression. */
  input: number
  /** The microphone as it is sent on. */
  sent: number
  speaker: number
}

/** What the strip says for a while, and no longer. */
export interface CallNotes {
  /** A stand-in that was just told of, and why. */
  note?: Fallback
  /** What the server last had to tell, by name. */
  told?: MessageKey
  /** The connection changed and words were lost, which are to be said again. */
  missed?: boolean
}

/** What has been said, and what is being said or read. */
export interface Conversation {
  entries: Entry[]
  /** What the user is saying, or has said and can still take back. */
  draft?: Draft
  /** The newest words held back as someone else's voice, and when. */
  leftOut?: { id: string; text: string; at: number }
  /** Where the last message of a call went, and when. */
  sent?: { sessionID: string; at: number }
  /** What the session is doing, as the server names it. */
  mainActivity?: string
  /** The message whose passage is being read again. */
  replaying?: string
  /** The reading that can be paused, gone on with and moved in. */
  controls?: { readID: string; paused: boolean }
}

export interface CallState extends CallIdentity, CallService, CallAudio, CallNotes, Conversation {
  phase: Phase
  /** Why it failed, or is being closed over. */
  error?: string
  /** Goes up with each change: a view that has drawn this number has nothing new to draw. */
  revision: number
}

export interface Started {
  callID: string
  url: string
  token: string
  model: string
  voice: string
  engine?: Engine
  switched?: boolean
  using?: Using
  fallbacks?: Fallback[]
  call: number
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
  | { name: "activity"; callID: string; busy: boolean; label?: string }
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
  | { name: "controls"; callID: string; readID?: string; paused?: boolean }
  | ({ name: "using"; callID: string; fallback?: Fallback; moved?: boolean } & Using)

/** How a reading with no call on ended. */
export type ReadingEvent = {
  readID: string
  state: "playing" | "standIn" | "done" | "stopped" | "failed"
  message?: string
  code?: "grokDown" | "grokDownSystem"
}
/** A stretch of an answer: `Place` in `src/server/replay.ts`. */
export type Place = { passage: number; at: number }
/** Of an answer: from one place to another, as it was at `revision`. */
export type ReadPart = { from?: Place; to?: Place; revision?: string }
/** What can be done with a reading: pause it or go on, or move to another of its sections. */
export type ReadingMove = "toggle" | "previous" | "next"

export type ReadAnswer = {
  started: boolean
  reason?: string
  code?: "readUnavailable" | "inCall" | "inMeeting" | "answerChanged" | "nothingToRead"
  readID?: string
  url?: string
  token?: string
  /** Nothing further to read: it is over. */
  ended?: boolean
}

export interface CallRpc {
  start(
    input: {
      sessionID?: string
      page?: NewPage
      voice?: string
      settings?: CallSettings
      engine?: string
    },
    location: Location,
  ): Promise<Started>
  /** `finish`: the user hangs up, and the reply says whether a passage is still being read. */
  stop(callID: string, location: Location | undefined, finish?: boolean): Promise<unknown>
  alive(callID: string, location: Location | undefined): Promise<{ active: boolean }>
  /** What is on screen now. */
  screen(callID: string, screen: Screen & { followUp?: FollowUp }, location: Location | undefined): Promise<unknown>
  /** Send a waiting message now, or drop it; `keep` sends words that were left out. */
  draft(
    callID: string,
    action: "send" | "discard" | "keep",
    id: string,
    location: Location | undefined,
  ): Promise<unknown>
  /** The microphone is held open by its key, or has been let go. */
  hold(callID: string, open: boolean, location: Location | undefined, tap?: boolean, stops?: boolean): Promise<unknown>
  mute(callID: string, muted: boolean, location: Location | undefined): Promise<unknown>
  /** Changes a running call's settings, without starting it again. */
  settings?(callID: string, patch: Partial<CallSettings>, location: Location | undefined): Promise<{ applied: boolean }>
  /** Read the passage of an answer again. */
  replay?(
    callID: string,
    sessionID: string,
    messageID: string,
    location: Location | undefined,
  ): Promise<{ started: boolean }>
  /** Reads all of an answer: in the call named, or with none by the speech list alone. */
  read?(
    input: {
      callID?: string
      sessionID: string
      messageID: string
      readID: string
      speed?: number
      engine?: string
    } & ReadPart,
    location: Location | undefined,
  ): Promise<ReadAnswer>
  preview?(
    input: { callID?: string; voice: string; text: string; readID: string; speed?: number },
    location: Location | undefined,
  ): Promise<ReadAnswer>
  unread?(callID: string | undefined, location: Location | undefined, readID?: string): Promise<unknown>
  control?(
    input: {
      callID?: string
      readID: string
      action: ReadingMove
      next?: string
      speed?: number
      engine?: string
    },
    location?: Location,
  ): Promise<ReadAnswer>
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
  helper(listener: HelperListener): HelperLink
  text(key: MessageKey, variables?: Variables): string
  /** Something to say even when the call's own view is not on screen. */
  toast(message: string, kind: "ended" | "failed" | "no-input" | "reconnecting"): void
  timers: Timers
  /** A file as the microphone or the speaker (headless testing). */
  audio?: { input?: unknown; output?: unknown }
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

/**
 * The call is the user's voice into a session and that session's answers read
 * back to them, with no second model in between.
 *
 * What they say becomes a message when they have finished a thought: the speech service
 * reports a stretch of speech over after `SENTENCE.silence` of quiet, and the message is held
 * for `SENTENCE.hold` more, which starts again whenever they go on. It goes to the session
 * that was on screen when they began to speak, as their words and nothing else; with polishing on,
 * a tidied version may stand under them (`polish.ts`).
 *
 * Of what the session does, three things are spoken: the passage it marks for reading aloud
 * (or the opening of an answer that marks none), a permission request, and that a message
 * could not be delivered. What they type in the meantime is answered aloud too, once, when the
 * run is over. With the local engine a request is put as a question and can be answered; with any
 * other it is only said to be waiting on screen. They are said one at a time and never while the
 * user is speaking; the next piece of a long text is made while the one before it is heard. A few
 * fixed phrases act on the call itself when one is all that was said.
 */
import type { Plugin } from "@opencode/plugin"

import type { DraftState, DropReason, FollowUp, NewPage, TaskStatus } from "../shared/rpc"
import { toolLabel } from "./activity"
import { systemClock, type Clock } from "./clock"
import { audible, decides, viewOf, type Said } from "./consent"
import type { Judgement } from "./ears"
import { opening, spokenPassage } from "./handoff"
import type { CallLog } from "./log"
import {
  command,
  decision,
  filler,
  from,
  languageOf,
  line,
  question,
  trailingOff,
  joined,
  deferred,
  type Command,
  type Decision,
  type Language,
  type Line,
} from "./phrases"
import { withTidied, type Polisher, type Tidied, type Wait } from "./polish"
import { moved, sentenceAt, type Move } from "./position"
import { clip, readable } from "./prose"
import { restOf } from "./replay"
import type { Hearing, Mouth, Spoken } from "./speech"
import { working } from "./working"

type Context = Plugin.Context

/** When a thought is taken as finished. Both are plugin options, in milliseconds. */
export const SENTENCE = {
  /** Quiet after which the speech service reports a stretch of speech as over. */
  silence: 1_000,
  /**
   * How long the message is then held for more, unless the caller says otherwise. Speech in
   * that time goes on with the same message. With the quiet above and the time the service
   * takes to report, a pause of up to about 2 seconds stays inside one message.
   */
  hold: 1_000,
}

/** How many stretches held back as someone else's can still be sent, from the transcript. */
const LEFT_OUT = 50

export const DIRECT = {
  /** How long words wait for a session to be on screen before they are dropped. */
  parked: 30_000,
  /** The hold after a sentence that the transcription marks as breaking off. */
  trailing: 6_000,
  /**
   * How long the words of a stretch that has ended are waited for. They come within two seconds;
   * past this, what had been made out of the stretch stands for it, so that one stretch whose
   * words never come does not hold back everything said after it.
   */
  words: 8_000,
  /** How much of an answer that marks no passage is read: its first sentences, up to this many characters. */
  opening: 200,
  /** How often a text that could not be said is tried before it is given up. */
  tries: 3,
  /** For this long after a message went, "withdraw" is answered with that it has gone. */
  recall: 30_000,
  /** The longest the key's release waits for recognition to report what was said while it was down. */
  caughtUp: 1_000,
  /** How long before the key went down speech may be reported to begin and still be said under it. */
  early: 500,
  /** And how often it looks whether it has. */
  looking: 50,
  /** A permission request is left to the screen after this many answers that were neither yes nor no. */
  unclear: 2,
  /**
   * And after sound without words has cut its question short this many times: nobody can hear it out.
   * A reading is taken up again after such a sound fewer times than this.
   */
  cuts: 3,
  /** A permission request is given this long to be answered by itself before it is spoken of. */
  settling: 700,
  /** How long the server is asked whether a request still waits; unanswered, it is taken to. */
  lookup: 2_000,
  /**
   * An answer of a session that is not on screen waits this long for the session's new name, once
   * sessions have been renamed during the call: what renames them does so after the answer.
   */
  renaming: 4_000,
}

/** What the interface that started the call has on screen. */
export interface Screen {
  sessionID?: string
  /** The session is on another server, which this call cannot reach. */
  remote?: boolean
  /** No session yet: a new session's page, which words make one for. */
  page?: NewPage
  /** The new session's page that was typed on and sent, and is this session now. */
  from?: string
}

/** Nothing is on screen that words could go to, or make. */
const nowhere = (screen: Screen) => !screen.sessionID && !screen.remote && !screen.page

/** The message the user is making, for the interface to show. */
export interface DraftEvent {
  /** Names one message, so that word of one is not taken for word of another. */
  id: string
  state: DraftState
  /** Their words so far. */
  text: string
  sessionID?: string
  reason?: DropReason
  detail?: string
  /** When a held message goes, or a parked one is dropped. */
  until?: number
}

export interface DirectEvents {
  draft(draft: DraftEvent): void
  task(taskID: string, text: string, status: TaskStatus, detail?: string): void
  activity(busy: boolean, label?: string): void
  /** What is being read aloud, and when it ends what of it was heard. */
  read(text: string, final: boolean): void
  control(action: "mute"): void
  /** The answer whose passage is being read again. */
  replaying?(messageID?: string): void
  /** The reading that can be paused, gone on with and moved in; none where there is none. */
  controls?(reading?: { readID: string; paused: boolean }): void
  /** How a preview of a voice goes. */
  previewed?(readID: string, state: "playing" | "done" | "stopped" | "failed"): void
  /** A session was made for the words said on a new session's page. */
  opened?(sessionID: string, page: string): void
  notice(message: string, code?: string): void
  end(reason: string, code: string, failed?: boolean): void
}

interface Draft {
  /** It was muted as the key was pressed, and has had nothing said into it since. */
  waited?: boolean
  /** Left muted over a hold of the key: it goes only when he acts on it. */
  left?: boolean
  id: string
  /** Its wait is over and its session is being made: nothing holds it back any more. */
  committed?: boolean
  /** What was on screen when they began to speak. */
  screen: Screen
  /** Its stretches of speech, in order. */
  ids: string[]
  words: Map<string, string>
  partials: Map<string, string>
  /** Stretches whose words are not in yet. */
  open: Set<string>
  /** When they last stopped speaking; unset while they speak. */
  pausedAt?: number
  /** The hold is over. */
  held: boolean
  /** They asked for it to go now. */
  forced?: boolean
  /** It goes without a tidied version. */
  plain?: boolean
  /** The sessions whose permission requests only the screen could decide as some of it was said. */
  overRequests?: Set<string>
  /** It is ready, and its tidied version is being waited for. */
  polishing?: Wait
  cancelHold?: () => void
  parkedUntil?: number
  cancelPark?: () => void
  /** Why no session could be made for it. It waits until it is sent again or withdrawn. */
  failed?: string
  /** They have been told that no session is open. */
  told?: boolean
}

/** A message that went to a session, until that session's run has dealt with it. */
interface Task {
  id: string
  sessionID: string
  text: string
  /** The server's name for it, known from the moment the server says it has it. */
  inboxID?: string
  status: TaskStatus
  /** It is to wait for the work before it: true if so now, false if the client has steered it since. */
  queued?: boolean
  /** How many replies the session had written when it read this. */
  since?: number
  /** How far the session's work had got when it read this: messages read at the same point are answered together. */
  step?: number
  /** A passage the session wrote for it has been queued for reading. */
  answered?: boolean
}

interface Session {
  id: string
  title?: string
  busy: boolean
  /** An event has said whether it is working, which an earlier look must not overrule. */
  known: boolean
  /** Its last reply, and how many it has written during the call. */
  text: string
  texts: number
  /** Its tool calls and replies so far: how far its work has got. */
  steps: number
  /** The reply that was last queued for reading, so that the end of its run does not read it again. */
  told?: string
  /** `steps` as that last reply was written: more since, and a tool was called after it. */
  textAt?: number
  /** The queued message a run was started for, until the run has taken anything in. */
  own?: Task
  /** It read a message he typed: how many replies it had written by then. */
  typed?: number
  /** It is a subagent's. */
  child?: boolean
}

/** A text waiting to be said. */
interface Reading {
  kind: "answer" | "line" | "question" | "replay" | "preview"
  text: string
  /** A preview: the local voice it is said in, and what it is told as. */
  voice?: string
  readID?: string
  /** Whose it is. An answer names it when that session is not the one on screen, a question always. */
  sessionID?: string
  requestID?: string
  /** What is said of a question where voice cannot decide it. */
  notice?: string
  /** The answer a passage is read again from. */
  messageID?: string
  /** One text read in several pieces: all of them have this. */
  group?: string
  /** What it is a piece of that can be paused and moved in, and which of its pieces. */
  track?: Track
  at?: number
  /** How long its section had been heard before it, where it is taken up again, in milliseconds. */
  heard?: number
  /** How often a sound that was nothing of theirs has broken into it. */
  noises?: number
  tries: number
  /** It is not to be said after all. */
  withdrawn?: boolean
  /** A replay he asked for cut it short: what was not heard of it is said after. */
  displaced?: boolean
  /** More of the same message follows it: it is not named again. */
  follows?: boolean
  /** The connection went when some of it had sounded. */
  broke?: boolean
  /** The connection it was given to be said on. */
  connection?: number
}

/** A text of an answer in the pieces it is read in, each in a section. */
interface Track {
  /** By which the interface names it. */
  id: string
  sessionID: string
  messageID?: string
  pieces: readonly string[]
  sections: readonly number[]
  /** Read by the call of itself: the reply it was taken from, to be read on in that answer. */
  reply?: { text: string; said: string }
}

/** A place in a track: a piece, and what of it is still to be said. */
interface Spot {
  track: Track
  at: number
  text: string
  follows: boolean
  /** How long its section has been heard, in milliseconds. */
  heard: number
}

/** The reading that can be gone on with: paused, stopped or spoken over. */
interface Kept extends Spot {
  /** Paused: no other answer starts to be read meanwhile. */
  holding: boolean
  /** The piece that was cut, until it is known how much of it was heard. */
  item?: Reading
}

/** A text given to the mouth. */
interface Given {
  item: Reading
  /** As it was given, the session named where it is. */
  text: string
  mouth: Mouth
  /** All of its sound is here. */
  arrived?: boolean
  /** How it ended, where that was before its turn was taken note of. */
  spoken?: Spoken
  /** When its first sound was at the speaker. */
  began?: number
}

/** The permission request that is being put to the user. */
interface Asking {
  requestID: string
  sessionID: string
  /** What it asks for, to put it again in full. */
  text: string
  notice?: string
  /** When the question was last heard to its end, and on which connection (`consent.ts`). */
  heard?: { at: number; connection: number }
}

/** `item` from the sentence that had begun when `heard` characters of `said` had sounded. */
function fromSentence(item: Reading, said: string, heard: number): Reading {
  const at = sentenceAt(said, heard)
  return { ...item, tries: 0, withdrawn: false, ...(at ? { text: said.slice(at).trim(), follows: true } : {}) }
}

const letters = (text: string) => text.replace(/[\s\p{P}]+/gu, "")

/** Of the messages a run has read, those not answered yet that it read last; all of them if each has its answer. */
function lastRead<Item extends { step?: number; answered?: boolean }>(running: readonly Item[]) {
  const waiting = running.filter((task) => !task.answered)
  const newest = Math.max(...waiting.map((task) => task.step ?? 0))
  return waiting.length ? waiting.filter((task) => (task.step ?? 0) === newest) : running
}

/** Too short a text is found in any answer, which says nothing of its being that one. */
const TELLING = 10

/** Keeps the latest few. */
function remember(kept: Set<string>, id: string) {
  kept.add(id)
  if (kept.size > 64) kept.delete(kept.keys().next().value as string)
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

export class Direct implements Hearing {
  private mouth: Mouth | undefined
  private current: Screen = {}
  private screens: { at: number; screen: Screen }[] = []
  /** The messages being made, oldest first. There is more than one when the screen changed between them. */
  private drafts: Draft[] = []
  private get draft() {
    return this.drafts.at(-1)
  }
  /** How many connections have gone. */
  private connection = 0
  /** The stretches being said now. Two can be: one the microphone heard begin, and one the service reports. */
  private readonly voices = new Set<string>()
  private get speaking() {
    return this.voices.size > 0 || this.held
  }
  /** The microphone is held open by its key: what is said is one message until it is let go. */
  private held = false
  /** The user's microphone is muted. */
  private silenced = false
  private heldSince = 0
  /** The key was let go, and recognition is behind what was said under it: nothing goes yet. */
  private catching: { released: number; cancel: () => void } | undefined
  /** When the key was last held, from and to: the service may report what was said then much later. */
  private hold: { from: number; to: number } | undefined
  /** Stretches of a draft that was dropped while they were still being made out. */
  private readonly ignored = new Set<string>()
  /** Words held back as someone else's, newest last, to be sent if the user says so. */
  private readonly leftOut = new Map<string, { text: string; screen: Screen }>()
  /** Stretches known to be someone else's, whose words are still to come. */
  private readonly others = new Set<string>()
  /** What was on screen as each stretch began, until its words are in. */
  private readonly begun = new Map<string, Screen>()
  /** The permission requests that have not been decided, and the session of each. */
  private readonly requests = new Map<string, string>()
  /**
   * Those of them that only the screen can decide any more: their question could not be read
   * aloud, or the screen changed after it was put.
   */
  private readonly screenBound = new Set<string>()
  /** How often "only my voice" had changed when each of those questions was first put. */
  private readonly askedAt = new Map<string, number>()
  /** What was on screen as each question that may be answered by voice was first put. */
  private readonly askedOn = new Map<string, string>()
  /** How often each stretch that is still awaited has stopped. */
  private readonly pauses = new Map<string, number>()
  /** Stretches said while a permission request was open: when each began, and the question it was said over. */
  private readonly answering = new Map<string, Said & { over?: Reading; asked?: Asking }>()
  private asking: Asking | undefined
  /** Answers that were neither yes nor no, by request. */
  private readonly unclear = new Map<string, number>()
  private readonly cuts = new Map<string, number>()
  private queue: Reading[] = []
  /** Nothing new is begun to be said: the connection is about to be changed. */
  private heldOff = false
  /** What each open permission request asks, to have it put again by another voice. */
  private readonly questions = new Map<string, { text: string; notice: string }>()
  private reading: Reading | undefined
  /** What the mouth was given of it, and the next piece, given to be heard after it. */
  private given: Given | undefined
  private ahead: Given | undefined
  /** The reading the user's last words or key broke into, and where to take it up again. */
  private broken:
    | { item: Reading; after: Reading[]; rest?: Reading; cut?: boolean; stopped?: boolean; before?: Kept }
    | undefined
  private resumable: Kept | undefined
  /** The section being read, and when it would have begun had it been heard without a break. */
  private section: { track: Track; number: number; since?: number } | undefined
  /** What the interface was last told of the reading that can be controlled. */
  private controllable = ""
  /** Texts that were read in pieces, to tell the pieces of one from those of another. */
  private grouped = 0
  /** To be taken up again as the call is hung up by saying so. */
  private resume: Direct["broken"]
  /** They have hung up by saying so: nothing new is begun until `wind` says what is still read. */
  private leaving = false
  /** The passage being read is all that is left of the call. Set by `wind`. */
  private winding: (() => void) | undefined
  /** The requests that are not to be spoken of yet, and what calls that off. */
  private readonly settling = new Map<string, () => void>()
  /** The server is being asked about the text that is next, and that text once it has answered. */
  private checking = false
  private checked: Reading | undefined
  private readonly tasks = new Map<string, Task>()
  /** The interface was last told of work going on. */
  private atWork = false
  private readonly sessions = new Map<string, Session>()
  /** Sessions whose answers wait for their new name, and what ends the wait. */
  private readonly naming = new Map<string, () => void>()
  /** A session has been renamed during the call. */
  private renames = false
  /** Messages he typed that no session has read yet, and whether each is queued. */
  private readonly typed = new Map<string, { sessionID: string; queued: boolean }>()
  /** What is part of the turn it comes in: what plugins and background work sent, above all. */
  private readonly joining = new Set<string>()
  /** Messages read that nothing was known of, and how many replies their session had written by then. */
  private readonly strays = new Map<string, number>()
  /** Marks this call's messages, so that each is known as the server says it has it. */
  private readonly mark = crypto.randomUUID()
  private followUp: FollowUp = "steer"
  private readonly abort = new AbortController()
  private language: Language = "en"
  private counter = 0
  private drafted = 0
  private sentAt = Number.NEGATIVE_INFINITY
  private lastSession: string | undefined
  /** The sessions being made, by the page they are for. */
  private readonly making = new Map<string, Promise<unknown>>()
  /** The session each new session's page has become. */
  private readonly became = new Map<string, string>()
  /** Words were lost with a connection, which is said on the next one. */
  private missed = false
  private closed = false

  constructor(
    private readonly ctx: Context,
    private readonly events: DirectEvents,
    private readonly options: {
      hold: number
      polish?: Polisher
      /** No permission is asked or answered by voice. */
      screenOnly?: () => boolean
      /** Counts the changes of what decides that: switch, enrolment, a voice being saved. */
      voiceChanges?: () => number
    },
    private readonly clock: Clock = systemClock,
    private readonly log?: CallLog,
  ) {
    void this.watch()
  }

  // The interface

  /** The interface that started the call shows this now. */
  screen({ from: page, ...screen }: Screen) {
    // The app made a session of the page for what was typed there: it is the page's one, and
    // one still being made for what was said is not kept.
    if (page && screen.sessionID) this.made(page, screen.sessionID)
    this.current = screen
    this.screens = [...this.screens.slice(-15), { at: this.clock.now(), screen }]
    this.disarm(screen)
    // The piece made ahead may name its session where it is not to any more, or the reverse.
    if (this.ahead && this.worded(this.ahead.item) !== this.ahead.text) this.unprepare()
    if (screen.sessionID && !screen.remote) void this.look(screen.sessionID)
    if (screen.sessionID) this.nameKnown(screen.sessionID)
    if (nowhere(screen)) return
    // Words begun with no session on screen belong to the first one that is opened. A new
    // session's page may have had its agent or model changed since they began.
    for (const draft of this.drafts)
      if (nowhere(draft.screen) || (screen.page && draft.screen.page?.id === screen.page.id)) draft.screen = screen
    const follows = (kept: Screen) => nowhere(kept) || (!!screen.page && kept.page?.id === screen.page.id)
    for (const left of this.leftOut.values()) if (follows(left.screen)) left.screen = screen
    for (const [id, kept] of this.begun) if (follows(kept)) this.begun.set(id, screen)
    if (page || this.next()?.parkedUntil !== undefined) this.trySend()
  }

  /** Messages that go from now on are delivered this way. */
  follow(followUp: FollowUp) {
    this.followUp = followUp
  }

  /** What the user does to the waiting message by hand. */
  act(action: "send" | "discard" | "keep", id: string) {
    if (action === "keep") return this.keep(id)
    const index = this.drafts.findIndex((draft) => draft.id === id)
    // It has gone since the click: no other message is taken for it.
    if (index < 0) return
    const clicked = this.drafts[index]
    if (action === "discard") return this.drop(clicked, "withdrawn")
    this.caughtUp()
    // What was said before it still goes first.
    for (const draft of this.drafts.slice(0, index + 1))
      if (draft === clicked || (draft.failed === undefined && !draft.left)) this.hasten(draft)
    this.trySend()
  }

  /**
   * The key that holds the microphone open went down or was let go. While it is down no pause
   * ends a message, and nothing more is begun. A reading under way goes on until the press
   * `stops` it, being a hold. Let go, what was said goes as soon as its words are in.
   */
  keyed(open: boolean, tap = false, stops = false) {
    if (this.closed) return
    if (this.winding) return
    if (stops) this.cutOff()
    if (this.held === open) return
    this.held = open
    this.caughtUp()
    if (open) this.unprepare()
    // Only a tap: the microphone stays as the tap left it, and nothing is let go of.
    const released = !open && !tap
    if (open) this.heldSince = this.clock.now()
    else if (released) {
      this.hold = { from: this.heldSince, to: this.clock.now() }
      // The microphone is closed: nothing more belongs to what is open.
      this.mouth?.cut?.()
      if (this.outstanding()) this.catchUp()
    }
    for (const draft of this.drafts) {
      if (draft.committed) continue
      // One that was left muted and got nothing under the key goes on waiting for him.
      if (released && draft.waited) draft.left = true
      else if (released) draft.forced = true
      this.arm(draft)
    }
    const draft = this.draft
    if (draft && draft.parkedUntil === undefined)
      this.show(draft, draft.pausedAt === undefined ? "speaking" : "holding")
    if (open) return
    void this.trySend()
    this.pump()
  }

  /** Stops what is being read, and what is left of an answer asked for. */
  private cutOff() {
    this.breakInto()
    if (this.broken) this.broken.stopped = true
    this.queue = this.queue.filter((item) => item.kind !== "replay" && !this.partOfReading(item))
    if (!this.reading) return
    this.interrupt()
    this.mouth?.hush()
  }

  /**
   * Something said under the key has still to be reported. The local voice knows what it has in
   * hand; with Grok the microphone is listened to.
   */
  private outstanding() {
    const mouth = this.mouth
    if (!mouth) return false
    return !!mouth.behind?.(this.heldSince) || (!!mouth.local && this.drafts.some((d) => d.forced && d.open.size > 0))
  }

  private catchUp() {
    const released = this.clock.now()
    const look = () => {
      // With Grok there is a limit. The local voice has only what it was given by the time the
      // key was let go: its words, its failure or its time limit always come.
      const late = !this.mouth?.local && this.clock.now() - released >= DIRECT.caughtUp
      if (!late && this.outstanding())
        return void (this.catching = { released, cancel: this.clock.after(DIRECT.looking, look) })
      this.catching = undefined
      void this.trySend()
      this.pump()
    }
    this.catching = { released, cancel: this.clock.after(DIRECT.looking, look) }
  }

  private caughtUp() {
    this.catching?.cancel()
    this.catching = undefined
  }

  /**
   * The microphone was muted or unmuted. Muted, the message in the making is kept in sight and
   * does not go by itself; unmuted, it has its pause again.
   */
  muted(muted: boolean) {
    if (this.closed || this.silenced === muted) return
    // The key opens a muted microphone before it is known to be held.
    if (!muted) for (const draft of this.drafts) draft.waited = this.kept(draft)
    this.silenced = muted
    for (const draft of this.drafts) {
      if (draft.committed || draft.forced) continue
      if (!muted && draft.pausedAt !== undefined) draft.pausedAt = this.clock.now()
      this.arm(draft)
    }
    const draft = this.draft
    if (draft && draft.parkedUntil === undefined)
      this.show(draft, draft.pausedAt === undefined ? "speaking" : "holding")
    this.pump()
    void this.trySend()
  }

  /** A message that waits for the user to unmute, or to send it by hand. */
  private kept(draft: Draft) {
    return draft.left || (this.silenced && !draft.forced && !draft.committed && !draft.polishing)
  }

  /** How long a message is held for more from now on, a waiting one included. */
  wait(hold: number) {
    this.options.hold = hold
    for (const draft of this.drafts) this.arm(draft)
    const draft = this.draft
    if (draft && draft.parkedUntil === undefined && draft.pausedAt !== undefined) this.show(draft, "holding")
    void this.trySend()
  }

  private screenAt(at: number) {
    return (this.screens.findLast((entry) => entry.at <= at) ?? this.screens[0])?.screen ?? {}
  }

  // The mouth

  /** `mouth` speaks from now on, starting with what has been waiting. */
  attach(mouth: Mouth) {
    this.mouth = mouth
    // Who cannot be answered through it is not being asked.
    if (!mouth.local || this.screenOnly()) this.asking = undefined
    this.pump()
  }

  /**
   * The connection is gone. Speech that was still being made out went with it; what had been
   * heard whole is sent as it is. A permission question is disarmed, and asked again in full.
   */
  dropped() {
    this.stopPreview()
    this.caughtUp()
    this.mouth = undefined
    this.voices.clear()
    let lost = this.answering.size > 0
    this.answering.clear()
    this.connection++
    this.unprepare()
    const asking = this.asking
    if (asking) {
      if (this.reading?.requestID === asking.requestID) this.reading.withdrawn = true
      this.queueQuestion(asking, asking.text)
    }
    for (const draft of this.drafts) {
      for (const id of draft.open) {
        if (draft.partials.has(id)) lost = true
        draft.ids = draft.ids.filter((item) => item !== id)
      }
      draft.open.clear()
      draft.partials.clear()
      if (!draft.ids.length) this.drop(draft, "nothing")
      else {
        draft.forced = true
        this.arm(draft)
      }
    }
    this.trySend()
    this.missed ||= lost
  }

  /**
   * The call is connected again. `missed`: something the user said while nobody listened is
   * lost. `otherVoice`: another voice speaks from now on, which does not start over what had
   * begun to sound; only a question is put again. Returns whether he was told that words were lost.
   */
  resumed(missed: boolean, otherVoice = false) {
    const begun = this.queue.filter((item) => item.broke)
    for (const item of begun) item.broke = false
    const over = otherVoice ? begun.filter((item) => item.kind !== "question") : []
    if (over.length) {
      this.queue = this.queue.filter((item) => !over.includes(item))
      this.events.notice("A reading broke off as the voice changed. The rest of it is on screen.")
    }
    const lost = this.missed || missed
    if (lost) this.sayLine("missed")
    this.missed = false
    return lost
  }

  /** Nothing of the user's is in the making, and, with `reading`, nothing is being said. */
  between(reading = true) {
    if (this.speaking || this.catching || this.answering.size || (reading && this.reading)) return false
    return this.drafts.every(
      (draft) =>
        draft.parkedUntil !== undefined || draft.failed !== undefined || (this.kept(draft) && !draft.open.size),
    )
  }

  holdOff(on: boolean) {
    this.heldOff = on
    if (on) this.unprepare()
    else this.pump()
  }

  /** Another voice has the call: the permission requests that are still open are put by it. */
  reask() {
    for (const [requestID, sessionID] of this.requests) {
      const asked = this.questions.get(requestID)
      if (!asked || this.screenBound.has(requestID) || this.settling.has(requestID)) continue
      if (this.reading?.requestID === requestID || this.queue.some((item) => item.requestID === requestID)) continue
      this.queue.push({ kind: "question", ...asked, sessionID, requestID, tries: 0 })
    }
    this.pump()
  }

  /**
   * The call is being hung up: what was being read is read to the end of its passage, and
   * nothing else happens any more. `done` follows once that has been heard. False, with
   * nothing changed, where there is nothing to read.
   */
  wind(done: () => void) {
    if (this.closed || this.winding) return false
    const current = this.reading?.kind === "preview" ? undefined : this.reading
    const resume = this.resume?.rest
    const left = current
      ? this.queue.filter((item) => current.group && item.group === current.group)
      : resume
        ? [resume, ...this.resume!.after]
        : []
    // Broken off at its very end, nothing of a piece is left: asked to read that, a voice says
    // nothing and the call waits for it.
    const rest = left.filter((item) => /[\p{L}\p{N}]/u.test(item.text))
    this.leaving = false
    if (!current && !rest.length) return false
    this.winding = done
    this.queue = rest
    this.resumable = undefined
    this.controls()
    this.abort.abort()
    this.caughtUp()
    for (const draft of this.drafts) {
      draft.cancelHold?.()
      draft.cancelPark?.()
      this.unpolish(draft)
    }
    this.drafts = []
    this.voices.clear()
    this.held = false
    this.answering.clear()
    this.asking = undefined
    for (const cancel of this.settling.values()) cancel()
    this.settling.clear()
    this.stopPreview()
    this.pump()
    return true
  }

  /** What is being read is the last there is to read. */
  get lastPiece() {
    return !!this.winding && !this.queue.length
  }

  /** Remembers the reading that is about to be broken into. */
  private breakInto() {
    this.unprepare(true)
    const item = this.reading
    if (!item || item.kind === "preview") return
    this.broken = {
      item,
      after: this.queue.filter((next) => item.group && next.group === item.group),
    }
  }

  private partOfReading(item: Reading) {
    return !!this.reading?.group && item.group === this.reading.group
  }

  /**
   * What broke into a reading turned out to be a noise, or someone else: it goes on from the
   * sentence it was at. Not where it was stopped by hand, and not for ever.
   */
  private goOn() {
    const broken = this.broken
    this.broken = undefined
    const rest = broken?.rest
    if (!broken?.cut || broken.stopped || !rest || (rest.kind !== "answer" && rest.kind !== "replay")) return
    const noises = (rest.noises ?? 0) + 1
    if (noises >= DIRECT.cuts) return
    if (rest.track && this.resumable?.track === rest.track) this.resumable = broken.before
    const items = [{ ...rest, noises, displaced: false }, ...broken.after]
    this.queue.unshift(...items.filter((item) => /[\p{L}\p{N}]/u.test(item.text)))
  }

  /** Nothing of theirs is in the making besides this stretch. */
  private only(id: string) {
    return (
      [...this.voices].every((voice) => voice === id) &&
      this.drafts.every((draft) => draft.ids.every((other) => other === id))
    )
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.abort.abort()
    this.caughtUp()
    for (const draft of this.drafts) {
      draft.cancelHold?.()
      draft.cancelPark?.()
      this.unpolish(draft)
    }
    this.stopPreview()
    for (const cancel of this.settling.values()) cancel()
    for (const cancel of this.naming.values()) cancel()
    this.ahead = undefined
    this.queue = []
    this.mouth?.hush()
  }

  // The ears

  began(id: string, at?: number) {
    if (this.winding) return
    this.breakInto()
    this.voices.add(id)
    // Whatever is being read stops when they speak. The rest of it is not said again.
    const over = this.reading
    if (over) {
      this.interrupt()
      this.mouth?.hush()
    }
    this.ignored.delete(id)
    // Where its words go is settled now, whatever they turn out to be.
    this.begun.set(id, this.screenAt(at ?? this.clock.now()))
    if (this.answering.has(id)) return
    if (this.asking && !this.draftOf(id)) {
      const { requestID } = this.asking
      const cutShort = over?.kind === "question" ? over : undefined
      this.answering.set(id, { requestID, began: at, connection: this.connection, over: cutShort })
      return
    }
    this.join(id, at ?? this.clock.now())
  }

  private draftName() {
    return `draft_${++this.drafted}`
  }

  private draftOf(id: string) {
    return this.drafts.find((draft) => draft.ids.includes(id))
  }

  partial(id: string, text: string) {
    const draft = this.draftOf(id)
    if (!draft?.open.has(id)) return
    draft.partials.set(id, text)
    this.show(draft, draft.pausedAt === undefined ? "speaking" : "holding")
  }

  paused(id: string) {
    this.voices.delete(id)
    const draft = this.draftOf(id)
    if (!draft) return
    draft.pausedAt = this.clock.now()
    this.arm(draft)
    this.show(draft, "holding")
    // The wait for its words runs from when the stretch last stopped.
    const pause = (this.pauses.get(id) ?? 0) + 1
    this.pauses.set(id, pause)
    this.clock.after(DIRECT.words, () => {
      if (this.pauses.get(id) === pause) this.unheard(id)
    })
  }

  /**
   * The stretch is in someone else's voice, which is known before its words are: from now on
   * nothing waits for them.
   */
  another(id: string) {
    if (this.answering.has(id)) return
    this.pauses.delete(id)
    this.others.add(id)
    this.setAside(id)
    this.trySend()
  }

  heard(id: string, text: string, voice?: Judgement) {
    this.take(id, text, true, voice)
  }

  /** Too short to have stopped a reading by itself, the sound was a phrase: it does so now, and is obeyed. */
  phrase(id: string, text: string, voice?: Judgement) {
    // Muted, or the key not held: nothing of theirs is taken.
    if (this.winding || this.silenced || voice?.other) return
    this.began(id)
    this.take(id, text, true, voice)
  }

  /**
   * The words of a stretch that began are lost: the speech service could not take them down.
   * The stretch is left out of the message, and the user is shown and told, as after a drop.
   */
  gone(id: string) {
    this.voices.delete(id)
    this.pauses.delete(id)
    this.begun.delete(id)
    // Someone else's words are nobody's loss.
    if (this.others.delete(id)) return
    const draft = this.draftOf(id)
    const text = draft?.partials.get(id) ?? ""
    /** It stopped the question that is still being ended. */
    const cut = this.reading !== undefined && this.answering.get(id)?.over === this.reading
    this.answering.delete(id)
    this.log?.write({ type: "unsent", reason: "unheard", text })
    this.events.draft({ id: this.draftName(), state: "dropped", reason: "unheard", text })
    if (draft) {
      draft.ids = draft.ids.filter((item) => item !== id)
      draft.open.delete(id)
      draft.partials.delete(id)
      draft.words.delete(id)
      if (!draft.ids.length) this.drop(draft, "nothing")
      else {
        this.arm(draft)
        this.show(draft, draft.pausedAt === undefined ? "speaking" : "holding")
      }
    }
    // Should its words come after all, they are not a message.
    this.ignored.add(id)
    // A question it cut short has still to be heard, before anything can answer it.
    const asking = this.asking
    if (asking && !asking.heard && (this.reading?.requestID !== asking.requestID || cut))
      this.queueQuestion(asking, asking.text)
    this.sayLine("unheard")
    this.trySend()
  }

  /** The words of a stretch did not come. What was made out of it while it was said stands for it. */
  private unheard(id: string) {
    const draft = this.draftOf(id)
    if (this.closed || !draft?.open.has(id)) return
    const made = draft.partials.get(id) ?? ""
    this.log?.write({ type: "unheard", id, text: made })
    this.take(id, made, false)
    // Should they come after all, they are not a second message.
    this.ignored.add(id)
  }

  /** With only the user's voice taken, nothing said decides a permission. */
  private screenOnly() {
    return !!this.options.screenOnly?.()
  }

  /**
   * "Only my voice" has changed since this question was put: however it stands now, voice does
   * not decide it any more.
   */
  private revoked(requestID: string) {
    const put = this.askedAt.get(requestID)
    if (put === undefined || put === this.options.voiceChanges?.()) return false
    this.screenBound.add(requestID)
    return true
  }

  /** The words of one stretch. Only words heard whole can be a fixed phrase: a beginning is not all that was said. */
  private take(id: string, text: string, whole: boolean, voice?: Judgement) {
    if (this.winding) return
    this.pauses.delete(id)
    // Its words are in: it is not being said any more, whether or not its end was reported.
    if (whole) this.voices.delete(id)
    const on = this.begun.get(id)
    this.begun.delete(id)
    this.others.delete(id)
    if (this.ignored.delete(id)) return
    if (voice?.other) return this.leaveOut(id, text, on)
    // Enrolled since the question was put: these words are a message like any other.
    let began: number | undefined
    const said = this.answering.get(id)
    const put = said?.asked?.requestID ?? this.asking?.requestID
    const revoked = put !== undefined && this.revoked(put)
    if (this.screenOnly() || revoked) {
      if (this.asking) this.toScreen(this.asking)
      began = said?.began
      this.answering.delete(id)
    }
    const answer = this.answering.get(id)
    if (answer) {
      this.answering.delete(id)
      // Words only half made out decide nothing.
      return this.answered(text, whole ? answer : { ...answer, began: undefined })
    }
    if (!this.draftOf(id)) {
      // Words with no speech reported before them: nobody knows when it began.
      if (this.asking) return this.answered(text, { requestID: this.asking.requestID, connection: this.connection })
      this.join(id, began ?? this.clock.now())
      this.paused(id)
    }
    const draft = this.draftOf(id)
    if (!draft) return
    draft.open.delete(id)
    draft.partials.delete(id)
    const worthless = filler(text)
    if (!worthless) this.language = languageOf(text)
    // A fixed phrase is one only when it is all that was said in one stretch.
    const order = whole ? command(text) : undefined
    // Only the words that hang up take a reading up again: any others were meant to stop it.
    this.resume = order === "hangup" ? this.broken : undefined
    if (order || !worthless) this.broken = undefined
    // Before the message is dropped, which says the next thing there is.
    else if (this.only(id)) this.goOn()
    // A message of theirs: the answer to it is not kept waiting by a pause.
    if (!order && !worthless) this.release()
    if (!order && !worthless) draft.words.set(id, text)
    else draft.ids = draft.ids.filter((item) => item !== id)
    if (!draft.ids.length) this.drop(draft, "nothing")
    else {
      this.arm(draft)
      this.show(draft, draft.pausedAt === undefined ? "speaking" : "holding")
    }
    if (order) return this.obey(order)
    this.trySend()
  }

  /** Takes a stretch out of the message it was part of. */
  private setAside(id: string) {
    const draft = this.draftOf(id)
    if (!draft) return undefined
    draft.ids = draft.ids.filter((item) => item !== id)
    draft.open.delete(id)
    draft.partials.delete(id)
    if (!draft.ids.length) this.drop(draft, "nothing")
    else {
      this.arm(draft)
      this.show(draft, draft.pausedAt === undefined ? "speaking" : "holding")
    }
  }

  /** Someone else's voice: not sent and obeyed by nobody, and shown so that they can send it. */
  private leaveOut(id: string, text: string, on?: Screen) {
    const answer = this.answering.get(id)
    this.answering.delete(id)
    if (this.only(id)) this.goOn()
    this.setAside(id)
    const screen = on ?? this.current
    if (!filler(text)) {
      const name = this.draftName()
      this.leftOut.set(name, { text, screen })
      if (this.leftOut.size > LEFT_OUT) this.leftOut.delete(this.leftOut.keys().next().value as string)
      this.log?.write({ type: "unsent", reason: "voice", text })
      this.events.draft({ id: name, state: "dropped", reason: "voice", text })
    }
    // A question their talking cut short has still to be heard.
    const asking = this.asking
    if (answer && asking && !asking.heard) this.queueQuestion(asking, asking.text)
    this.pump()
    this.trySend()
  }

  /**
   * The user says that what was left out is to go after all, to where it was said. It is a
   * message of its own: it goes before the one being made, and is never part of it.
   */
  private keep(name: string) {
    const left = this.leftOut.get(name)
    if (!left) return false
    this.leftOut.delete(name)
    this.drafts.unshift({
      id: name,
      screen: left.screen,
      ids: [name],
      words: new Map([[name, left.text]]),
      partials: new Map(),
      open: new Set(),
      held: true,
      forced: true,
      plain: true,
    })
    void this.trySend()
    return true
  }

  // The message

  /** A stretch is part of the message being made, unless the screen has changed: then it begins another. */
  private join(id: string, at: number) {
    const screen = this.screenAt(at)
    let draft = this.draftOf(id)
    const last = this.draft
    if (
      !draft &&
      last &&
      last.screen.sessionID === screen.sessionID &&
      last.screen.page?.id === screen.page?.id &&
      !last.screen.remote === !screen.remote &&
      // Its hold is over and its session is being made: this is the next message.
      !(screen.page && this.making.has(screen.page.id))
    )
      draft = last
    if (!draft) {
      draft = {
        id: this.draftName(),
        screen,
        ids: [],
        words: new Map(),
        partials: new Map(),
        open: new Set(),
        held: false,
      }
      this.drafts.push(draft)
    }
    if (!draft.ids.includes(id)) draft.ids.push(id)
    // Only the screen can decide it: with Grok, and with only the user's voice taken.
    const byScreen = this.screenOnly() || !this.mouth?.local
    const waiting = byScreen
      ? [...this.requests.values()]
      : [...this.screenBound].flatMap((each) => this.requests.get(each) ?? [])
    if (waiting.length) draft.overRequests = new Set([...(draft.overRequests ?? []), ...waiting])
    this.unpolish(draft)
    draft.failed = undefined
    // Speaking into it is acting on it.
    draft.left = false
    // Said under the key, and only reported now.
    const underKey = this.catching
      ? at <= this.catching.released
      : !!this.hold && at >= this.hold.from - DIRECT.early && at <= this.hold.to
    if (underKey) draft.forced = true
    if (underKey || this.held) draft.waited = false
    draft.open.add(id)
    draft.pausedAt = undefined
    draft.cancelPark?.()
    draft.parkedUntil = undefined
    this.arm(draft)
    this.show(draft, "speaking")
  }

  /** The words that have been heard whole. */
  private words(draft: Draft) {
    return joined(draft.ids.map((id) => draft.words.get(id)).filter((text): text is string => !!text))
  }

  /** The words as far as they have been made out. */
  private shown(draft: Draft) {
    return joined(
      draft.ids.map((id) => draft.words.get(id) ?? draft.partials.get(id)).filter((text): text is string => !!text),
    )
  }

  private holdOf(draft: Draft) {
    return trailingOff(this.words(draft)) ? DIRECT.trailing : this.options.hold
  }

  /** Starts the hold from when they stopped speaking, or ends it if that long has passed. */
  private arm(draft: Draft) {
    draft.cancelHold?.()
    draft.cancelHold = undefined
    if (draft.left) {
      draft.held = false
      return
    }
    if (draft.forced || draft.committed) {
      draft.held = true
      return
    }
    if (draft.pausedAt === undefined || this.held || this.silenced) {
      draft.held = false
      return
    }
    const left = draft.pausedAt + this.holdOf(draft) - this.clock.now()
    draft.held = left <= 0
    if (draft.held) return
    draft.cancelHold = this.clock.after(left, () => {
      draft.held = true
      this.trySend()
    })
  }

  private show(draft: Draft, state: "speaking" | "holding" | "parked") {
    // The interface shows the newest.
    if (draft !== this.draft) return
    if (draft.failed !== undefined)
      return this.events.draft({
        id: draft.id,
        state: "parked",
        text: this.shown(draft),
        reason: "failed",
        detail: draft.failed,
      })
    const making = !!draft.screen.page && this.making.has(draft.screen.page.id)
    const until =
      state === "parked"
        ? draft.parkedUntil
        : state === "holding" &&
            draft.pausedAt !== undefined &&
            !draft.forced &&
            !draft.polishing &&
            !making &&
            !this.held
          ? draft.pausedAt + this.holdOf(draft)
          : undefined
    if (state !== "parked" && this.kept(draft))
      return this.events.draft({ id: draft.id, state: "muted", text: this.shown(draft) })
    this.events.draft({ id: draft.id, state, text: this.shown(draft), ...(until === undefined ? {} : { until }) })
  }

  private clear(draft: Draft) {
    draft.cancelHold?.()
    draft.cancelPark?.()
    this.unpolish(draft)
    for (const id of draft.open) this.ignored.add(id)
    this.drafts = this.drafts.filter((item) => item !== draft)
  }

  /** What is shown once another message has gone. */
  private reshow() {
    const draft = this.draft
    if (draft) this.show(draft, draft.parkedUntil !== undefined ? "parked" : draft.open.size ? "speaking" : "holding")
  }

  /** The words do not become a message, which the interface shows. */
  private drop(draft: Draft, reason: DropReason) {
    const text = this.shown(draft)
    this.clear(draft)
    if (reason !== "nothing") this.log?.write({ type: "unsent", reason, text })
    this.events.draft({ id: draft.id, state: "dropped", reason, text })
    this.reshow()
    this.pump()
  }

  /** The oldest message that is not waiting to be sent again. */
  private next() {
    return this.drafts.find((draft) => draft.failed === undefined && !draft.left)
  }

  /** Sends the oldest message once its hold is over and all of its words are in, then the next. */
  private trySend(): Promise<unknown> | undefined {
    if (this.catching) return undefined
    const draft = this.next()
    if (!draft || !draft.held || draft.open.size || draft.polishing) return undefined
    const text = this.words(draft)
    if (!text) {
      this.drop(draft, "nothing")
      return this.trySend()
    }
    // Words begun with no session on screen go to the one that is opened for them.
    const screen = nowhere(draft.screen) ? this.current : draft.screen
    if (screen.remote) {
      this.drop(draft, "remote")
      this.sayLine("remote")
      return this.trySend()
    }
    if (!screen.sessionID && screen.page) {
      draft.screen = screen
      return this.create(draft, screen.page)
    }
    if (!screen.sessionID) {
      if (draft.parkedUntil !== undefined) return undefined
      draft.parkedUntil = this.clock.now() + DIRECT.parked
      draft.cancelPark = this.clock.after(DIRECT.parked, () => this.drop(draft, "no_session"))
      this.show(draft, "parked")
      if (!draft.told) this.sayLine("noSession")
      draft.told = true
      return undefined
    }
    const { sessionID } = screen
    // A bare yes or no to the session that waits was meant for its request, which it cannot
    // decide: it is not work for the session.
    if (draft.overRequests?.has(sessionID) && decision(text)) {
      this.drop(draft, "screen")
      return this.trySend()
    }
    const wait = draft.plain ? undefined : this.options.polish?.(text)
    if (!wait) return this.dispatch(draft, sessionID, text)
    // The session is settled: nothing is waiting for one to be opened.
    draft.cancelPark?.()
    draft.parkedUntil = undefined
    draft.polishing = wait
    this.show(draft, "holding")
    return wait.tidied.then((tidied) => {
      // Spoken on, withdrawn or sent by hand meanwhile: this is no longer the message.
      if (draft.polishing !== wait) return undefined
      draft.polishing = undefined
      return this.dispatch(draft, sessionID, text, tidied)
    })
  }

  /** Makes the session of a new session's page, once, and then sends what was said on it. */
  private create(draft: Draft, page: NewPage): Promise<unknown> {
    const under = this.making.get(page.id)
    if (under) return under
    draft.cancelPark?.()
    draft.parkedUntil = undefined
    draft.committed = true
    const making = this.sessionFor(page).then(
      ({ sessionID, fresh }) => {
        this.making.delete(page.id)
        // Withdrawn, or the call ended, while it was being made: an empty session is not left.
        if (this.closed || !this.drafts.some((item) => item.screen.page?.id === page.id)) {
          if (fresh) void this.ctx.session.remove({ sessionID: sessionID as never }).catch(() => undefined)
          return this.closed ? undefined : this.trySend()
        }
        this.made(page.id, sessionID)
        this.events.opened?.(sessionID, page.id)
        return this.trySend()
      },
      (cause) => {
        this.making.delete(page.id)
        if (this.closed) return undefined
        const detail = reasonOf(cause)
        const waiting = this.drafts.filter((item) => item.screen.page?.id === page.id)
        if (waiting.length) {
          this.log?.write({ type: "unsent", reason: "failed", text: this.shown(waiting[0]), detail })
          for (const item of waiting) {
            item.failed = detail
            item.committed = false
          }
          this.reshow()
          this.sayLine("notSent")
        }
        return this.trySend()
      },
    )
    this.making.set(page.id, making)
    this.show(draft, "holding")
    return making
  }

  /** The session the page has already become, while it is still there, or a new one. */
  private async sessionFor({ id, directory, agent, model }: NewPage) {
    const before = this.became.get(id)
    if (before) {
      const get = (this.ctx.session as { get?: (input: { sessionID: never }) => Promise<unknown> }).get
      const there = await get?.({ sessionID: before as never }).then(
        () => true,
        () => false,
      )
      if (there !== false) return { sessionID: before, fresh: false }
      this.became.delete(id)
    }
    const session = await this.ctx.session.create({
      location: { directory },
      ...(agent ? { agent } : {}),
      ...(model ? { model } : {}),
    } as never)
    return { sessionID: (session as { id: string }).id, fresh: true }
  }

  /** The page is this session now, for what was said on it and for what is still being said. */
  private made(page: string, sessionID: string) {
    this.became.set(page, sessionID)
    const now = (screen: Screen) => (screen.page?.id === page ? { sessionID } : screen)
    for (const draft of this.drafts) draft.screen = now(draft.screen)
    for (const left of this.leftOut.values()) left.screen = now(left.screen)
    for (const [id, screen] of this.begun) this.begun.set(id, now(screen))
    this.screens = this.screens.map((entry) => ({ ...entry, screen: now(entry.screen) }))
    this.current = now(this.current)
    void this.look(sessionID)
  }

  private dispatch(draft: Draft, sessionID: string, text: string, tidied?: Tidied) {
    this.clear(draft)
    const sending = this.deliver(draft.id, sessionID, text, tidied)
    this.reshow()
    this.pump()
    return Promise.all([sending, this.trySend()])
  }

  private unpolish(draft: Draft) {
    const wait = draft.polishing
    draft.polishing = undefined
    wait?.cancel()
  }

  /** It goes at once, or as soon as its words are in, as it was said. */
  private hasten(draft: Draft) {
    draft.failed = undefined
    draft.left = false
    draft.forced = true
    draft.plain = true
    this.unpolish(draft)
    this.arm(draft)
  }

  private async deliver(draftID: string, sessionID: string, text: string, tidied?: Tidied) {
    const session = this.session(sessionID)
    const delivery = this.followUp
    const task: Task = { id: `task_${++this.counter}`, sessionID, text, status: "queued" }
    if (delivery === "queue") task.queued = true
    this.tasks.set(task.id, task)
    this.lastSession = sessionID
    this.events.task(task.id, text, "queued")
    const joins = () => delivery === "steer" && session.busy
    this.log?.write({ type: "message", taskID: task.id, sessionID, text, tidied, delivery, joined: joins() })
    void this.look(sessionID)
    try {
      const entry = await this.ctx.session.prompt({
        sessionID: sessionID as never,
        text: withTidied(text, tidied),
        // Steered, it joins a run that is under way; queued, it is read once that work is over.
        delivery,
        metadata: {
          saySo: {
            taskID: task.id,
            by: this.mark,
            call: { direct: true, joined: joins(), ...(tidied ? { tidied: tidied.by } : {}) },
          },
        } as never,
      })
      this.received(task, (entry as { id?: string }).id)
    } catch (cause) {
      const detail = reasonOf(cause)
      this.log?.write({ type: "unsent", reason: "failed", text, detail })
      this.setStatus(task, "failed", detail)
      this.events.draft({ id: draftID, state: "dropped", reason: "failed", text, sessionID, detail })
      this.sayLine("notSent")
      this.reshow()
      return
    }
    this.sentAt = this.clock.now()
    this.events.draft({ id: draftID, state: "sent", text, sessionID })
    // What is still waiting stays on the strip.
    this.reshow()
  }

  /** The server has the message. Its event has said so before, unless that was missed. */
  private received(task: Task, inboxID: string | undefined) {
    if (task.inboxID || !inboxID) return
    task.inboxID = inboxID
    const texts = this.strays.get(inboxID)
    if (texts === undefined) return
    this.wasRead(task, texts)
    const session = this.session(task.sessionID)
    if (!session.busy) this.answerRead(session)
  }

  /** Reads of a reply the passage it marks, or else how it opens. */
  private answer(session: Session, reply: string) {
    const passage = spokenPassage(reply)
    const text = passage ?? opening(reply, DIRECT.opening)
    if (!text) return
    if (session.text === reply) session.told = reply
    this.tell(text, session.id, reply)
  }

  // The fixed phrases

  private obey(order: Command) {
    this.log?.write({ type: "phrase", order })
    switch (order) {
      case "hangup": {
        // What they said before it still goes.
        this.caughtUp()
        this.leaving = true
        for (const draft of this.drafts) if (!draft.left) this.hasten(draft)
        const sending = this.trySend()
        void Promise.resolve(sending).finally(() => this.events.end("Ended by voice", "voice"))
        return
      }
      case "stop":
        void this.stop()
        return
      case "mute":
        this.events.control("mute")
        return
      case "send":
        this.sendNow()
        return
      case "withdraw":
        this.withdraw()
        return
    }
  }

  private sendNow() {
    if (!this.drafts.length) return this.events.notice("Nothing was waiting to be sent")
    this.caughtUp()
    for (const draft of this.drafts) if (!draft.left || draft === this.draft) this.hasten(draft)
    this.trySend()
  }

  private withdraw() {
    if (this.draft) return this.drop(this.draft, "withdrawn")
    if (this.clock.now() - this.sentAt <= DIRECT.recall) return this.sayLine("alreadySent")
    this.events.notice("Nothing was waiting to be sent")
  }

  /** Stops the work of the session on screen, or of the one last spoken to. */
  private async stop() {
    const sessionID = this.current.remote ? undefined : (this.current.sessionID ?? this.lastSession)
    if (!sessionID) return this.events.notice("There is no session to stop")
    this.queue = this.queue.filter((item) => item.kind !== "answer" || item.sessionID !== sessionID)
    await this.ctx.session.interrupt({ sessionID: sessionID as never, resume: false }).catch(() => undefined)
    // What is queued behind that work stays in the session's queue.
    for (const task of this.openTasks(sessionID)) if (!this.waiting(task)) this.setStatus(task, "cancelled")
    this.idle()
  }

  // Reading aloud

  /**
   * Reads a text of an answer, now, piece by piece: what is being read stops, and what was
   * waiting still waits. A question that is cut short by it is asked again after, and an answer
   * is gone on with after, unless it is in what was asked for. It is not heard as a question.
   * Speaking, or `stopReading`, ends it. `sections` names the section of each piece, and it is
   * read from piece `from`.
   */
  replay(
    sessionID: string,
    messageID: string,
    pieces: readonly string[],
    {
      sections = pieces.map(() => 0),
      from: begin = 0,
      readID = `replay_${++this.grouped}`,
    }: { sections?: readonly number[]; from?: number; readID?: string } = {},
  ) {
    if (this.winding) return
    void this.look(sessionID)
    this.play({ id: readID, sessionID, messageID, pieces, sections }, begin)
    this.release()
  }

  /** The pieces of a track from `at` on, as they are queued. */
  private items(track: Track, at: number, first?: Spot): Reading[] {
    const items = track.pieces.slice(at).map((text, index): Reading => ({
      kind: "replay",
      text,
      sessionID: track.sessionID,
      messageID: track.messageID,
      group: track.messageID ?? track.id,
      track,
      at: at + index,
      follows: at + index > 0,
      tries: 0,
    }))
    if (first && items[0]) Object.assign(items[0], { text: first.text, follows: first.follows, heard: first.heard })
    return items
  }

  /** Reads a track from a piece on, ahead of all that waits. */
  private play(track: Track, at: number, first?: Spot) {
    this.unprepare(true)
    const over = this.reading
    const asked = over?.kind === "question" && this.asking?.requestID === over.requestID ? over : undefined
    this.queue = this.queue.filter((item) => item.kind !== "replay" && (!asked || item.requestID !== asked.requestID))
    if (asked) this.queue.unshift({ ...asked, withdrawn: false, tries: 0 })
    const items = this.items(track, at, first)
    this.queue.unshift(...items)
    if (!over) return this.pump()
    const own = letters(over.text)
    const again = own.length >= TELLING && letters(items.map((item) => item.text).join("")).includes(own)
    if (over.kind === "answer" && !over.withdrawn && !again) over.displaced = true
    // What is left of the answer asked for is in what was asked for.
    if (again && over.group)
      this.queue = this.queue.filter((item) => item.kind === "replay" || item.group !== over.group)
    over.withdrawn = true
    this.mouth?.hush()
  }

  /**
   * Says one sentence in a voice that is not being chosen, after what there is to say: an
   * answer is read whole first. Another preview stops.
   */
  preview(voice: string, text: string, readID: string) {
    if (this.winding) return
    this.stopPreview()
    this.queue.push({ kind: "preview", text, voice, readID, tries: 0 })
    this.pump()
  }

  /** Stops the preview named, or whichever there is, and nothing else. */
  stopPreview(readID?: string) {
    const meant = (item: Reading) => item.kind === "preview" && (readID === undefined || item.readID === readID)
    for (const item of this.queue.filter(meant)) this.events.previewed?.(item.readID!, "stopped")
    this.queue = this.queue.filter((item) => !meant(item))
    if (!this.reading || !meant(this.reading) || this.reading.withdrawn) return
    this.reading.withdrawn = true
    this.mouth?.hush()
  }

  /** A preview that something else cuts short is stopped, which is no fault of the voice. */
  private interrupt() {
    if (this.reading?.kind === "preview") this.reading.withdrawn = true
  }

  /**
   * Stops what is being read, and what is left of an answer asked for. What waits still does,
   * and a preview is stopped by its own name.
   */
  stopReading() {
    const current = this.reading
    if (current?.track && !current.withdrawn) this.saveSpot(this.spot(current), false, current)
    else if (this.resumable?.holding) return this.release()
    this.unprepare(true)
    this.queue = this.queue.filter((item) => item.kind !== "replay" && !this.partOfReading(item))
    if (!this.reading || this.reading.kind === "preview") return
    this.reading.withdrawn = true
    this.mouth?.hush()
    this.controls()
  }

  /**
   * Pauses the reading named, or goes on with it, or moves to another of its sections. False
   * where that is neither being read nor kept.
   */
  control(readID: string, move: Move) {
    if (this.winding || this.closed) return false
    const kept = this.resumable?.track.id === readID ? this.resumable : undefined
    const live = [this.reading, ...(kept ? [] : this.queue)].find(
      (item) => item?.track?.id === readID && !item.withdrawn,
    )
    const spot = live ? this.spot(live) : kept
    if (!spot) return false
    if (move === "toggle") {
      if (live) this.pause(spot, live)
      else this.go(spot.track, spot.at, spot)
      return true
    }
    const at = moved(spot.track.sections, spot.at, spot.heard, move)
    if (at !== undefined) this.go(spot.track, at)
    else if (spot.track.reply) void this.onward(spot)
    else this.finish(spot.track)
    return true
  }

  /** Where the piece being heard, or next to be, stands. */
  private spot(item: Reading): Spot {
    const track = item.track!
    const at = item.at!
    const { section } = this
    const since = section?.track === track && section.number === track.sections[at] ? section.since : undefined
    const heard = since === undefined || item !== this.reading ? (item.heard ?? 0) : this.clock.now() - since
    return { track, at, text: item.text, follows: !!item.follows, heard }
  }

  private saveSpot(spot: Spot, holding: boolean, item?: Reading) {
    this.resumable = { ...spot, holding, item: item === this.reading ? item : undefined }
    this.controls()
  }

  /** Takes a track out of the queue and off the speaker. */
  private silence(track: Track) {
    this.unprepare(true)
    this.queue = this.queue.filter((item) => item.track !== track)
    if (this.reading?.track !== track) return
    this.reading.withdrawn = true
    this.mouth?.hush()
  }

  private pause(spot: Spot, item: Reading) {
    this.saveSpot(spot, true, item)
    this.silence(spot.track)
    this.pump()
  }

  /** Reads a track on from a piece, or from where it was cut. */
  private go(track: Track, at: number, first?: Spot) {
    if (this.resumable?.track === track) this.resumable = undefined
    this.silence(track)
    this.play(track, at, first)
    this.controls()
  }

  /** There is no more of it: nothing is left to go on with. */
  private finish(track: Track) {
    if (this.resumable?.track === track) this.resumable = undefined
    this.silence(track)
    if (track.messageID) this.events.replaying?.()
    this.controls()
    this.pump()
  }

  /** "Next" from the last of what the call read by itself goes on with the rest of its answer. */
  private async onward({ track }: Spot) {
    const { reply } = track
    const rest = await restOf(this.ctx, track.sessionID, reply!.text, reply!.said)
    // Something else has been done with it meanwhile.
    if (this.closed || (this.reading?.track !== track && this.resumable?.track !== track)) return
    if (!rest) return this.finish(track)
    const { messageID, pieces, sections } = rest
    this.finish(track)
    this.go({ id: track.id, sessionID: track.sessionID, messageID, pieces, sections }, rest.from)
  }

  /** A pause no longer keeps other answers waiting. It can still be gone on with. */
  private release() {
    const { resumable: kept } = this
    if (!kept?.holding) return
    kept.holding = false
    if (kept.track.messageID && !this.reading?.messageID) this.events.replaying?.()
    this.controls()
    this.pump()
  }

  /** Tells the interface what reading it can control, where that has changed. */
  private controls() {
    const live = this.resumable?.holding ? undefined : this.reading?.withdrawn ? undefined : this.reading?.track
    const state = live
      ? { readID: live.id, paused: false }
      : this.resumable && { readID: this.resumable.track.id, paused: true }
    const told = JSON.stringify(state ?? null)
    if (told === (this.controllable || "null")) return
    this.controllable = told
    this.events.controls?.(state)
  }

  /** Its answers wait for the name it is about to get, so that they are not announced by the one before. */
  private awaitName(sessionID: string) {
    if (!this.renames || sessionID === this.current.sessionID || this.naming.has(sessionID)) return
    this.naming.set(
      sessionID,
      this.clock.after(DIRECT.renaming, () => this.nameKnown(sessionID)),
    )
  }

  private nameKnown(sessionID: string) {
    this.naming.get(sessionID)?.()
    if (this.naming.delete(sessionID)) this.pump()
  }

  /** On screen its name is not said, and a call that ends waits for none. */
  private unnamed(item: Reading) {
    return (
      item.kind === "answer" &&
      !this.winding &&
      item.sessionID !== this.current.sessionID &&
      this.naming.has(item.sessionID ?? "")
    )
  }

  private enqueue(item: Omit<Reading, "tries">) {
    if (this.winding) return
    this.queue.push({ ...item, tries: 0 })
    this.pump()
  }

  /** What is read of a session's answer: a long one piece by piece, so that all of it gets said. */
  private tell(text: string, sessionID: string, reply: string) {
    if (this.winding) return
    const pieces = readable(text)
    const id = `answer_${++this.grouped}`
    const track = { id, sessionID, pieces, sections: pieces.map(() => 0), reply: { text: reply, said: text } }
    const group = pieces.length > 1 ? id : undefined
    if (pieces.length) this.awaitName(sessionID)
    this.queue.push(
      ...pieces.map((each, index): Reading => ({
        kind: "answer",
        text: each,
        sessionID,
        group,
        track,
        at: index,
        follows: index > 0,
        tries: 0,
      })),
    )
    this.pump()
  }

  /** One of the call's own lines, said before anything else that is waiting. */
  private sayLine(name: Line) {
    this.unprepare()
    this.queue.unshift({ kind: "line", text: line(name, this.language), tries: 0 })
    this.pump()
  }

  /** Says the next text, if nothing is being said and the user is not in the middle of saying something. */
  private pump(): void {
    const mouth = this.mouth
    if (this.closed) return
    if (this.reading) return this.ahead ? this.reconsider() : this.prepare()
    if (this.ahead) return this.promote()
    if (!mouth || this.busy()) return
    // One permission request at a time: the next is asked when this one is settled.
    const index = this.queue.findIndex(
      (item) =>
        !this.unnamed(item) &&
        !(item.kind === "answer" && this.resumable?.holding) &&
        (item.kind !== "question" || !this.asking || this.asking.requestID === item.requestID),
    )
    if (index < 0) return
    const next = this.queue[index]
    if ((next.kind === "question" || this.elsewhere(next)) && next !== this.checked) return void this.check(next)
    const [item] = this.queue.splice(index, 1)
    if (item.kind === "preview") return this.sample(mouth, item)
    const asks =
      item.kind === "question" && mouth.local && !this.screenOnly() && !(item.requestID && this.revoked(item.requestID))
    if (asks && item.requestID && item.sessionID && !this.asking) {
      this.asking = { requestID: item.requestID, sessionID: item.sessionID, text: item.text, notice: item.notice }
      if (!this.askedOn.has(item.requestID)) this.askedOn.set(item.requestID, viewOf(this.current))
      const changes = this.options.voiceChanges?.()
      if (changes !== undefined && !this.askedAt.has(item.requestID)) this.askedAt.set(item.requestID, changes)
    }
    const text = this.worded(item, item.kind === "question" && !asks ? (item.notice ?? item.text) : item.text)
    item.connection = this.connection
    this.given = this.give(mouth, item, text)
    this.announce(item, text, this.given.began)
  }

  /** The text as it is said of this item, the session named where it is. */
  private worded(item: Reading, own = item.text) {
    // An answer says whose it is when its session is not the one on screen. A permission
    // question always does: what is allowed must not be in doubt.
    const title = item.sessionID ? this.sessions.get(item.sessionID)?.title : undefined
    const named = this.elsewhere(item) || (!item.follows && item.kind === "question" && Boolean(title?.trim()))
    return named ? from(title, own, languageOf(own)) : own
  }

  /** The user is in the middle of something, or the call is: nothing new is begun to be said. */
  private busy() {
    if (this.closed || this.speaking || this.catching || this.heldOff || this.checking || this.leaving) return true
    return this.drafts.some(
      (draft) =>
        draft.parkedUntil === undefined && draft.failed === undefined && !(this.kept(draft) && !draft.open.size),
    )
  }

  private give(mouth: Mouth, item: Reading, text: string) {
    const given: Given = { item, text, mouth }
    const arrived = () => {
      given.arrived = true
      this.prepare()
    }
    const ended = (spoken: Spoken) => {
      if (this.reading === item) this.spoke(item, text, spoken)
      else if (this.ahead === given) given.spoken = spoken
    }
    const began = () => {
      given.began = this.clock.now()
      if (item.track && this.reading === item) this.section!.since ??= given.began - (item.heard ?? 0)
    }
    void mouth.say(text, undefined, began, arrived).then(ended)
    return given
  }

  /** `item` is what the user hears from now on. */
  private announce(item: Reading, text: string, began?: number) {
    this.reading = item
    const { track, at, heard } = item
    if (track) {
      const number = track.sections[at!]!
      const starts = at === track.sections.indexOf(number)
      if (this.section?.track !== track || this.section.number !== number || starts || heard !== undefined)
        this.section = { track, number, since: began === undefined ? undefined : began - (heard ?? 0) }
    }
    this.broken = undefined
    this.resume = undefined
    this.log?.write({ type: "read", kind: item.kind, sessionID: item.sessionID, text })
    this.events.read(text, false)
    if (item.messageID) this.events.replaying?.(item.messageID)
    this.controls()
  }

  /**
   * All the sound of the piece being heard is here: the next piece of the same text is given to
   * the mouth now, to be heard straight after it. Nothing else is made ahead.
   */
  private prepare() {
    const { reading, given, mouth } = this
    if (!reading?.group || reading.withdrawn || this.ahead || !mouth) return
    if (!given?.arrived || given.item !== reading || given.mouth !== mouth) return
    const next = this.queue[0]
    if (!next || next.group !== reading.group || next.kind !== reading.kind || this.unnamed(next) || this.busy()) return
    this.queue.shift()
    next.connection = this.connection
    this.ahead = this.give(mouth, next, this.worded(next))
  }

  private reconsider() {
    if (this.busy()) this.unprepare()
  }

  /** The piece made ahead is what is heard now. */
  private promote(): void {
    const ahead = this.ahead!
    this.ahead = undefined
    this.given = ahead
    this.announce(ahead.item, ahead.text, ahead.began)
    if (ahead.spoken) return this.spoke(ahead.item, ahead.text, ahead.spoken)
    this.prepare()
  }

  /**
   * Takes the piece made ahead back into the queue, at its head, as if it had never been given.
   * One whose sound is at the speaker already goes back only when all of that is being stopped.
   */
  private unprepare(stopping = false) {
    // All of it is about to be stopped: nothing more is made ahead for what was being heard.
    if (stopping) this.given = undefined
    const ahead = this.ahead
    if (!ahead) return
    if (!ahead.mouth.drop?.() && !stopping && !ahead.spoken) return
    this.ahead = undefined
    // A copy: what the mouth still has to say of the one given is nobody's.
    this.queue.unshift({ ...ahead.item })
  }

  /** It is another session's than the one on screen, and says whose it is. */
  private elsewhere(item: Reading) {
    return !item.follows && item.sessionID !== undefined && item.sessionID !== this.current.sessionID
  }

  /**
   * Right before a text that names its session is said, and before a request is spoken of. The
   * session may have been renamed since it was last looked at, by whatever way, so its name is
   * read now. A request may have been answered while it waited its turn, or the word of that
   * may have gone with a connection.
   */
  private async check(item: Reading) {
    this.checking = true
    let cancel: (() => void) | undefined
    const late = new Promise<undefined>(
      (resolve) => (cancel = this.clock.after(DIRECT.lookup, () => resolve(undefined))),
    )
    const list =
      item.kind === "question"
        ? Promise.resolve()
            .then(() => this.ctx.permission.list({ sessionID: item.sessionID as never }))
            .catch(() => undefined)
        : undefined
    const named = item.sessionID ? this.look(item.sessionID).catch(() => undefined) : undefined
    const waiting = (await Promise.race([Promise.all([list, named]).then(([found]) => found), late])) as
      | readonly { id: string }[]
      | undefined
    cancel?.()
    this.checking = false
    if (this.closed) return
    if (Array.isArray(waiting) && !waiting.some((request) => request.id === item.requestID))
      this.settled(item.requestID!)
    else this.checked = item
    this.pump()
    this.checked = undefined
  }

  /** A preview is no part of the conversation: it is neither written out nor tried again. */
  private sample(mouth: Mouth, item: Reading) {
    this.reading = item
    item.connection = this.connection
    this.log?.write({ type: "read", kind: item.kind, text: item.text })
    const began = () => this.events.previewed?.(item.readID!, "playing")
    const over = (spoken: Spoken) => {
      this.reading = undefined
      const failed = !item.withdrawn && (spoken.how === "unread" || spoken.how === "lost")
      this.events.previewed?.(item.readID!, failed ? "failed" : item.withdrawn ? "stopped" : "done")
      this.pump()
    }
    void mouth.say(item.text, item.voice, began).then(over)
  }

  private spoke(item: Reading, text: string, spoken: Spoken): void {
    const spot = item.track && this.spot(item)
    this.reading = undefined
    this.cut(item, text, spoken)
    // Only a piece heard out is followed by the one made for it.
    if (spoken.how !== "heard") this.unprepare()
    const broken = this.broken ?? this.resume
    if (broken?.item === item && (spoken.how === "cut" || spoken.how === "lost")) {
      broken.rest = { ...fromSentence(item, text, spoken.text.length), heard: spot?.heard }
      broken.cut = spoken.how === "cut" && !spoken.short
      if (spot && !item.withdrawn) {
        broken.before = this.resumable
        const { rest } = broken
        this.resumable = { ...spot, text: rest.text, follows: !!rest.follows, holding: false }
      }
    }
    // What the user spoke over is not gone on with. A voice that gave way to another did not
    // cut it on their account.
    if (spoken.how === "cut" && !spoken.short && !item.withdrawn && item.connection === this.connection)
      this.queue = this.queue.filter(
        (next) => (item.kind !== "replay" || next.kind !== "replay") && (!item.group || next.group !== item.group),
      )
    if (item.displaced && (spoken.how === "cut" || spoken.how === "lost")) {
      const after = this.queue.findLastIndex((next) => next.kind === "replay") + 1
      const rest = { ...fromSentence(item, text, spoken.text.length), heard: spot?.heard, displaced: false }
      this.queue.splice(after, 0, rest)
    }
    // A text in pieces is one reading until its last.
    const more = [this.ahead?.item, ...this.queue].some((next) => next?.messageID === item.messageID)
    const paused = this.resumable?.holding && this.resumable.track === item.track
    if (item.messageID && !more && !paused) this.events.replaying?.()
    const { silence } = spoken
    this.log?.write({ type: "read-end", how: spoken.how, heard: spoken.text.length, of: text.length, silence })
    this.events.read(spoken.how === "heard" ? text : spoken.text, true)
    const asking = item.kind === "question" && this.asking?.requestID === item.requestID ? this.asking : undefined
    /** The question was played to its end, and was all there, on the connection that is still there. */
    const whole = spoken.how === "heard" && audible(text, spoken.ms ?? 0)
    if (asking && whole && !item.withdrawn && item.connection === this.connection)
      asking.heard = { at: this.clock.now(), connection: this.connection }
    const short = spoken.how === "cut" ? spoken.short : spoken.how === "heard" && !whole
    if (short && asking && !item.withdrawn && !this.closed) {
      // Not heard out, and not by their doing: asked again in full, or left to the screen.
      if (++item.tries < DIRECT.tries) this.queue.unshift(item)
      else this.toScreen(asking)
    }
    const unread = spoken.how === "unread" || !!spoken.unanswered
    // Hung up, there is no second try: what cannot be heard is on screen.
    if (this.winding) {
      if (spoken.how === "lost" || unread) this.queue = []
      if (!this.queue.length && !this.ahead) return this.winding()
      return this.pump()
    }
    if ((spoken.how === "lost" || unread) && !this.closed && !item.withdrawn) {
      item.broke = spoken.short
      // Not a sound of it was heard: it is still to be said, and nobody has been asked anything.
      if (asking) this.asking = undefined
      // Before the words said meanwhile are taken into a message.
      if (unread && item.kind === "question" && item.requestID) this.screenBound.add(item.requestID)
      for (const [id, answer] of this.answering) {
        if (answer.over !== item) continue
        this.answering.delete(id)
        this.join(id, answer.began ?? this.clock.now())
      }
      // Its earlier pieces were heard, so this one is tried again before the rest is given up.
      // A voice that was waited for in vain is not waited for again.
      const again = spoken.how === "unread" && item.follows && item.group
      if (again && ++item.tries < DIRECT.tries) this.queue.unshift(item)
      else if (unread) this.unread(item)
      else if (++item.tries < DIRECT.tries) this.queue.unshift(item)
      else this.events.notice("An answer could not be read aloud")
    }
    this.pump()
    this.controls()
  }

  /** What was heard of the piece that was paused or stopped says where to go on. */
  private cut(item: Reading, text: string, spoken: Spoken) {
    const { resumable: kept } = this
    if (kept?.item !== item) return
    kept.item = undefined
    if (spoken.how !== "heard") {
      const rest = fromSentence(item, text, spoken.text.length)
      kept.text = rest.text
      kept.follows = !!rest.follows
      return
    }
    // It was heard out as it was cut: it goes on with the next, where there is one.
    const next = kept.track.pieces[kept.at + 1]
    if (next === undefined) this.resumable = undefined
    else Object.assign(kept, { at: kept.at + 1, text: next, follows: true })
  }

  /** Nothing can be read: the rest of this answer is left on screen too, and a question is decided there. */
  private unread(item: Reading) {
    if (item.group) this.queue = this.queue.filter((next) => next.group !== item.group)
    if (item.messageID) this.events.replaying?.()
    // The call's own lines have their words on screen already.
    if (item.kind === "line") return
    const [message, code] =
      item.kind === "question"
        ? ["The permission request could not be read aloud", "askUnread"]
        : ["An answer could not be read aloud", "readUnavailable"]
    this.events.notice(message, code)
  }

  // Permission requests

  /** Puts the open request to the user again: in full, or as the two answers it can have. */
  private ask(asking: Asking, text: string) {
    this.queueQuestion(asking, text)
    this.pump()
  }

  private queueQuestion(asking: Asking, text: string) {
    this.unprepare()
    this.queue = this.queue.filter((item) => item.requestID !== asking.requestID)
    asking.heard = undefined
    this.queue.unshift({
      kind: "question",
      text,
      notice: asking.notice,
      sessionID: asking.sessionID,
      requestID: asking.requestID,
      tries: 0,
    })
  }

  /** Something was said while a permission request was open. It answers the request or it is nothing. */
  private answered(text: string, said: Said & { asked?: Asking }) {
    const order = command(text)
    if (order === "hangup" || order === "stop" || order === "mute") return this.obey(order)
    const asking = said.asked ?? this.asking
    if (filler(text)) {
      // A noise that cut the question short: it has still to be heard.
      if (!asking || asking.heard || said.asked) return
      const cuts = (this.cuts.get(asking.requestID) ?? 0) + 1
      this.cuts.set(asking.requestID, cuts)
      if (cuts >= DIRECT.cuts) return this.toScreen(asking)
      return this.ask(asking, asking.text)
    }
    this.language = languageOf(text)
    if (!asking) return this.events.draft({ id: this.draftName(), state: "dropped", reason: "permission", text })
    const choice = decides(asking, said) ? decision(text) : undefined
    if (choice) return void this.reply(asking, choice)
    this.log?.write({ type: "unsent", reason: "permission", text })
    this.events.draft({ id: this.draftName(), state: "dropped", reason: "permission", text })
    // The screen has changed since he began: the question is not put again.
    if (said.asked) return
    const times = (this.unclear.get(asking.requestID) ?? 0) + 1
    this.unclear.set(asking.requestID, times)
    if (times >= DIRECT.unclear) return this.toScreen(asking)
    this.ask(asking, asking.heard ? line("again", this.language) : asking.text)
  }

  /**
   * The screen has changed: a question put on another one is answered by voice no more, and is
   * not put again. It stays on screen, and what they say is for the session they look at.
   */
  private disarm(screen: Screen) {
    for (const [requestID, on] of this.askedOn) {
      if (on === viewOf(screen)) continue
      this.askedOn.delete(requestID)
      this.screenBound.add(requestID)
      const asking = this.asking
      if (asking?.requestID === requestID) {
        // An answer he had already begun is still judged against it.
        const asked = { ...asking, left: this.clock.now() }
        for (const answer of this.answering.values()) if (answer.requestID === requestID) answer.asked = asked
        this.asking = undefined
      }
      if (this.reading?.requestID === requestID) this.reading.withdrawn = true
      this.queue = this.queue.filter((item) => item.requestID !== requestID)
      this.pump()
    }
  }

  /** The request stays open on screen, and what they say next is for the session again. */
  private toScreen(asking: Asking) {
    this.asking = undefined
    this.screenBound.add(asking.requestID)
    this.queue = this.queue.filter((item) => item.requestID !== asking.requestID)
    this.sayLine("onScreen")
  }

  private async reply(asking: Asking, choice: Decision) {
    this.log?.write({ type: "permission", requestID: asking.requestID, decision: choice })
    try {
      await this.ctx.permission.reply({
        sessionID: asking.sessionID as never,
        requestID: asking.requestID as never,
        decision: choice,
      })
    } catch (cause) {
      this.events.notice(`The permission request could not be answered: ${reasonOf(cause)}`)
      this.settled(asking.requestID)
      return this.sayLine("onScreen")
    }
    this.settled(asking.requestID)
    this.sayLine(choice === "once" ? "allowed" : "rejected")
  }

  /** The request needs no answer any more. */
  private settled(requestID: string) {
    this.settling.get(requestID)?.()
    this.settling.delete(requestID)
    this.requests.delete(requestID)
    this.questions.delete(requestID)
    this.screenBound.delete(requestID)
    this.askedOn.delete(requestID)
    this.askedAt.delete(requestID)
    this.queue = this.queue.filter((item) => item.requestID !== requestID)
    this.unclear.delete(requestID)
    this.cuts.delete(requestID)
    if (this.asking?.requestID === requestID) this.asking = undefined
    // A notice asks nothing, and is stopped all the same.
    if (this.reading?.requestID !== requestID || this.reading.withdrawn) return
    this.reading.withdrawn = true
    this.mouth?.hush()
  }

  // The sessions

  private session(id: string) {
    let session = this.sessions.get(id)
    if (!session) {
      session = { id, busy: false, known: false, text: "", texts: 0, steps: 0 }
      this.sessions.set(id, session)
    }
    return session
  }

  /** Its title, and whether it is in the middle of something. */
  private async look(id: string) {
    const session = this.session(id)
    const get = (this.ctx.session as { get?: (input: { sessionID: never }) => Promise<unknown> }).get
    const info = (await get?.({ sessionID: id as never }).catch(() => undefined)) as
      | { title?: string; parentID?: string; time?: { busy?: number; idle?: number } }
      | undefined
    if (info?.parentID) session.child = true
    if (typeof info?.title === "string") session.title = info.title
    if ((await working(this.ctx, id, info)) && !session.known) session.busy = true
  }

  private openTasks(sessionID: string, status?: TaskStatus) {
    return [...this.tasks.values()].filter(
      (task) =>
        task.sessionID === sessionID &&
        (status ? task.status === status : task.status === "queued" || task.status === "running"),
    )
  }

  private setStatus(task: Task, status: TaskStatus, detail?: string) {
    task.status = status
    this.events.task(task.id, task.text, status, detail)
  }

  /** Queued and not taken up: it is no part of what the session is doing. */
  private waiting(task: Task) {
    return task.status === "queued" && !!task.queued
  }

  private taskOf(inboxID: string) {
    return [...this.tasks.values()].find((task) => task.inboxID === inboxID)
  }

  private working(sessionID: string) {
    return this.openTasks(sessionID).some((task) => !this.waiting(task))
  }

  private activity(busy: boolean, label?: string) {
    this.atWork = busy
    this.events.activity(busy, label)
  }

  /**
   * The display of work is one for the whole call: it is cleared only when no session is at work
   * on a message of theirs.
   */
  private idle() {
    if (!this.atWork) return
    if (![...this.sessions.values()].some((session) => session.busy && this.working(session.id))) this.activity(false)
  }

  private cancelled(task: Task) {
    this.setStatus(task, "cancelled")
    this.idle()
  }

  private wasRead(task: Task, texts = this.session(task.sessionID).texts) {
    // One given up with a run that ended before reading it can still be taken up by the next.
    const givenUp = (task.status === "failed" || task.status === "cancelled") && task.since === undefined
    if (task.status !== "queued" && !givenUp) return
    task.since = texts
    task.step = this.session(task.sessionID).steps
    this.setStatus(task, "running")
  }

  private async watch() {
    const signal = this.abort.signal
    try {
      for await (const event of this.ctx.event.subscribe({ signal })) {
        if (signal.aborted) return
        const data = (event as { data?: Record<string, unknown> }).data
        if (data) this.event(event.type, data)
      }
      if (!signal.aborted) this.events.end("Lost the OpenCode event stream: it ended", "events", true)
    } catch (cause) {
      if (!signal.aborted) this.events.end(`Lost the OpenCode event stream: ${reasonOf(cause)}`, "events", true)
    }
  }

  /** Something happened in a session. Only sessions the call has spoken to are read from. */
  event(type: string, data: Record<string, unknown>) {
    const sessionID = data.sessionID
    if (typeof sessionID !== "string" || this.closed || this.winding) return
    if (type === "session.renamed" && typeof data.title === "string") {
      const session = this.sessions.get(sessionID)
      if (session) session.title = data.title
      this.renames = true
      return this.nameKnown(sessionID)
    }
    // A session that has stopped working waits for no permission.
    if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type))
      for (const [requestID, asker] of this.requests) if (asker === sessionID) this.settled(requestID)
    switch (type) {
      case "session.inbox.enqueued": {
        // His own words come as a user's message without the call's mark. What plugins and
        // background work send is synthetic.
        const item = data.item as
          | { type?: string; delivery?: string; payload?: { metadata?: { saySo?: { by?: string; taskID?: string } } } }
          | undefined
        if (typeof data.inboxID !== "string") return
        if (item?.type !== "user") return remember(this.joining, data.inboxID)
        const saySo = item.payload?.metadata?.saySo
        if (saySo) {
          const task = saySo.by === this.mark ? this.tasks.get(saySo.taskID ?? "") : undefined
          if (task) task.inboxID = data.inboxID
          return
        }
        this.typed.set(data.inboxID, { sessionID, queued: item.delivery === "queue" })
        if (this.typed.size > 64) this.typed.delete(this.typed.keys().next().value as string)
        return
      }
      case "session.inbox.delivery.changed": {
        if (typeof data.inboxID !== "string") return
        const queued = data.delivery === "queue"
        const known = this.taskOf(data.inboxID) ?? this.typed.get(data.inboxID)
        if (known) known.queued = queued
        // One left by an earlier call: steered, it is part of the turn it comes in.
        else if (queued) this.joining.delete(data.inboxID)
        else remember(this.joining, data.inboxID)
        return
      }
      case "permission.asked": {
        if (this.openTasks(sessionID).every((task) => this.waiting(task)) || typeof data.id !== "string") return
        const what = Array.isArray(data.resources) ? clip(data.resources.join(", "), 120) : undefined
        const asked = { action: String(data.action ?? "continue"), what }
        this.requests.set(data.id, sessionID)
        const put = { text: question(asked, this.language), notice: deferred(asked, this.language) }
        const requestID = data.id
        this.questions.set(requestID, put)
        // One the app approves by itself is gone before this is over.
        this.settling.set(
          requestID,
          this.clock.after(DIRECT.settling, () => {
            this.settling.delete(requestID)
            this.enqueue({ kind: "question", ...put, sessionID, requestID })
          }),
        )
        return
      }
      case "permission.replied":
        // Answered on screen, or by us.
        if (typeof data.requestID === "string") this.settled(data.requestID)
        this.pump()
        return
      case "session.inbox.delivered": {
        if (typeof data.inboxID !== "string") return
        const session = this.session(sessionID)
        session.own = undefined
        const task = this.taskOf(data.inboxID)
        const typed = this.typed.get(data.inboxID)
        const known = task ?? typed ?? this.joining.delete(data.inboxID)
        if (!known) {
          this.strays.set(data.inboxID, session.texts)
          if (this.strays.size > 64) this.strays.delete(this.strays.keys().next().value as string)
        }
        // A queued message is taken up once the turn before it is over, within the same run. One
        // left by an earlier call is not known to be queued: the turn is over if it ended in a reply.
        if (task?.queued || typed?.queued || (!known && this.replied(session))) this.turnOver(session)
        if (this.typed.delete(data.inboxID)) {
          this.session(sessionID).typed = this.session(sessionID).texts
          void this.look(sessionID)
          return
        }
        if (task) this.wasRead(task)
        return
      }
      case "session.inbox.cancelled": {
        if (typeof data.inboxID !== "string" || this.typed.delete(data.inboxID)) return
        const task = this.taskOf(data.inboxID)
        if (task && (task.status === "queued" || task.status === "running")) this.cancelled(task)
        return
      }
      case "session.execution.started": {
        const session = this.session(sessionID)
        session.busy = true
        session.known = true
        // A steered message ahead of it, or one he typed, is what the run was started for.
        session.own = [...this.typed.values()].some((typed) => typed.sessionID === sessionID)
          ? undefined
          : this.openTasks(sessionID, "queued").find((task) => task.inboxID)
        session.text = ""
        session.told = undefined
        if (this.openTasks(sessionID).length) this.activity(true, "thinking")
        return
      }
      case "session.tool.input.started":
        this.session(sessionID).steps++
        if (typeof data.name === "string" && this.working(sessionID)) this.activity(true, toolLabel(data.name))
        return
      case "session.text.ended":
        if (typeof data.text === "string" && data.text.trim()) this.wrote(this.session(sessionID), data.text)
        return
      case "session.execution.succeeded":
        this.finished(this.session(sessionID), "done")
        return
      case "session.execution.failed":
        this.finished(
          this.session(sessionID),
          "failed",
          (data.error as { message?: string } | undefined)?.message ?? "unknown error",
        )
        return
      case "session.execution.interrupted":
        this.finished(this.session(sessionID), "cancelled")
        return
    }
  }

  /**
   * The session wrote a reply. A passage it marks for reading aloud, while messages from the
   * call are being worked on, is their answer and is read as soon as it is written.
   */
  private wrote(session: Session, text: string) {
    session.text = text
    session.texts++
    session.textAt = ++session.steps
    const running = this.openTasks(session.id, "running")
    const passage = running.length ? spokenPassage(text) : undefined
    if (!passage) return
    // It answers what the session read last. Work that was under way before that has its result still to come.
    for (const task of lastRead(running)) task.answered = true
    if (session.typed !== undefined && session.typed < session.texts) session.typed = undefined
    session.told = text
    this.tell(passage, session.id, text)
  }

  /**
   * The run is over. Messages it had read are done. If none of its replies marked a passage,
   * the opening of the last one is read; a failure is said; a run that was stopped is not.
   */
  private finished(session: Session, outcome: "done" | "failed" | "cancelled", error?: string) {
    const own = session.own
    session.busy = false
    session.own = undefined
    session.known = true
    if (this.openTasks(session.id).length) this.activity(false)
    if (outcome === "done") return this.answerRead(session)
    session.typed = undefined
    const read = this.openTasks(session.id, "running")
    // A run that ends badly before it read anything takes the message that was first in line.
    // One queued behind that run's work stays in the queue.
    const steered = this.openTasks(session.id, "queued").find((task) => task.inboxID && !task.queued)
    const first = steered ?? (own?.status === "queued" ? own : undefined)
    const hit = read.length ? read : first ? [first] : []
    for (const task of hit) this.setStatus(task, outcome === "failed" ? "failed" : "cancelled", error)
    if (outcome === "failed" && hit.length)
      this.enqueue({ kind: "line", text: line("failed", this.language), sessionID: session.id })
  }

  /** What it was given has had its reply, and nothing was done since. */
  private replied(session: Session) {
    const since = Math.max(0, ...this.openTasks(session.id, "running").map((task) => task.since ?? 0))
    return session.texts > since && session.textAt === session.steps
  }

  /** Within a run, one turn is over and the next begins: the next one's answer is its own. */
  private turnOver(session: Session) {
    this.answerRead(session)
    session.told = undefined
  }

  /**
   * The work on the messages the session had read is over. They are done.
   *
   * For what he typed, the reply it ended with is read, once for spoken and typed together:
   * only of the session on screen or the one last spoken to, and never of a subagent.
   */
  private answerRead(session: Session) {
    const typed = session.typed
    session.typed = undefined
    const read = this.openTasks(session.id, "running")
    const unanswered = read.filter((task) => !task.answered)
    const spoken = unanswered.some((task) => (task.since ?? 0) < session.texts)
    const onScreen = !this.current.remote && this.current.sessionID === session.id
    const answersTyped =
      typed !== undefined &&
      typed < session.texts &&
      session.textAt === session.steps &&
      !session.child &&
      (onScreen || this.lastSession === session.id)
    for (const task of read) this.setStatus(task, "done")
    if ((spoken || answersTyped) && session.text !== session.told) this.answer(session, session.text)
  }
}

/**
 * One voice call as an interface sees it: its state, the audio helper, and every way it starts
 * and ends. The terminal and the desktop app both run this; what differs between them (how the
 * server is reached, how the helper is started, the language, the timers) comes in through
 * `CallHost`.
 *
 * The desktop app loads this folder as it is, so nothing here may import a package or use
 * anything newer than ES2021.
 */
import { describeHelperError, unavailableText, type Unavailable } from "./explain"
import { HelperError, type HelperEvent, type HelperLink } from "./helper"
import type { MessageKey } from "./messages"
import { MicKey } from "./mickey"
import { endReason, report, tell, type Shown } from "./reports"
import { stageOf, type Stage } from "./stage"
import { Transcript } from "./transcript"
import type {
  CallHost,
  CallSettings,
  CallState,
  FollowUp,
  Location,
  Phase,
  ReadingMove,
  Screen,
  ServerEvent,
  StartInput,
  Started,
} from "./types"
import { DeadInput, Heartbeat, Passing } from "./watch"

export * from "./explain"
export * from "./stage"
export * from "./types"
export { arrivalsFor, queuedTasks } from "./transcript"
export { HEARTBEAT_EVERY, HEARTBEATS_MISSED, NO_INPUT_AFTER, NOTE_FOR } from "./watch"

/** Sound from the speaker above this level is the call's voice. */
const AUDIBLE = 0.12
/** The speaker's echo outlasts its sound by this much. */
const ECHO = 300
/** How long the server has to say why a call ended after the helper lost its audio link. */
const UNLINKED = 2_000

const fresh = (): CallState => ({
  phase: "idle",
  startedAt: 0,
  liveAt: 0,
  muted: false,
  levels: { input: 0, sent: 0, speaker: 0 },
  entries: [],
  revision: 0,
})

/**
 * One call from the press that starts it to the moment it is given up. What arrives late, from
 * its helper or from a request made for it, finds it no longer the current one and is ignored.
 */
interface Attempt {
  helper?: HelperLink
  /** The helper has its audio link to the server. */
  linked: boolean
  /** Withdraws the wait for the server's word after the helper lost its audio link. */
  unwait?: () => void
}

export class CallCore {
  readonly state: CallState = fresh()
  private readonly host: CallHost
  private readonly watchers = new Set<() => void>()
  private readonly key: MicKey
  private readonly transcript: Transcript
  private readonly passing: Passing
  private readonly heartbeat: Heartbeat
  private readonly deadInput: DeadInput
  private readonly shown: Shown
  private unlisten: (() => void) | undefined
  private disposed = false
  /** The attempt being made or running. */
  private current: Attempt | undefined
  /** An attempt whose start has not returned. */
  private starting: Attempt | undefined
  /** Set while a call is being taken down. */
  private ending: Promise<void> | undefined
  /** How often the user has hung up: a start still waiting for a call to end is withdrawn by it. */
  private hangUps = 0
  /** A hang-up that lets the reading finish has not been answered yet. */
  private finishing = false
  private helper: HelperLink | undefined
  /** What is on screen, and what the server was last told is. */
  private onScreen: Screen = {}
  private follow: FollowUp | undefined
  private screenTold: string | undefined
  /** The last thing told the server of the key or the mute, while it is unanswered. */
  private sending: Promise<void> | undefined

  constructor(host: CallHost) {
    this.host = host
    const now = () => host.timers.now()
    this.transcript = new Transcript(this.state, now, () => this.changed())
    this.passing = new Passing(host.timers, (patch) => this.set(patch))
    this.heartbeat = new Heartbeat(host.timers)
    this.deadInput = new DeadInput(this.state, this.transcript, now)
    this.shown = {
      host,
      state: this.state,
      transcript: this.transcript,
      passing: this.passing,
      set: (patch) => this.set(patch),
    }
    this.key = new MicKey({
      timers: host.timers,
      muted: () => this.state.muted,
      mute: (muted) => this.setMuted(muted),
      open: (open, tap) => this.tellKey(open, tap),
      hold: () => this.tellKey(true, false, true),
      sounding: () => this.state.spokeAt !== undefined && now() - this.state.spokeAt < ECHO,
    })
    this.unlisten = host.rpc.listen((event) => this.onServerEvent(event))
  }

  onChange(watcher: () => void) {
    this.watchers.add(watcher)
    return () => void this.watchers.delete(watcher)
  }

  private changed() {
    this.state.revision += 1
    this.watchers.forEach((watcher) => {
      try {
        watcher()
      } catch {
        // A view that fails must not take the call with it.
      }
    })
  }

  private set(patch: Partial<CallState>) {
    Object.assign(this.state, patch)
    this.changed()
  }

  get active() {
    const phases: Phase[] = ["connecting", "live", "reconnecting", "reading", "closing"]
    return phases.includes(this.state.phase)
  }

  /** Whether this session is the one in the current call. */
  owns(sessionID: string | undefined) {
    return this.active && Boolean(sessionID) && this.state.sessionID === sessionID
  }

  /** What the call is doing right now. */
  stage(): Stage {
    return stageOf(this.state, this.host.timers.now())
  }

  // Starting.

  async start(input: StartInput) {
    // Asked for in the moment of hanging up: it starts once that call has ended.
    if (this.state.phase === "closing") {
      const before = this.hangUps
      await this.closed()
      if (before !== this.hangUps) return
    }
    if (this.ending) await this.ending
    // A new call does not wait for what the last one is still reading.
    if (this.state.phase === "reading") await this.stop()
    if (this.disposed || this.active || this.starting) return
    const attempt: Attempt = { linked: false }
    this.current = this.starting = attempt
    this.reset(input)
    try {
      await this.bringUp(attempt, input)
    } catch (error) {
      // Once the server has set the call up, it is told that the call is over.
      const failure = this.explain(error)
      if (this.is(attempt)) await (this.state.callID ? this.stop(failure) : this.teardown(failure))
    } finally {
      if (this.starting === attempt) this.starting = undefined
    }
  }

  private is(attempt: Attempt) {
    return !this.disposed && this.current === attempt
  }

  /** Nothing of the call before may stay, least of all its ID: the server's late word about it would be taken for this one's. */
  private reset(input: StartInput) {
    const { revision } = this.state
    const state = this.state as unknown as Record<string, unknown>
    for (const field of Object.keys(state)) delete state[field]
    this.deadInput.forget()
    Object.assign(this.state, fresh(), {
      phase: "connecting" as Phase,
      sessionID: input.sessionID,
      location: input.location,
      startedAt: this.host.timers.now(),
      muted: input.muted ?? this.host.pushToTalk?.() === true,
      revision,
      ...(input.expectLocal ? { engine: "local" as const } : {}),
    })
    this.transcript.notice(this.host.text(input.expectLocal ? "connectingLocal" : "connecting"), "info")
  }

  /** Opens the devices and has the server set the call up, then links the two. */
  private async bringUp(attempt: Attempt, input: StartInput) {
    await input.prepare?.()
    if (!this.is(attempt)) return
    const helper = this.spawn(attempt)
    // Told before any device is open, so nothing is heard first.
    if (this.state.muted) helper.mute(true)
    // A helper of another version is turned away here, before the server is asked for a call.
    await helper.ready
    if (!this.is(attempt)) return
    const audio = this.host.audio ?? {}
    // A file needs nobody's leave. A helper that cannot say is taken at its word later.
    const access = audio.input ? undefined : await helper.access().catch(() => undefined)
    if (!this.is(attempt)) return
    if (access?.microphone === "denied" || access?.microphone === "restricted") throw this.denied(access.app)
    const opening = helper.start({ input: audio.input, output: audio.output, autoGain: this.host.autoGain?.() })
    if (access?.microphone === "undetermined") {
      // The system asks the user now. Grok is not called, and nothing is paid for, until
      // they have answered: a call that waits on a prompt would time out on the server.
      this.set({ asking: access.app ?? this.host.text("thisApp") })
      await opening
      if (!this.is(attempt)) return
    }
    const call = await this.setUp(attempt, input, opening)
    if (!call) return
    this.adopt(call)
    this.watchServer(call.callID)
    await helper.connect(call.url, call.token)
    if (!this.is(attempt)) return
    attempt.linked = true
    // A key that was down as the last call went is only pressed again once this helper has seen it up.
    if (this.key.awaiting) helper.hold()
    this.settleLive()
    for (const code of call.codes ?? []) tell(this.shown, code as MessageKey)
  }

  private spawn(attempt: Attempt) {
    const helper: HelperLink = this.host.helper({
      event: (event) => {
        if (this.is(attempt) && this.helper === helper) this.onHelperEvent(attempt, event)
      },
      ended: (code, detail) => {
        if (!this.is(attempt) || this.helper !== helper) return
        this.key.lost()
        this.helper = undefined
        // It was not asked to go. Only a helper that leaves in good order is no failure.
        if (!this.active) return
        void this.stop(code === 0 ? undefined : this.host.text("helperStopped", { detail }))
      },
    })
    this.helper = attempt.helper = helper
    return helper
  }

  /** The devices open while the server connects, so neither waits for the other. */
  private async setUp(attempt: Attempt, input: StartInput, opening: Promise<unknown>): Promise<Started | undefined> {
    const { sessionID, page, location, voice, settings, engine } = input
    const request = { sessionID, ...(page ? { page } : {}), voice, settings, ...(engine ? { engine } : {}) }
    const [devices, server] = await Promise.allSettled([opening, this.host.rpc.start(request, location)])
    if (server.status === "rejected") throw server.reason
    const call = server.value
    if (this.is(attempt) && devices.status === "fulfilled") return call
    // Whoever gave the attempt up could not know the call's ID yet.
    await this.host.rpc.stop(call.callID, location).catch(() => undefined)
    if (devices.status === "rejected") throw devices.reason
    return undefined
  }

  private adopt(call: Started) {
    const { callID, voice, model, engine, switched, using, fallbacks } = call
    this.set({ callID, voice, model, engine, switched, using, fallbacks, call: call.call })
    this.tellScreen()
    if (call.moved) this.transcript.notice(this.host.text("takenOver"), "info")
    for (const notice of call.notices ?? []) this.transcript.notice(notice, "info")
  }

  /** The call is live once the helper is linked and the server has its connection, the first time and again. */
  private settleLive() {
    const { phase, liveAt } = this.state
    if (phase !== "connecting" || !this.current?.linked) return
    // A call is as long as it has been since it first connected.
    this.set({ phase: "live", liveAt: liveAt || this.host.timers.now() })
    if (liveAt) return void this.transcript.notice(this.host.text("reconnected"), "info")
    const stoodIn = this.state.fallbacks?.[0]
    if (stoodIn) this.passing.show("note", stoodIn)
    const shortcut = this.host.shortcut?.()
    const greeting = shortcut
      ? this.host.text("connectedDirectShortcut", { shortcut })
      : this.host.text("connectedDirect")
    this.transcript.notice(greeting, "info")
  }

  private denied(app: string | undefined) {
    return new Error(this.host.text("microphoneDenied", { app: app ?? this.host.text("thisApp") }))
  }

  private explain(error: unknown) {
    if (error instanceof HelperError && error.code === "microphone-denied") return this.denied(error.app).message
    const refused = error as { type?: unknown; data?: Unavailable } | undefined
    if (refused?.type === "unavailable") return unavailableText(this.host.text, refused.data)
    return describeHelperError(this.host.text, error)
  }

  private watchServer(callID: string) {
    this.heartbeat.start({
      current: () => this.state.callID === callID && this.active,
      ask: () => this.host.rpc.alive(callID, this.state.location),
      lost: () => {
        // Not waited for: it may never answer. The server ends a call nobody keeps alive anyway.
        void this.host.rpc.stop(callID, this.state.location).catch(() => undefined)
        // Nothing said now gets anywhere, so the helper goes, and with it the microphone.
        return this.teardown(this.host.text("lostServer"))
      },
      gone: () => this.teardown(undefined, this.host.text("closed")),
    })
  }

  // What arrives while it runs.

  private onServerEvent(event: ServerEvent) {
    const closing = this.state.phase === "closing" && !(this.finishing && event.name === "state")
    if (this.disposed || !this.active || closing || event.callID !== this.state.callID) return
    switch (event.name) {
      case "state": {
        if (event.state === "reading") return this.windDown()
        const reason = endReason(this.host, event)
        if (event.state === "error") void this.teardown(reason ?? this.host.text("failed"))
        else void this.teardown(undefined, reason)
        return
      }
      case "link":
        return this.onLink(event)
      case "opened":
        return this.host.opened?.(event.sessionID, event.page)
      case "replaying":
        return this.set({ replaying: event.messageID })
      case "controls": {
        const { readID, paused } = event
        return this.set({ controls: readID ? { readID, paused: !!paused } : undefined })
      }
      case "control":
        // Said by voice. Only the button, or the key, unmutes.
        if (event.action === "mute" && !this.state.muted) this.toggleMute()
        return
      default:
        return report(this.shown, event)
    }
  }

  private onLink(event: Extract<ServerEvent, { name: "link" }>) {
    if (event.state === "reconnecting") {
      // The server keeps the call and makes the connection again. Until it says so nobody
      // is listening.
      this.set({ phase: "reconnecting" })
      const message = this.host.text("reconnecting", { detail: event.detail ?? "" })
      this.transcript.notice(message, "error")
      this.host.toast(message, "reconnecting")
      return
    }
    const { engine, switched, voice } = event
    if (engine) Object.assign(this.state, { engine, switched, ...(voice ? { voice } : {}) })
    // Back: it is connecting until the helper is linked too, which mostly it is already.
    if (this.state.phase === "reconnecting") this.state.phase = "connecting"
    this.settleLive()
    if (event.missed) this.passing.show("missed", true)
  }

  private onHelperEvent(attempt: Attempt, event: HelperEvent) {
    switch (event.type) {
      case "levels":
        return this.onLevels(event)
      case "released":
        return this.key.up()
      case "access": {
        if (event.microphone !== "asking") return
        const app = typeof event.app === "string" ? event.app : this.host.text("thisApp")
        this.set({ asking: app })
        this.transcript.notice(this.host.text("microphoneAsking", { app }), "info")
        return
      }
      case "audio": {
        const devices = { input: deviceName(event.input, "microphone"), output: deviceName(event.output, "speaker") }
        return this.set({ asking: undefined, devices })
      }
      case "microphone": {
        this.deadInput.restart()
        const output = this.state.devices?.output ?? "speaker"
        return this.set({ devices: { input: deviceName(event, "microphone"), output } })
      }
      case "disconnected":
        return this.awaitReason(attempt)
      case "warning":
        return void this.transcript.notice(String(event.message), "info")
      case "error":
        this.key.lost()
        if (event.fatal) void this.stop(String(event.message))
        return
    }
  }

  /** Levels arrive 20 times a second: views animate on their own clock, so nobody is told. */
  private onLevels(event: HelperEvent) {
    const levels = {
      input: Number(event.input) || 0,
      sent: Number(event.mic) || 0,
      speaker: Number(event.speaker) || 0,
    }
    this.state.levels = levels
    if (levels.speaker > AUDIBLE) this.state.spokeAt = this.host.timers.now()
    this.watchInput(event.silent === true)
    this.key.level(levels.sent)
  }

  private watchInput(silent: boolean) {
    const { changed, warn } = this.deadInput.report(silent)
    if (changed) return this.changed()
    if (warn === undefined) return
    const device = warn || this.host.text("theMicrophone")
    const message = this.host.text("noInput", { device })
    this.deadInput.warned(device, message)
    this.host.toast(message, "no-input")
  }

  /** The server says why the call ended; this covers the case where it cannot. */
  private awaitReason(attempt: Attempt) {
    this.key.lost()
    attempt.unwait?.()
    attempt.unwait = this.host.timers.after(UNLINKED, () => {
      // The wait belongs to this helper's call: it can never hang up another.
      if (attempt.helper && this.helper === attempt.helper && this.active) void this.stop(this.host.text("linkClosed"))
    })
  }

  // What the interface does to a running call.

  /**
   * What the interface shows now. On a call the server is told, because what the user
   * says goes to the session that was on screen when they began to say it.
   */
  screen(screen: Screen) {
    this.onScreen = screen
    this.tellScreen()
  }

  /** The interface's follow-up behaviour, where it has one. A direct call is told with the screen. */
  followUp(followUp: FollowUp) {
    this.follow = followUp
    this.tellScreen()
  }

  private tellScreen() {
    const { callID, location } = this.state
    if (!callID || !this.active) return
    const { sessionID, remote, page, from } = this.onScreen
    const telling = JSON.stringify([callID, sessionID, remote === true, page, from, this.follow])
    if (telling === this.screenTold) return
    this.screenTold = telling
    const screen = { ...this.onScreen, ...(this.follow ? { followUp: this.follow } : {}) }
    void this.host.rpc.screen(callID, screen, location).catch(() => {
      // Told again with the next change.
      if (this.screenTold === telling) this.screenTold = undefined
    })
  }

  /**
   * Sends a waiting message of a call now, or drops it: the one named, which is the one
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
    this.transcript.kept(callID, id)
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

  /** Pauses the call's reading or goes on with it, or moves to another of its sections. */
  control(action: ReadingMove) {
    const { callID, location, controls } = this.state
    if (!callID || !controls) return
    void this.host.rpc.control?.({ callID, readID: controls.readID, action }, location)?.catch(() => undefined)
  }

  toggleMute() {
    if (!this.active || this.state.phase === "reading") return
    this.key.drop()
    this.setMuted(!this.state.muted)
  }

  /** Push to talk was switched on during a call. */
  muteForTalk() {
    if (!this.active || this.state.phase === "reading") return
    this.key.drop()
    this.setMuted(true)
  }

  /** The shortcut went down: a tap mutes or unmutes, held it does so for as long as it is held. */
  micKey() {
    // With no helper to watch for its release, the key does nothing.
    const helper = this.helper
    // Only while live: before that the strip does not show the microphone, which may not open unseen.
    if (this.state.phase !== "live" || !helper?.watching || !this.key.down()) return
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
    const { callID, location } = this.state
    if (callID) this.inOrder(() => this.host.rpc.hold(callID, open, location, tap, stops))
  }

  private setMuted(muted: boolean) {
    this.set({ muted })
    this.helper?.mute(muted)
    // A message in the making is not sent on its own while muted.
    const { callID, location } = this.state
    if (callID) this.inOrder(() => this.host.rpc.mute(callID, muted, location))
    this.watchInput(false)
  }

  // Ending.

  /**
   * Ends the call and starts it again where it was: in its own session and place, whichever
   * session is on screen. For what belongs to the connection, such as the voice.
   */
  async restart({
    prepare,
    ...input
  }: Pick<StartInput, "voice" | "settings" | "engine" | "expectLocal"> & {
    prepare?(location: Location): Promise<void>
  }) {
    const { sessionID, location, phase } = this.state
    if (!this.active || phase === "closing" || phase === "reading" || !location) return
    const before = this.hangUps
    await this.stop()
    if (before !== this.hangUps) return
    // Read once a press that was under way has ended.
    const { muted } = this.state
    await this.start({ ...input, sessionID, location, muted, prepare: prepare && (() => prepare(location)) })
  }

  /**
   * The user hangs up. A passage being read is read to its end; hanging up again, or
   * `stop`, ends it at once.
   */
  hangUp(): Promise<void> {
    this.hangUps++
    const { callID, location, phase } = this.state
    if (phase !== "live" || !callID) return this.stop()
    return this.finishReading(callID, location)
  }

  /** The one control: hangs up the running call; with none, or one that is ending, `start`s one. */
  toggle(start: () => Promise<unknown>): Promise<unknown> {
    return this.active && this.state.phase !== "closing" ? this.hangUp() : start()
  }

  private async finishReading(callID: string, location: Location | undefined) {
    this.closeMicrophone()
    this.set({ phase: "closing" })
    // The passage may be over before the server has answered, and it says so only once.
    this.finishing = true
    const attempt = this.current
    const reply = (await this.host.rpc.stop(callID, location, true).catch(() => undefined)) as
      | { reading?: boolean }
      | undefined
    this.finishing = false
    // Ended meanwhile, or hung up again.
    if (!attempt || !this.is(attempt)) return this.ending
    if (reply?.reading) return this.windDown()
    await this.teardown()
  }

  private closeMicrophone() {
    this.key.end()
    this.helper?.deafen()
  }

  /** The microphone closes, and the call stays only to read. */
  private windDown() {
    if (this.state.phase !== "reading") this.closeMicrophone()
    this.set({ ...quiet(this.state), phase: "reading" })
  }

  async stop(failure?: string) {
    this.abandon()
    if (!this.active) return
    this.key.end()
    // A failure is kept from here on: the call may be found gone before the server has answered.
    this.set({ phase: "closing", ...(failure ? { error: failure } : {}) })
    const { callID, location } = this.state
    if (callID) await this.host.rpc.stop(callID, location).catch(() => undefined)
    // A later call is not this one's to end.
    if (this.state.callID !== callID) return
    await this.teardown(failure)
  }

  /** Gives the attempt up: what is still to come of it is ignored. */
  private abandon() {
    if (this.starting === this.current) this.starting = undefined
    this.current?.unwait?.()
    this.current = undefined
  }

  /** `failure` says what went wrong; `reason` why an orderly end came. */
  private async teardown(failure?: string, reason?: string) {
    if (this.state.phase === "idle" || this.state.phase === "error") return
    if (this.ending) return this.ending
    this.abandon()
    // Cleared by the last step itself, so that a start waiting for it sees it gone.
    this.ending = this.release(failure, reason).finally(() => (this.ending = undefined))
    await this.ending
  }

  private async release(failed?: string, reason?: string) {
    const failure = failed ?? this.state.error
    this.passing.clear(this.state)
    this.heartbeat.stop()
    this.key.end()
    await this.dismissHelper()
    const lasted = this.state.liveAt ? this.host.timers.now() - this.state.liveAt : 0
    this.deadInput.forget()
    const still = quiet(this.state)
    this.set({
      ...still,
      levels: { ...still.levels, speaker: 0 },
      phase: failure ? "error" : "idle",
      error: failure,
      spokeAt: undefined,
    })
    const summary = failure ?? this.summary(lasted, reason)
    this.transcript.notice(summary, failure ? "error" : "info")
    this.host.toast(summary, failure ? "failed" : "ended")
  }

  /** Closes the helper, which by then is nobody's. */
  private async dismissHelper() {
    const { helper } = this
    this.helper = undefined
    await helper?.close()
  }

  /** How a call that ended in good order is told of: how long it lasted, and why it ended. */
  private summary(lasted: number, reason: string | undefined) {
    const duration = !lasted
      ? ""
      : lasted < 60_000
        ? this.host.text("underMinute")
        : this.host.text("minutes", { minutes: Math.max(1, Math.round(lasted / 60_000)) })
    const key = reason ? (duration ? "endedReasonAfter" : "endedReason") : duration ? "endedAfter" : "ended"
    return this.host.text(key, { reason: reason?.toLowerCase() ?? "", duration })
  }

  async dispose() {
    this.disposed = true
    this.unlisten?.()
    this.unlisten = undefined
    await this.stop()
    this.watchers.clear()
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
}

const deviceName = (device: unknown, otherwise: string) => (device as { name?: string })?.name ?? otherwise

/** What a call that no longer listens shows nothing of. */
const quiet = ({ levels }: CallState) =>
  ({
    draft: undefined,
    leftOut: undefined,
    asking: undefined,
    noInput: undefined,
    mainActivity: undefined,
    levels: { ...levels, input: 0, sent: 0 },
  }) satisfies Partial<CallState>

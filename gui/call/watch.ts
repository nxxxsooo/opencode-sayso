/** What a call keeps an eye on by the clock: the server, the microphone, and what the strip says for a while. */
import type { Timers } from "./timers"
import type { Transcript } from "./transcript"
import type { CallState } from "./types"

export const HEARTBEAT_EVERY = 5_000
/** This many heartbeats in a row without an answer and the call is given up on. */
export const HEARTBEATS_MISSED = 3
/** A microphone that delivers no sound at all for this long gets a warning. */
export const NO_INPUT_AFTER = 5_000
/** How long the strip says why one stood in for another. */
export const NOTE_FOR = 6_000

/** The fields of the state that hold something only the strip says, and only for a while. */
export class Passing {
  private readonly timers: Timers
  private readonly update: (patch: Partial<CallState>) => void
  private readonly ends = new Map<"note" | "told" | "missed", () => void>()

  constructor(timers: Timers, update: (patch: Partial<CallState>) => void) {
    this.timers = timers
    this.update = update
  }

  show<Field extends "note" | "told" | "missed">(field: Field, value: CallState[Field]) {
    this.ends.get(field)?.()
    this.update({ [field]: value })
    this.ends.set(
      field,
      this.timers.after(NOTE_FOR, () => this.update({ [field]: undefined })),
    )
  }

  /** The call is over: nothing of it is said any more. The caller says that it changed. */
  clear(state: CallState) {
    for (const end of this.ends.values()) end()
    this.ends.clear()
    state.note = undefined
    state.told = undefined
    state.missed = undefined
  }
}

/**
 * Tells the server every few seconds that this window still has the call, so that it can end
 * the calls nobody has, and finds out in turn whether the server is there and knows the call.
 */
export class Heartbeat {
  private cancel: (() => void) | undefined
  private unanswered = 0

  private readonly timers: Timers

  constructor(timers: Timers) {
    this.timers = timers
  }

  start(call: {
    /** Whether the call these beats are for is still the one that is on. */
    current(): boolean
    ask(): Promise<{ active: boolean }>
    /** The server cannot be reached. */
    lost(): Promise<void>
    /** The server answers and does not know the call: it restarted, or ended it. */
    gone(): Promise<void>
  }) {
    this.stop()
    this.unanswered = 0
    const beat = async () => {
      if (!call.current()) return this.stop()
      // An answer that never comes is as bad as one that fails.
      if (this.unanswered >= HEARTBEATS_MISSED) return call.lost()
      this.unanswered++
      const answer = await call.ask().catch(() => undefined)
      if (!call.current()) return
      if (!answer) {
        if (this.unanswered >= HEARTBEATS_MISSED) await call.lost()
        return
      }
      this.unanswered = 0
      if (!answer.active) await call.gone()
    }
    this.cancel = this.timers.every(HEARTBEAT_EVERY, () => void beat())
  }

  stop() {
    this.cancel?.()
    this.cancel = undefined
  }
}

/**
 * A microphone that is switched off, out of range or muted on the device still delivers audio:
 * all zeros. The helper reports that apart from the quiet of a room, and after a few seconds of
 * it the user is told, until sound arrives.
 */
export class DeadInput {
  private since: number | undefined
  private noticeID: string | undefined

  private readonly state: CallState
  private readonly transcript: Transcript
  private readonly now: () => number

  constructor(state: CallState, transcript: Transcript, now: () => number) {
    this.state = state
    this.transcript = transcript
    this.now = now
  }

  forget() {
    this.since = undefined
    this.noticeID = undefined
  }

  /** Another microphone: its silence is counted from now. Returns whether the state changed. */
  restart() {
    this.since = undefined
    if (this.state.noInput === undefined) return false
    if (this.noticeID) this.transcript.remove(this.noticeID)
    this.noticeID = undefined
    this.state.noInput = undefined
    return true
  }

  /**
   * `silent` is whether the device gives nothing just now. Returns the device to warn of, once,
   * and whether the state changed.
   */
  report(silent: boolean): { changed: boolean; warn?: string } {
    // Muting here is not a dead microphone, and neither is a call that is not listening.
    if (this.state.phase !== "live" || this.state.muted || !silent) {
      return { changed: this.restart() }
    }
    this.since ??= this.now()
    if (this.state.noInput !== undefined || this.now() - this.since < NO_INPUT_AFTER) return { changed: false }
    return { changed: false, warn: this.state.devices?.input ?? "" }
  }

  /** Shows the warning and keeps the notice, so that sound arriving takes it away. */
  warned(device: string, message: string) {
    this.state.noInput = device
    this.noticeID = this.transcript.notice(message, "error")
  }
}

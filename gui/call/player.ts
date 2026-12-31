/**
 * The play button of an answer. With a call on, the answer is read in the call's own voice.
 * With none, the engine a call would be on reads it: the audio helper opens the speakers only, and is
 * gone when the reading is.
 */
import {
  describeHelperError,
  type CallCore,
  type CallHost,
  type Location,
  type ReadAnswer,
  type ReadingEvent,
  type ReadingMove,
  type ReadPart,
} from "./core"
import type { HelperLink } from "./helper"

/** Told apart across windows too. The interface's runtime has no `crypto`. */
const newReadID = () => `read_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

export class Player {
  private helper: HelperLink | undefined
  /** The reading with no call on that is under way. */
  private current: { messageID: string; location: Location; readID: string } | undefined
  /** The last reading with no call on that was stopped or paused before its end. */
  private held: (NonNullable<Player["current"]> & { paused: boolean }) | undefined
  /** The voice being tried; with `callID`, the call is saying it. */
  private sample:
    | { voice: string; readID: string; location: Location | undefined; callID?: string; sounding: boolean }
    | undefined
  /** The reading last asked of the call. */
  private asked: { messageID: string; readID: string } | undefined
  private unlisten: (() => void) | undefined
  private readonly listeners = new Set<() => void>()

  private readonly host: CallHost
  private readonly core: CallCore
  private readonly prepare: (location: Location | undefined) => Promise<void>
  private readonly complain: (message: string) => void

  constructor(
    host: CallHost,
    core: CallCore,
    /** Makes sure there is a helper to start. */
    prepare: (location: Location | undefined) => Promise<void>,
    /** Said of a reading that could not be. */
    complain: (message: string) => void,
  ) {
    this.host = host
    this.core = core
    this.prepare = prepare
    this.complain = complain
    const readings = host.rpc.readings?.((event) => this.onReading(event))
    // A voice tried in a call is over with the call, which may end without saying so.
    const calls = core.onChange(() => {
      const callID = this.sample?.callID
      if (!callID || (core.active && core.state.callID === callID)) return
      this.sample = undefined
      this.changed()
    })
    this.unlisten = () => {
      readings?.()
      calls()
    }
  }

  /** The message being read, in a call or not. */
  get playing() {
    if (this.core.active) return this.core.state.replaying
    return this.current?.messageID ?? (this.held?.paused ? this.held.messageID : undefined)
  }

  /** The reading that can be paused, gone on with and moved in; in a call it may be of no known message. */
  get reading(): { messageID?: string; readID: string; paused: boolean } | undefined {
    if (this.core.active) return this.core.state.controls
    if (this.current) return { messageID: this.current.messageID, readID: this.current.readID, paused: false }
    return this.held && { messageID: this.held.messageID, readID: this.held.readID, paused: true }
  }

  /** The voice being tried, and whether it can be heard yet. */
  get previewing() {
    const sample = this.sample
    return sample && { voice: sample.voice, state: sample.sounding ? ("playing" as const) : ("loading" as const) }
  }

  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private changed() {
    for (const listener of this.listeners) listener()
  }

  /**
   * Reads this answer, or a part of it. With no part named it stops when the answer is the one
   * being read.
   */
  async toggle(sessionID: string, messageID: string, location: Location, part?: ReadPart) {
    const was = this.playing
    this.stop()
    await this.endReading()
    const again = was === messageID && !part
    if (this.core.active) return this.inCall(sessionID, messageID, again, part)
    if (again) return
    if (this.held?.messageID === messageID) this.held = undefined
    if (this.host.meeting?.()) return this.complain(this.host.text("inMeeting"))
    const current: NonNullable<Player["current"]> = { messageID, location, readID: newReadID() }
    this.current = current
    this.changed()
    await this.aloud(current, location, () =>
      this.host.rpc.read?.(
        {
          sessionID,
          messageID,
          ...part,
          readID: current.readID,
          speed: this.host.speed?.(),
          engine: this.host.engine?.(),
        },
        location,
      ),
    )
  }

  /** Says one sentence in this voice, or stops when it is the one being tried. */
  async preview(voice: string, text: string, location: Location | undefined) {
    const was = this.sample?.voice
    this.stop()
    if (was === voice) return
    if (this.host.meeting?.()) return this.complain(this.host.text("inMeeting"))
    await this.endReading()
    const callID = this.core.active ? this.core.state.callID : undefined
    if (this.core.active && !callID) return this.complain(this.host.text("previewInCall"))
    const where = callID ? (this.core.state.location ?? location) : location
    const sample = { voice, readID: newReadID(), location: where, callID, sounding: false }
    this.sample = sample
    this.changed()
    const ask = () =>
      this.host.rpc.preview?.({ callID, voice, text, readID: sample.readID, speed: this.host.speed?.() }, where)
    if (!callID) return this.aloud(sample, where, ask)
    const answer = await ask()?.catch(() => undefined)
    if (this.sample !== sample || answer?.started) return
    this.sample = undefined
    this.refused(answer)
    this.changed()
  }

  /** Pauses the reading or goes on with it, or moves to another of its sections. */
  async control(action: ReadingMove) {
    if (this.core.active) return this.core.control(action)
    const mine = this.current ?? this.held
    if (!mine) return
    if (action === "toggle" && this.current) {
      this.stop()
      if (this.held) this.held.paused = true
      return this.changed()
    }
    if (this.host.meeting?.()) return this.complain(this.host.text("inMeeting"))
    const { messageID, location } = mine
    const next: NonNullable<Player["current"]> = { messageID, location, readID: newReadID() }
    // The server is not told to stop: it takes the place from what it is reading.
    this.sample = undefined
    this.kill()
    this.held = undefined
    this.current = next
    this.changed()
    await this.aloud(next, location, () =>
      this.host.rpc.control?.(
        {
          readID: mine.readID,
          action,
          next: next.readID,
          speed: this.host.speed?.(),
          engine: this.host.engine?.(),
        },
        location,
      ),
    )
  }

  private kill() {
    const helper = this.helper
    this.helper = undefined
    helper?.kill()
  }

  /** A call that was hung up is only finishing a reading: whatever is asked for now ends it. */
  private async endReading() {
    if (this.core.state.phase === "reading") await this.core.stop()
  }

  /** Has a helper play what the server makes of `ask`, with no call on. */
  private async aloud(
    mine: { readID: string },
    location: Location | undefined,
    ask: () => Promise<ReadAnswer | undefined> | undefined,
  ) {
    const wanted = () => this.current === mine || this.sample === mine
    try {
      await this.prepare(location)
      if (!wanted()) return
      const helper = this.host.helper({
        ended: (code, detail) => {
          if (this.helper !== helper) return
          this.helper = undefined
          this.stop()
          if (code !== 0) this.complain(this.host.text("helperStopped", { detail }))
        },
      })
      this.helper = helper
      const audio = this.host.audio ?? {}
      const [, answer] = await Promise.all([
        // Lowering other audio opens the microphone, which a reading has no use for.
        helper.start({ input: "none", output: audio.output }),
        ask(),
      ])
      // Stopped while the server was being asked, which the stop told it.
      if (!wanted()) return
      if (answer?.ended) {
        this.current = undefined
        this.kill()
        return this.changed()
      }
      if (!answer?.started || !answer.url || !answer.token) {
        this.stop()
        return this.refused(answer)
      }
      mine.readID = answer.readID ?? mine.readID
      await helper.connect(answer.url, answer.token)
    } catch (error) {
      if (!wanted()) return
      this.stop()
      this.complain(describeHelperError(this.host.text, error))
    }
  }

  /** Stops the reading named, or whatever is being read, with a call on or without. */
  stopReading(readID?: string) {
    if (!this.core.active) return this.stop()
    // Hung up, the reading is all there is of the call.
    if (this.core.state.phase === "reading") return void this.core.stop()
    this.asked = undefined
    const { callID, location } = this.core.state
    if (callID) void this.host.rpc.unread?.(callID, location, readID)?.catch(() => undefined)
  }

  private async inCall(sessionID: string, messageID: string, stop: boolean, part?: ReadPart) {
    const { callID, location } = this.core.state
    if (!callID) return
    if (stop) return this.stopReading(this.asked?.messageID === messageID ? this.asked.readID : undefined)
    const asked = { messageID, readID: newReadID() }
    this.asked = asked
    const answer = await this.host.rpc
      .read?.({ callID, sessionID, messageID, ...part, readID: asked.readID }, location)
      .catch(() => undefined)
    // One asked for since, or stopped, says nothing of itself.
    if (!answer?.started && this.asked === asked) this.refused(answer)
  }

  private refused(answer: ReadAnswer | undefined) {
    if (answer?.code === "inCall") return this.complain(this.host.text("previewInCall"))
    this.complain(answer?.code ? this.host.text(answer.code) : (answer?.reason ?? this.host.text("replayFailed")))
  }

  /** Ends a preview, and a reading with no call on, at once. */
  stop() {
    const current = this.current
    const sample = this.sample
    const paused = this.held?.paused
    this.current = undefined
    this.sample = undefined
    this.kill()
    if (current) this.held = { ...current, paused: false }
    else if (paused) this.held!.paused = false
    for (const each of [current, sample]) {
      if (!each) continue
      // The server part that reads is the one of the directory it was asked in.
      const callID = each === sample ? sample.callID : undefined
      void this.host.rpc.unread?.(callID, each.location, each.readID)?.catch(() => undefined)
    }
    if (current || sample || paused) this.changed()
  }

  private onReading(event: ReadingEvent) {
    const sample = this.sample?.readID === event.readID ? this.sample : undefined
    if (!sample && this.current?.readID !== event.readID) return
    if (event.state === "standIn") return this.complain(this.host.text(event.code ?? "readInstead"))
    if (event.state === "playing") {
      if (!sample || sample.sounding) return
      sample.sounding = true
      return this.changed()
    }
    // Over at the server: nothing is left to tell it.
    if (sample) this.sample = undefined
    else {
      // Stopped there, as when a call starts, it can be gone on with.
      if (event.state === "stopped") this.held = { ...this.current!, paused: false }
      this.current = undefined
    }
    // A call says its own: the helper here is that of a reading with none on.
    if (!sample?.callID) {
      const helper = this.helper
      this.helper = undefined
      if (event.state === "done") void helper?.close()
      else helper?.kill()
    }
    // Why is the server's to know: the settings page's test says it.
    if (event.state === "failed") this.complain(this.host.text("readUnavailable"))
    this.changed()
  }

  dispose() {
    this.stop()
    this.unlisten?.()
    this.listeners.clear()
  }
}

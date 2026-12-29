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
} from "./core"
import type { HelperLink } from "./helper"

/** Told apart across windows too. The interface's runtime has no `crypto`. */
const newReadID = () => `read_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

export class Player {
  private helper: HelperLink | undefined
  /** The reading with no call on that is under way. */
  private current: { messageID: string; location: Location; readID: string } | undefined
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
    return this.core.active ? this.core.state.replaying : this.current?.messageID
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

  /** Reads this answer, or one passage of it, or stops when the answer is the one being read. */
  async toggle(sessionID: string, messageID: string, location: Location, passage?: number) {
    const was = this.playing
    this.stop()
    await this.endReading()
    if (this.core.active) return this.inCall(sessionID, messageID, was === messageID, passage)
    if (was === messageID) return
    if (this.host.meeting?.()) return this.complain(this.host.text("inMeeting"))
    const current: NonNullable<Player["current"]> = { messageID, location, readID: newReadID() }
    this.current = current
    this.changed()
    await this.aloud(current, location, () =>
      this.host.rpc.read?.(
        {
          sessionID,
          messageID,
          passage,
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

  private async inCall(sessionID: string, messageID: string, stop: boolean, passage?: number) {
    const { callID, location } = this.core.state
    if (!callID) return
    if (stop) return this.stopReading(this.asked?.messageID === messageID ? this.asked.readID : undefined)
    const asked = { messageID, readID: newReadID() }
    this.asked = asked
    const answer = await this.host.rpc
      .read?.({ callID, sessionID, messageID, passage, readID: asked.readID }, location)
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
    const helper = this.helper
    this.current = undefined
    this.sample = undefined
    this.helper = undefined
    helper?.kill()
    for (const each of [current, sample]) {
      if (!each) continue
      // The server part that reads is the one of the directory it was asked in.
      const callID = each === sample ? sample.callID : undefined
      void this.host.rpc.unread?.(callID, each.location, each.readID)?.catch(() => undefined)
    }
    if (current || sample) this.changed()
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
    else this.current = undefined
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

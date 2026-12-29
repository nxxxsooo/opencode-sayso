/**
 * "Only my voice" as the settings page runs it: the user reads a few lines aloud through the
 * audio helper, opened as for a call, and the server part keeps the voice of them as numbers.
 */
import { SETTINGS_PAGE } from "../page"
import { describeError, describeHelperError, type CallHost, type Location } from "./core"
import type { HelperLink } from "./helper"

/** How long a reading is recorded at most, in seconds. It is saved only when he says he has read it. */
export const READING = 25
/** How long a sentence said to try the voice is recorded at most, in seconds. */
export const CHECK = 8

export interface VoiceAnswer {
  enrolled: boolean
  url?: string
  token?: string
  reason?: string
  /** A call is on, in some project. */
  busy?: boolean
  /** The server still holds the reading. */
  reading?: boolean
  download?: number
  failure?: "stalled" | "download"
  /** A voice is read in and switched on. */
  on?: boolean
  /** Chinese is among the system's languages. */
  chinese?: boolean
  match?: Match
}

export type Match = "yes" | "no" | "short"
/** What is being recorded: a voice to keep, or a sentence to try it with. */
export type Purpose = "enrol" | "check"

export interface EnrolSource {
  call(
    action: "state" | "start" | "finish" | "check" | "cancel" | "remove" | "on" | "off",
    location: Location | undefined,
  ): Promise<VoiceAnswer>
  /** Where the server part is asked from. */
  location(): Location | undefined
  /** Makes sure there is a helper to start. */
  prepare(location: Location | undefined): Promise<void>
  /** A call has the microphone. */
  calling(): boolean
  /** The page the reading is on is on screen. */
  showing(): boolean
}

/** How often a helper that is not connected yet is checked on, in milliseconds. */
const HELD_CHECK = 300

/** How often the model's download is asked after, in milliseconds. */
const PROGRESS = 500
/** A step of getting ready that takes longer says what it waits for. */
const SLOW = 10_000

export type EnrolStep = "server" | "helper" | "permission" | "microphone" | "connecting"

/** `full`: the limit was reached, the microphone is closed, and he has yet to keep it or not. */
export type EnrolPhase = "idle" | "opening" | "reading" | "full" | "saving"

export class Enrol {
  phase: EnrolPhase = "idle"
  /** Unknown until the server part has said. */
  enrolled: boolean | undefined
  /** The voice is switched on. */
  on = false
  chinese = false
  purpose: Purpose = "enrol"
  /** What the last sentence tried was taken for. */
  result: Match | undefined
  /** Seconds of reading left. */
  left = 0
  error: string | undefined
  /** A call is on, so nothing can be read now. */
  busy = false
  /** How far the speaker model's download is, in percent, while getting ready waits for it. */
  download: number | undefined
  /** Why the download ended without the model: it can be tried again. */
  failure: VoiceAnswer["failure"]
  /** What getting ready is at, and whether that has taken long enough to be said. */
  step: EnrolStep = "server"
  slow = false
  private stopSlow: (() => void) | undefined
  private helper: HelperLink | undefined
  private location: Location | undefined
  private stopClock: (() => void) | undefined
  private stopCheck: (() => void) | undefined
  /** Counts the readings, so that word of one that was given up is not taken. */
  private attempt = 0

  private readonly host: CallHost
  private readonly source: EnrolSource
  private readonly changed: () => void

  constructor(host: CallHost, source: EnrolSource, changed: () => void) {
    this.host = host
    this.source = source
    this.changed = changed
  }

  async refresh() {
    if (this.phase !== "idle") return
    const answer = await this.source.call("state", this.source.location()).catch(() => undefined)
    if (!answer) return
    const { enrolled, on = false, chinese = false } = answer
    if (enrolled === this.enrolled && on === this.on && chinese === this.chinese) return
    this.take(answer)
    this.changed()
  }

  private take(answer: VoiceAnswer) {
    this.enrolled = answer.enrolled
    this.on = !!answer.on
    this.chinese = !!answer.chinese
  }

  /** The switch: with no voice read in, it begins the reading. */
  async toggle(on: boolean) {
    if (this.phase !== "idle") return
    if (on && !this.enrolled) return this.record()
    await this.change(on ? "on" : "off")
  }

  private async change(action: "on" | "off" | "remove") {
    this.result = undefined
    const answer = await this.source.call(action, this.source.location()).catch((error: unknown): VoiceAnswer => {
      return { enrolled: !!this.enrolled, on: this.on, chinese: this.chinese, reason: describeError(error) }
    })
    this.take(answer)
    this.error = answer.reason
    this.changed()
  }

  /**
   * Whether this attempt may still have the microphone: it is the latest, its page is on
   * screen and no call is on. One that has lost its page is given up here and now.
   */
  private wanted(attempt: number) {
    if (attempt !== this.attempt) return false
    if (this.source.showing() && !this.source.calling()) return true
    this.cancel()
    return false
  }

  async record(purpose: Purpose = "enrol") {
    if (this.phase !== "idle" || !this.source.showing()) return
    this.purpose = purpose
    this.result = undefined
    this.busy = this.source.calling()
    this.error = undefined
    this.failure = undefined
    if (this.busy) return this.changed()
    const attempt = ++this.attempt
    const location = this.source.location()
    this.location = location
    this.phase = "opening"
    this.changed()
    try {
      this.waitFor("server")
      await this.source.prepare(location)
      if (!this.wanted(attempt)) return
      const answer = await this.begin(attempt, location)
      if (!answer) return
      if (!answer.url || !answer.token) {
        if (!answer.busy) return this.fail(answer.reason ?? "")
        this.cancel()
        this.busy = true
        return this.changed()
      }
      const helper = this.host.helper({
        event: (event) => {
          if (this.helper !== helper) return
          // Its link to the server is gone: a call began somewhere, or the server let go.
          if (event.type === "disconnected") {
            this.cancel()
            void this.sayIfCalled()
          }
          // A command that is refused fails where it was asked for.
          if (event.type === "error" && event.id === undefined) this.fail(String(event.message))
        },
        ended: (_code, detail) => {
          if (this.helper !== helper) return
          this.fail(this.host.text("helperStopped", { detail }))
        },
      })
      this.helper = helper
      const audio = this.host.audio ?? {}
      // Not connected yet, it cannot be told that the server has ended the reading, and the
      // system may keep it waiting for an answer about the microphone.
      this.stopCheck = this.host.timers.every(HELD_CHECK, () => void this.stillHeld(attempt))
      this.waitFor("helper")
      // A file needs nobody's leave. An older helper cannot say.
      const access = audio.input ? undefined : await helper.access().catch(() => undefined)
      if (!this.wanted(attempt)) return
      this.waitFor(access?.microphone === "undetermined" ? "permission" : "microphone")
      // Opened as for a call, so that the voice is learnt the way it will be heard.
      await helper.start({ input: audio.input, output: audio.output, autoGain: this.host.autoGain?.() })
      if (!this.wanted(attempt)) return
      this.waitFor("connecting")
      await helper.connect(answer.url, answer.token)
      if (!this.wanted(attempt)) return
      this.arrived()
      this.stopCheck()
      this.phase = "reading"
      this.left = purpose === "check" ? CHECK : READING
      this.stopClock = this.host.timers.every(1_000, () => {
        if (--this.left <= 0) {
          // A sentence to try needs nobody to say that it is to be kept.
          if (purpose === "check") return void this.finish()
          this.phase = "full"
          this.release()
        }
        this.changed()
      })
      this.changed()
    } catch (error) {
      if (attempt !== this.attempt) return
      this.fail(describeHelperError(this.host.text, error))
      // The link is refused when a call has taken the reading meanwhile.
      void this.sayIfCalled()
    }
  }

  /**
   * The server takes the reading on first: from then it can end it, and a call anywhere does.
   * With the speaker model still to be fetched, it is asked how far that is until it is there.
   * Nothing is returned once the reading is given up.
   */
  private async begin(attempt: number, location: Location | undefined): Promise<VoiceAnswer | undefined> {
    for (;;) {
      this.waitFor("server")
      // oxlint-disable-next-line no-await-in-loop -- again only once the model is there
      const answer = await this.source.call("start", location)
      if (attempt !== this.attempt) {
        if ((this.phase as EnrolPhase) === "idle") void this.source.call("cancel", location).catch(() => undefined)
        return undefined
      }
      if (answer.download === undefined || answer.url) return answer
      this.arrived()
      let percent: number | undefined = answer.download
      while (percent !== undefined) {
        this.download = percent
        this.changed()
        // oxlint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => this.host.timers.after(PROGRESS, () => resolve()))
        if (attempt !== this.attempt) return undefined
        // oxlint-disable-next-line no-await-in-loop
        const state = await this.source.call("state", location).catch(() => undefined)
        if (attempt !== this.attempt) return undefined
        if (!state) continue
        if (state.busy) return state
        if (state.failure) {
          this.cancel()
          this.failure = state.failure
          this.changed()
          return undefined
        }
        percent = state.download
      }
      this.download = undefined
      this.changed()
    }
  }

  private waitFor(step: EnrolStep) {
    const said = this.slow
    this.arrived()
    this.step = step
    this.stopSlow = this.host.timers.after(SLOW, () => {
      this.slow = true
      this.changed()
    })
    if (said) this.changed()
  }

  private arrived() {
    this.stopSlow?.()
    this.stopSlow = undefined
    this.slow = false
  }

  /** He has read it: only this saves, or says whether a sentence matched. */
  async finish() {
    if (this.phase !== "reading" && this.phase !== "full") return
    const attempt = this.attempt
    this.phase = "saving"
    this.release()
    this.changed()
    const answer = await this.source
      .call(this.purpose === "check" ? "check" : "finish", this.location)
      .catch((error: unknown): VoiceAnswer => ({
        enrolled: !!this.enrolled,
        on: this.on,
        chinese: this.chinese,
        reason: describeError(error),
      }))
    if (attempt !== this.attempt) return
    this.phase = "idle"
    this.take(answer)
    this.result = answer.match
    this.busy = !!answer.reason && !!answer.busy
    this.error = this.busy ? undefined : answer.reason
    this.changed()
  }

  /** Gives this reading up and begins another, once the server has let go of this one. */
  async again() {
    if (this.phase === "idle") return this.record()
    const attempt = ++this.attempt
    this.phase = "idle"
    this.release(true)
    await this.source.call("cancel", this.location).catch(() => undefined)
    // Given up, or another begun, while the server let go.
    if (attempt === this.attempt) await this.record()
  }

  /** Ends the helper, whatever it is doing, once the server holds the reading no more. */
  private async stillHeld(attempt: number) {
    const answer = await this.source.call("state", this.location).catch(() => undefined)
    if (answer?.reading !== false || attempt !== this.attempt || this.phase !== "opening") return
    this.cancel()
    if (!answer.busy) return
    this.busy = true
    this.changed()
  }

  /** Says so when it was a call, started in some other window, that took the reading from him. */
  private async sayIfCalled() {
    const attempt = this.attempt
    const answer = await this.source.call("state", this.location).catch(() => undefined)
    if (!answer?.busy || attempt !== this.attempt) return
    this.busy = true
    this.error = undefined
    this.changed()
  }

  /** Gives the reading up. */
  cancel() {
    // Also with nothing under way: a reading that is about to begin again is given up.
    this.attempt++
    if (this.phase === "idle") return
    this.phase = "idle"
    this.release(true)
    void this.source.call("cancel", this.location).catch(() => undefined)
    this.changed()
  }

  async remove() {
    if (this.phase === "idle") await this.change("remove")
  }

  private fail(reason: string) {
    this.cancel()
    this.error = reason
    this.changed()
  }

  /** Lets go of the microphone; `now`, without waiting for what it still has to send. */
  private release(now = false) {
    this.arrived()
    this.download = undefined
    this.stopClock?.()
    this.stopClock = undefined
    this.stopCheck?.()
    this.stopCheck = undefined
    const helper = this.helper
    this.helper = undefined
    if (now) helper?.kill()
    else void helper?.close()
  }

  /** One of the states a reading goes through, for a picture of it. */
  picture(of: "reading" | "full" | "checking" | "yes" | "no" | "download" | "failed") {
    if (of === "failed") this.failure = "stalled"
    if (of === "yes" || of === "no") this.result = of
    if (of === "reading" || of === "full") this.phase = of
    if (of === "checking") [this.phase, this.purpose] = ["reading", "check"]
    if (of === "download") [this.phase, this.download] = ["opening", 42]
    this.left = of === "checking" ? 6 : 18
    this.changed()
  }

  dispose() {
    this.cancel()
  }
}

/** How often a reading looks whether its page is still the one on screen, in milliseconds. */
const LOOKING = 200

/** Whether the route is the page the reading is on. */
export const onPage = (route: { kind: string; settingsPage?: string }) =>
  route.kind === "settings" && route.settingsPage?.split(".").pop() === SETTINGS_PAGE

/**
 * Gives a reading up as soon as a call starts in this window or its page is left. The page is
 * looked at, since the app reports no route change from one settings page to another.
 * Closing the window and reloading the plugin dispose of it.
 */
export function guard(
  enrol: Enrol,
  core: { readonly active: boolean; onChange(listener: () => void): () => void },
  route: () => { kind: string; settingsPage?: string },
  timers: CallHost["timers"],
) {
  const calls = core.onChange(() => {
    if (core.active) enrol.cancel()
  })
  const stop = timers.every(LOOKING, () => {
    if (!onPage(route())) enrol.cancel()
  })
  return () => {
    calls()
    stop()
  }
}

/**
 * The microphone shortcut. A tap mutes or unmutes; held, it gives the opposite of what the
 * microphone was for as long as it is held. The press changes over at once, so that nothing
 * said as the key goes down is lost. A tap leaves a reading alone; a press from muted that has
 * become a hold, by lasting or by speech heard, stops it. A press whose release
 * cannot be counted on ends muted, whatever it began from. A press that is given up with its
 * call ends as it was before.
 */
import type { Timers } from "./timers"

export const MIC_KEY = {
  /** Let go within this many milliseconds, it was a tap. */
  tap: 300,
  /** Held this long it is let go of, whatever became of the release. */
  longest: 60_000,
  /** The microphone's level from which it is speech, and how many reports of it in a row. A click is one. */
  speech: 0.35,
  heard: 2,
  /** The same while the call is heard from the speaker: what is left of it in the microphone is not the user. */
  over: { speech: 0.55, heard: 3 },
}

export interface MicKeyHost {
  timers: Timers
  muted(): boolean
  mute(muted: boolean): void
  /**
   * The microphone is held open, or no longer is: what is said meanwhile is one message. `tap`:
   * it was only a tap, which lets go of nothing that is to be sent.
   */
  open(open: boolean, tap?: boolean): void
  /** The press that opened the microphone is a hold: what is being read stops. */
  hold(): void
  /** The call is being heard from the speaker. */
  sounding(): boolean
}

interface Press {
  muted: boolean
  held: boolean
  /** Reports of speech in a row. */
  loud: number
  cancel: (() => void)[]
}

export class MicKey {
  private press: Press | undefined

  /** A press was given up while the key may still be down: it is not pressed again until seen up. */
  private waiting = false

  private readonly host: MicKeyHost

  constructor(host: MicKeyHost) {
    this.host = host
  }

  /** The release of a press that was given up has not been seen yet. */
  get awaiting() {
    return this.waiting
  }

  /** The key went down. False when it already is: a key that is held repeats. */
  down() {
    if (this.press || this.waiting) return false
    const muted = this.host.muted()
    const press: Press = { muted, held: false, loud: 0, cancel: [] }
    this.press = press
    this.host.mute(!muted)
    if (muted) this.host.open(true)
    press.cancel.push(
      this.host.timers.after(MIC_KEY.tap, () => this.held(press)),
      this.host.timers.after(MIC_KEY.longest, () => this.lost()),
    )
    return true
  }

  /** What the microphone hears, 0 to 1. */
  level(mic: number) {
    const press = this.press
    if (!press?.muted || press.held) return
    const bar = this.host.sounding() ? MIC_KEY.over : MIC_KEY
    press.loud = mic >= bar.speech ? press.loud + 1 : 0
    if (press.loud >= bar.heard) this.held(press)
  }

  /** The key was let go. */
  up() {
    this.waiting = false
    const press = this.take()
    if (!press) return
    if (press.held) this.host.mute(press.muted)
    this.close(press)
  }

  /** Nobody is to count on the release: the microphone is muted, and only the user opens it. */
  lost() {
    const press = this.take()
    if (!press) return
    this.waiting = true
    this.host.mute(true)
    this.close(press)
  }

  /** The call, or its helper, is going: the microphone is as it was before the press. */
  end() {
    const press = this.take()
    if (!press) return
    this.waiting = true
    this.host.mute(press.muted)
    if (press.muted) this.host.open(false, true)
  }

  /** The microphone was set some other way: the press decides nothing more. */
  drop() {
    this.waiting = false
    const press = this.take()
    if (press) this.close(press)
  }

  private held(press: Press) {
    if (press.held) return
    press.held = true
    if (press.muted) this.host.hold()
  }

  private close(press: Press) {
    if (!press.muted) return
    if (press.held) this.host.open(false)
    else this.host.open(false, true)
  }

  private take() {
    const press = this.press
    this.press = undefined
    for (const cancel of press?.cancel ?? []) cancel()
    return press
  }
}

/**
 * Whether the space bar, pressed outside the strip, is the call's. Only on the pages that draw
 * the call: on any other, the microphone would open with nothing to show it.
 */
export function spaceTalks(now: { talking: boolean; route: string; typing: boolean; dialog: boolean }) {
  return now.talking && (now.route === "session" || now.route === "draft") && !now.typing && !now.dialog
}

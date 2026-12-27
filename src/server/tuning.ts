/**
 * How the user wants a call to go, besides the voice: what it starts with and what they change
 * while it runs. A change goes to the connection at once, and every later connection of the
 * call is made with the values as they are then.
 */
import type { CallSettings } from "../shared/rpc"
import type { Upstream } from "./realtime"

const UNSET: CallSettings = { speed: 1, language: "auto", polish: false }

export class Tuning {
  private current: CallSettings
  private dialled: CallSettings
  /** The connection was given a language. Nothing shows that leaving it out again takes it back. */
  private hinted = false
  private up: Upstream | undefined

  constructor(start: CallSettings = UNSET) {
    this.current = start
    this.dialled = start
  }

  /** What a connection that is about to be made is configured with. */
  dial() {
    this.dialled = this.current
    this.hinted = this.current.language !== "auto"
    return { speed: this.current.speed, language: this.current.language }
  }

  /** Whether messages are to be tidied, as of now. */
  get polish() {
    return this.current.polish
  }

  /** The connection made with the last `dial`; it is given what changed while it was being made. */
  attach(up: Upstream) {
    this.up = up
    if (this.current !== this.dialled) this.send()
  }

  /** False when a change to the connection is not in effect on this call. */
  change({ speed, language, polish, hold }: Partial<CallSettings>) {
    this.current = {
      hold: hold ?? this.current.hold,
      speed: speed ?? this.current.speed,
      language: language ?? this.current.language,
      polish: polish ?? this.current.polish,
    }
    if (speed !== undefined || language !== undefined) this.send()
    if (this.up?.local) return true
    return !(language === "auto" && this.hinted)
  }

  private send() {
    const { speed, language } = this.current
    this.hinted ||= language !== "auto"
    this.up?.tune({ speed, language })
  }
}

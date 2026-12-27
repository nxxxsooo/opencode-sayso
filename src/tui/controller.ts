import type { Plugin } from "@opencode/plugin/tui"

import { CallCore, type Location, type ServerEvent } from "../../gui/call/core"
import { english } from "../../gui/call/messages"
import { SaySo } from "../shared/rpc"
import { HelperProcess, findHelper, timers } from "./helper"
import { syncCallModel, type CallModel } from "./model"

export { describeError, type CallState as VoiceState, type Entry } from "../../gui/call/core"

type Context = Plugin.Context

const EVENTS = ["state", "notice", "link", "transcript", "task", "activity", "draft", "control"] as const

/**
 * The terminal's side of a voice call: the shared call logic, reaching the server plugin
 * through OpenCode's client and running the audio helper as a child of this process.
 */
export class VoiceController {
  private readonly core: CallCore

  constructor(
    private readonly context: Context,
    options: { voice?: string; duck?: boolean },
  ) {
    const rpc = () => context.client.rpc(SaySo)
    // Developer overrides for headless testing: a WAV file as the microphone, and
    // "none" or a WAV path as the speaker.
    const inputFile = process.env.OPENCODE_SAYSO_INPUT_FILE
    const output = process.env.OPENCODE_SAYSO_OUTPUT
    this.voice = options.voice
    this.core = new CallCore({
      rpc: {
        start: (input, location) => rpc().start(input, { location }),
        stop: (callID, location, finish) => rpc().stop({ callID, ...(finish ? { finish } : {}) }, { location }),
        alive: (callID, location) => rpc().alive({ callID }, { location }),
        say: (callID, text, location) => rpc().say({ callID, text }, { location }),
        screen: (callID, screen, location) => rpc().screen({ callID, ...screen }, { location }),
        draft: (callID, action, id, location) => rpc().draft({ callID, action, id }, { location }),
        hold: (callID, open, location, tap, stops) =>
          rpc().hold({ callID, open, ...(tap ? { tap } : {}), ...(stops ? { stops } : {}) }, { location }),
        mute: (callID, muted, location) => rpc().mute({ callID, muted }, { location }),
        listen: (handler) => {
          const events = rpc().events
          const stops = EVENTS.map((name) =>
            events.on(name, (event) => handler({ name, ...event.data } as ServerEvent)),
          )
          return () => stops.forEach((stop) => stop())
        },
      },
      helper: (callbacks) => new HelperProcess(findHelper(), callbacks),
      text: english,
      toast: (message, kind) =>
        context.ui.toast.show({
          title: "Say So",
          message,
          variant: kind === "ended" ? "info" : "error",
          duration: kind === "ended" ? 4000 : 8000,
        }),
      timers,
      audio: {
        input: inputFile ? { file: inputFile } : undefined,
        output: output ? (output === "none" ? "none" : { file: output }) : undefined,
        duck: options.duck,
      },
      shortcut: () => context.keymap.shortcuts("sayso.toggle")[0],
    })
  }

  private readonly voice: string | undefined

  get state() {
    return this.core.state
  }

  get active() {
    return this.core.active
  }

  /** Whether this session is the one in the current call. */
  owns(sessionID: string | undefined) {
    return this.core.owns(sessionID)
  }

  /**
   * Whether the call shows above this session's prompt: its own session, or in a direct call
   * any session, since what is said goes to the one on screen.
   */
  shows(sessionID: string | undefined) {
    return this.core.state.mode === "direct" ? !!sessionID && this.core.active : this.core.owns(sessionID)
  }

  onChange(listener: () => void) {
    return this.core.onChange(listener)
  }

  start(sessionID: string, model: CallModel | undefined, voice?: string, fresh = false) {
    const session = this.context.data.session.get(sessionID) as { location?: Location } | undefined
    const location = session?.location ?? this.context.location ?? this.context.data.location.default()
    return this.core.start({
      sessionID,
      location,
      voice: voice ?? this.voice,
      fresh,
      prepare: () => syncCallModel(this.context, sessionID, model),
    })
  }

  hangUp() {
    return this.core.hangUp()
  }

  stop(failure?: string) {
    return this.core.stop(failure)
  }

  toggleMute() {
    this.core.toggleMute()
  }

  say(text: string) {
    return this.core.say(text)
  }

  /** The session the terminal shows now, if any. */
  screen(sessionID: string | undefined) {
    this.core.screen({ sessionID })
  }

  /** Sends what the user said on a direct call now, or drops it. */
  draft(action: "send" | "discard") {
    return this.core.draft(action)
  }

  dispose() {
    return this.core.dispose()
  }
}

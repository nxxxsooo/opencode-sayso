/**
 * The terminal as a host of the shared call logic: the server is reached through OpenCode's
 * client, and the audio helper runs as a child of this process.
 */
import type { Plugin } from "@opencode/plugin/tui"

import { CallCore, describeError, type Location, type ServerEvent } from "../../gui/call/core"
import { english } from "../../gui/call/messages"
import { SaySo } from "../shared/rpc"
import { findHelper, HelperProcess, timers } from "./helper"
import { syncCallModel, type CallModel } from "./model"

export { describeError }

const EVENTS = ["state", "notice", "link", "transcript", "task", "activity", "draft", "control"] as const

/** For headless testing: a WAV file as the microphone, and "none" or a WAV file as the speaker. */
function testAudio() {
  const { OPENCODE_SAYSO_INPUT_FILE: input, OPENCODE_SAYSO_OUTPUT: output } = process.env
  return {
    input: input ? { file: input } : undefined,
    output: output === "none" ? output : output ? { file: output } : undefined,
  }
}

export class VoiceController {
  private readonly call: CallCore

  constructor(
    private readonly context: Plugin.Context,
    private readonly options: { voice?: string },
  ) {
    const rpc = () => context.client.rpc(SaySo)
    this.call = new CallCore({
      rpc: {
        start: (input, location) => rpc().start(input, { location }),
        stop: (callID, location, finish) => rpc().stop({ callID, ...(finish && { finish }) }, { location }),
        alive: (callID, location) => rpc().alive({ callID }, { location }),
        screen: (callID, screen, location) => rpc().screen({ callID, ...screen }, { location }),
        draft: (callID, action, id, location) => rpc().draft({ callID, action, id }, { location }),
        hold: (callID, open, location, tap, stops) =>
          rpc().hold({ callID, open, ...(tap && { tap }), ...(stops && { stops }) }, { location }),
        mute: (callID, muted, location) => rpc().mute({ callID, muted }, { location }),
        listen(handler) {
          const { events } = rpc()
          const off = EVENTS.map((name) => events.on(name, ({ data }) => handler({ name, ...data } as ServerEvent)))
          return () => {
            for (const each of off) each()
          }
        },
      },
      helper: (listener) => new HelperProcess(findHelper(), listener),
      text: english,
      toast: (message, kind) =>
        context.ui.toast.show({
          title: "Say So",
          message,
          ...(kind === "ended" ? { variant: "info", duration: 4000 } : { variant: "error", duration: 8000 }),
        }),
      timers,
      audio: testAudio(),
      shortcut: () => context.keymap.shortcuts("sayso.toggle")[0],
    })
  }

  get state() {
    return this.call.state
  }

  get active() {
    return this.call.active
  }

  /** What is said goes to whatever session is on screen, so the call shows over any of them. */
  shows(sessionID: string | undefined) {
    return !!sessionID && this.call.active
  }

  /** Whether this session's call ended in a failure that is still to be read. */
  failed(sessionID: string | undefined) {
    return this.state.phase === "error" && !!sessionID && this.state.sessionID === sessionID
  }

  onChange(listener: () => void) {
    return this.call.onChange(listener)
  }

  start(sessionID: string, model: CallModel | undefined, voice = this.options.voice) {
    const location = this.locationOf(sessionID)
    return this.call.start({
      sessionID,
      location,
      voice,
      prepare: () => syncCallModel(this.context, sessionID, model),
    })
  }

  /** The session's own, or else the terminal's. */
  private locationOf(sessionID: string) {
    const { data, location } = this.context
    const known = data.session.get(sessionID) as { location?: Location } | undefined
    return known?.location ?? location ?? data.location.default()
  }

  hangUp() {
    return this.call.hangUp()
  }

  stop() {
    return this.call.stop()
  }

  toggleMute() {
    this.call.toggleMute()
  }

  /** Pauses the reading or goes on with it, or moves to another of its sections. */
  control(move: "toggle" | "previous" | "next") {
    this.call.control(move)
  }

  /** The session the terminal shows now, if any. */
  screen(sessionID: string | undefined) {
    this.call.screen({ sessionID })
  }

  /** Sends what the user said now, or drops it. */
  draft(action: "send" | "discard") {
    return this.call.draft(action)
  }

  dispose() {
    return this.call.dispose()
  }
}

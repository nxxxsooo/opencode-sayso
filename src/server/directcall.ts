/**
 * A call: the audio link to the helper, the connection to Grok that listens
 * and reads aloud, and `Direct` between them and the sessions. The connection can drop and be
 * made again a limited number of times; the call, its audio link and what is waiting to be
 * said stay. What is spoken into the microphone meanwhile is not taken down, and the user is
 * told to say it again.
 */
import type { Plugin } from "@opencode/plugin"
import type { z } from "zod"

import type { SaySo, FollowUp, NewPage } from "../shared/rpc"
import { systemClock } from "./clock"
import { Direct, type Screen } from "./direct"
import { LIMITS } from "./limits"
import type { CallLog } from "./log"
import { defined } from "./payload"
import type { Polisher } from "./polish"
import type { Move } from "./position"
import { ConnectError } from "./realtime"
import type { GrokEvent, Upstream } from "./realtime"
import { startRelay } from "./relay"
import { Tape } from "./tape"
import { Unheard, isLoud } from "./unheard"
import { Wire, type Speaker } from "./wire"

/**
 * All Grok is told. Its model cannot be switched off, so it is told to keep
 * out; whatever it starts to say regardless is stopped and never played.
 */
export const DIRECT_INSTRUCTIONS =
  "You are a transcription and read-aloud line, not a participant. Never answer, comment on or act on what you hear: stay silent. A text given to you to say is said exactly as written."

/** How long the call's own voice is taken to sound after the last of it was sent to the helper, in milliseconds. */
const OWN_TAIL = 250

/**
 * A change of engine is made between two things the user says: after this much quiet at the
 * microphone. What is being read is waited for, but no longer than `patience`. In milliseconds.
 */
export const SWITCH = { still: 500, patience: 10_000, look: 100 }

type Events = { [Name in keyof typeof SaySo.events]: z.infer<(typeof SaySo.events)[Name]["schema"]> }
export type Emit = <Name extends keyof Events>(name: Name, data: Events[Name]) => void

export interface DirectCall {
  callID: string
  sessionID?: string
  seenAt: number
  end(reason?: string, failed?: boolean, code?: string, detail?: string): void
  /**
   * Hangs up as the user does: what is being read is read to the end of its passage, with no
   * microphone and, once its sound is here, no connection. False, with the call over, where
   * there is nothing to read.
   */
  hangUp(reason?: string, code?: string): boolean
  /** It was hung up and is only finishing a reading. */
  readonly winding: boolean
  screen(screen: Screen & { followUp?: FollowUp }): void
  act(action: "send" | "discard" | "keep", id: string): boolean | void
  keyed(open: boolean, tap?: boolean, stops?: boolean): void
  muted(muted: boolean): void
  wait(hold: number): void
  replay(
    sessionID: string,
    messageID: string,
    pieces: readonly string[],
    at?: { sections?: readonly number[]; from?: number; readID?: string },
  ): void
  control(readID: string, move: Move): boolean
  stopReading(): void
  preview(voice: string, text: string, readID: string): boolean
  stopPreview(readID?: string): void
  /** Aborted when the call ends. */
  ended: AbortSignal
  /**
   * Goes over to another connection, when the user is not saying anything. `taken` is called as
   * it takes the call. False, with the connection closed, when it did not.
   */
  move(up: Upstream, superseded: AbortSignal, taken: () => void): Promise<boolean>
  /** Makes the connection again where a move that was taken back left the call with none. */
  restore(): void
}

export function openDirect(input: {
  ctx: Plugin.Context
  callID: string
  /** What is on screen as the call starts: a session, or a new session's page. */
  sessionID?: string
  page?: NewPage
  /** The connection the call starts with. */
  first: Upstream
  /** Makes the connection again: the same one, or the next engine where that one has nothing left. */
  redial(cancel: AbortSignal): Promise<Upstream>
  /** Takes every key out of a message. */
  scrub(message: string): string
  /** With only the user's voice taken, permissions are decided on screen. */
  screenOnly?: () => boolean
  voiceChanges?: () => number
  hold: number
  /** From what level sound from the microphone counts as speech. */
  level: number
  polish: Polisher
  emit: Emit
  log?: CallLog
  /** Whether this call is still the one the plugin holds, and how it is let go. */
  holds(call: DirectCall): boolean
  release(call: DirectCall): void
}): { call: DirectCall; relay: { url: string; token: string } } {
  const { callID, emit, log } = input
  /** Events from Grok by type: the log has one line for the first of each repeated kind. */
  const counts: Record<string, number> = {}
  const logged = new Set<string>()
  let grok: Upstream | undefined
  let wire: Wire | undefined
  /** The mouth of the connection that dropped: what had arrived of a passage may still be playing from it. */
  let left: Wire | undefined
  /** Words were lost, which the strip has yet to be told. */
  let missedUntold = false
  /** The audio helper is connected. */
  let helper = false
  /** How long the helper took to start, for the log: to its link, then to the first of the microphone. */
  const opened = Date.now()
  let linked: number | undefined
  let hearing = false
  // Grok places speech by its position in the microphone audio this connection was sent. The
  // last of that audio is kept, to be sent again when Grok throws speech away.
  let microphone = new Tape(Date.now, input.level)
  /** Microphone audio sent over connections that have since dropped. */
  let microphoneMs = 0
  let reconnects = 0
  /** Listens for the user while nobody else does. */
  let unheard = new Unheard(input.level)
  /** The entry of the engine the call last had. */
  let engine = input.first.engine
  /** Stops a connection that is still being made when the call ends. */
  const hangup = new AbortController()
  // What one connection left playing, the next speaks after.
  const speaker: Speaker = { playEnd: 0 }
  /** When the microphone last had sound that was not the call's own. */
  let heardAt = 0
  /** How often the call has gone over to another engine. */
  let moves = 0
  /** The voice the call has, or last had, is the local one. */
  let local = !!input.first.local
  /** A move was taken back after the old connection had been closed. */
  let stranded = false
  /** Hung up, with a passage still to be heard. */
  let winding: { reason?: string; code?: string; timer?: ReturnType<typeof setTimeout> } | undefined

  const notify = (message: string, code?: string) => {
    log?.write({ type: "error", message })
    emit("notice", { callID, message, ...(code ? { code } : {}) })
  }
  const end = (reason?: string, failed = false, code?: string, detail?: string) => {
    if (!input.holds(call)) return
    input.release(call)
    clearTimeout(winding?.timer)
    hangup.abort()
    log?.write({
      type: "end",
      reason,
      failed,
      microphoneMs: Math.round(microphoneMs + microphone.length),
      reconnects,
      events: counts,
    })
    direct.close()
    wire?.close()
    grok?.close()
    relay.close()
    emit(
      "state",
      defined({ callID, state: failed ? ("error" as const) : ("closed" as const), message: reason, code, detail }),
    )
  }
  /** The passage has been read: the call ends as the last of it leaves the speaker. */
  const read = () => {
    // The helper and the speaker are still holding some when the last is due to have sounded.
    const sounding = Math.max(0, speaker.playEnd + OWN_TAIL - Date.now())
    winding!.timer = setTimeout(() => end(winding!.reason, false, winding!.code), sounding)
  }
  /** A connection to Grok is not held open for sound that is already here. */
  const release = () => {
    if (!grok || grok.local || !direct.lastPiece || !wire?.complete) return
    const up = grok
    grok = undefined
    wire.close()
    up.close()
  }
  const hangUp = (reason?: string, code?: string) => {
    if (!input.holds(call)) return false
    if (winding) return true
    winding = { reason, code }
    if (!wire || !direct.wind(read)) {
      end(reason, false, code)
      return false
    }
    log?.write({ type: "winding" })
    emit("state", { callID, state: "reading" })
    release()
    return true
  }
  const relay = startRelay({
    audio: (pcm) => {
      if (!hearing) {
        hearing = true
        log?.write({ type: "first-audio", milliseconds: Date.now() - (linked ?? opened) })
      }
      // The microphone is closed; what was still on its way is nobody's.
      if (winding) return
      // Nobody is listening while the connection is being made again.
      if (!grok) {
        unheard.add(pcm)
        // What had arrived of a passage is still playing. They make a sound over it: it stops,
        // as it would if Grok heard them. In doubt it stops, so a cough is enough.
        if (!unheard.sounded || speaker.playEnd <= Date.now()) return
        log?.write({ type: "spoken-over", while: "reconnecting" })
        left?.hush()
        left = undefined
        return
      }
      // What the microphone picks up of the call's own voice is not the user speaking.
      const now = Date.now()
      microphone.add(pcm, speaker.playEnd > now)
      if (speaker.playEnd + OWN_TAIL <= now && isLoud(pcm, input.level)) heardAt = now
      grok.audio(pcm, speaker.playEnd + OWN_TAIL > now)
      wire?.tick()
    },
    microphone: () => {
      log?.write({ type: "microphone" })
      grok?.switched?.()
    },
    closed: (reason, code) => end(reason, true, code),
    dropped: () => notify("Some speech was dropped because the audio helper fell behind"),
    open: () => {
      linked = Date.now()
      log?.write({ type: "linked", milliseconds: linked - opened })
      helper = true
      if (wire) direct.attach(wire)
    },
  })
  const direct = new Direct(
    input.ctx,
    {
      draft: (draft) => emit("draft", { callID, ...draft }),
      task: (taskID, text, status, detail) => emit("task", defined({ callID, taskID, text, status, detail })),
      activity: (busy, label) => emit("activity", defined({ callID, busy, label })),
      read: (text, final) => emit("transcript", { callID, role: "assistant", text, final }),
      control: (action) => emit("control", { callID, action }),
      replaying: (messageID) => emit("replaying", defined({ callID, messageID })),
      controls: (reading) => emit("controls", { callID, ...reading }),
      previewed: (readID, state) => emit("reading", { readID, state }),
      opened: (sessionID, page) => emit("opened", { callID, sessionID, page }),
      notice: notify,
      end: (reason, code, failed) => void (code === "voice" ? hangUp(reason, code) : end(reason, failed, code)),
    },
    { hold: input.hold, polish: input.polish, screenOnly: input.screenOnly, voiceChanges: input.voiceChanges },
    systemClock,
    log,
  )
  const call: DirectCall = {
    callID,
    sessionID: input.sessionID,
    seenAt: Date.now(),
    end,
    hangUp,
    get winding() {
      return !!winding
    },
    screen: ({ followUp, ...screen }) => {
      log?.write({ type: "screen", ...screen, followUp })
      if (followUp) direct.follow(followUp)
      direct.screen(screen)
    },
    act: (action, id) => direct.act(action, id),
    wait: (hold) => direct.wait(hold),
    keyed: (open, tap, stops) => {
      log?.write({ type: "keyed", open, ...(tap ? { tap } : {}), ...(stops ? { stops } : {}) })
      direct.keyed(open, tap, stops)
    },
    muted: (muted) => {
      log?.write({ type: "muted", muted })
      direct.muted(muted)
    },
    replay: (sessionID, messageID, pieces, at) => direct.replay(sessionID, messageID, pieces, at),
    control: (readID, move) => direct.control(readID, move),
    stopReading: () => direct.stopReading(),
    // Grok's own connection cannot speak in a voice of this computer.
    preview: (voice, text, readID) => {
      if (winding || !wire || !grok?.local) return false
      direct.preview(voice, text, readID)
      return true
    },
    stopPreview: (readID) => direct.stopPreview(readID),
    ended: hangup.signal,
    // A move that was taken back as it was made left the call with no connection.
    restore: () => {
      if (!stranded || !input.holds(call)) return
      stranded = false
      void redial("The change of engine was taken back")
    },
    move: async (up, superseded, taken) => {
      const cancel = AbortSignal.any([superseded, hangup.signal])
      const since = Date.now()
      direct.holdOff(true)
      // One that is no longer wanted is hung up at once, not at the next look.
      const unwanted = () => up.close()
      cancel.addEventListener("abort", unwanted, { once: true })
      try {
        for (;;) {
          if (cancel.aborted || winding) return (up.close(), false)
          const now = Date.now()
          const late = now - since >= SWITCH.patience
          if (
            !grok?.busy?.() &&
            direct.between(!late) &&
            (late || (now - heardAt >= SWITCH.still && speaker.playEnd <= now))
          )
            break
          // oxlint-disable-next-line no-await-in-loop -- looked again until there is a gap
          await new Promise((resolve) => setTimeout(resolve, SWITCH.look))
        }
        moves++
        const before = grok
        const mouth = wire
        grok = undefined
        wire = undefined
        left = undefined
        unheard = new Unheard(input.level)
        microphoneMs += Math.round(microphone.length)
        microphone = new Tape(Date.now, input.level)
        direct.dropped()
        if (speaker.playEnd > Date.now()) mouth?.hush()
        mouth?.close()
        before?.close()
        // The call is on the other engine from here: taken back, that is what it is taken back from.
        taken()
        // What was being said is told as broken off before the next voice begins.
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (!input.holds(call) || cancel.aborted) {
          stranded = true
          return (up.close(), false)
        }
        const missed = connect(up, true)
        // It may have closed already, and then it is being made again.
        if ((grok as Upstream | undefined) !== up) return true
        local = !!up.local
        direct.reask()
        const took = { engine: up.local ? ("local" as const) : ("cloud" as const), switched: false, voice: up.voice }
        emit("link", { callID, state: "restored", ...took, ...(missed ? { missed: true } : {}) })
        for (const each of up.told ?? []) notify(each.message, each.code)
        return true
      } finally {
        cancel.removeEventListener("abort", unwanted)
        direct.holdOff(false)
      }
    },
  }
  // The call starts from what was on screen.
  direct.screen(defined({ sessionID: input.sessionID, page: input.page }))

  const record = (event: GrokEvent) => {
    const name = event.kind === "other" ? event.type : event.kind
    counts[name] = (counts[name] ?? 0) + 1
    // One line per event, but only the first of each stream of audio or text.
    const stream = event.kind === "audio" || event.kind === "assistant-delta" || event.kind === "user-partial"
    const once = stream ? `${event.kind}:${event.itemID}` : event.kind === "other" ? event.type : undefined
    if (!once) log?.write({ type: "event", ...event })
    else if (!logged.has(once)) log?.write({ type: "event", name: once })
    if (once) logged.add(once)
  }

  /** Puts a connection to Grok into the call as its ears and its mouth. */
  const connect = (up: Upstream, again: boolean) => {
    const tape = new Tape(Date.now, input.level)
    const next = new Wire(
      {
        send: (message) => {
          log?.write({ type: "send", message })
          up.send(message)
        },
        play: (pcm) => relay.send(pcm),
        clear: () => {
          log?.write({ type: "clear" })
          relay.clear()
        },
        micTime: (position) => {
          const began = tape.at(position)
          log?.write({ type: "speech", position, began: began === undefined ? undefined : new Date(began) })
          return began
        },
        tape,
        // The local voice throws no speech away, so nothing is listened for or sent twice. Nor
        // does Grok where the turns are ended on this side: it starts no answer of its own.
        ...(up.local ? { local: true } : up.gated ? {} : { again: (pcm: Uint8Array) => up.audio(pcm) }),
        ...(up.busy ? { busy: () => up.busy!() } : {}),
        ...(up.cut ? { cut: () => up.cut!() } : {}),
        log: (entry) => log?.write(entry),
        arrived: release,
        error: notify,
      },
      direct,
      speaker,
    )
    stranded = false
    grok = up
    wire = next
    microphone = tape
    // What is still coming from the speaker may reach this one's ears through the microphone.
    for (const sound of speaker.sounding ?? []) if (sound.end + OWN_TAIL > Date.now()) up.recall?.(sound.text)
    const told = again && direct.resumed(unheard.spoke, up.engine !== engine)
    engine = up.engine
    up.listen({
      event: (event) => {
        record(event)
        next.handle(event)
      },
      closed: (reason) => {
        if (grok === up) dropped(reason)
      },
    })
    // It may have closed already, and then it is no longer the call's: nothing is given to it.
    if (grok !== up) return told
    left = undefined
    // Nothing is read before there is a speaker to hear it from.
    if (helper) direct.attach(next)
    return told
  }

  const dropped = (reason: string) => {
    if (!input.holds(call)) return
    // What had arrived is played, and nothing is made again for the rest.
    if (winding) {
      grok = undefined
      wire?.close()
      return
    }
    if (reconnects >= LIMITS.reconnects)
      return end(`The connection to Grok dropped: ${reason}`, true, "dropped", reason)
    reconnects++
    log?.write({
      type: "dropped",
      reason,
      reconnect: reconnects,
      playing: Math.max(0, Math.round(speaker.playEnd - Date.now())),
    })
    // What had arrived goes on playing; a text that had not all arrived is said again.
    direct.dropped()
    wire?.close()
    // One that closed before it had said anything leaves what still sounds to the one before.
    left ??= wire
    wire = undefined
    grok = undefined
    unheard = new Unheard(input.level)
    microphoneMs += Math.round(microphone.length)
    microphone = new Tape(Date.now, input.level)
    emit("link", { callID, state: "reconnecting", detail: reason })
    void redial(reason)
  }
  const redial = async (reason: string) => {
    let up: Upstream
    // The user may change engines while this is under way, and then it is not wanted.
    const at = moves
    const failed = (cause: unknown, what: string) => {
      if (!input.holds(call) || moves !== at) return
      const why = input.scrub(cause instanceof Error ? cause.message : String(cause))
      log?.write({ type: "error", message: why })
      // Grok cannot take it and nothing could stand in: said by name, with only what the refusal told.
      if (cause instanceof ConnectError && cause.exhausted) {
        if (!cause.spent) return end(why, true, "noGrok")
        return cause.until ? end(why, true, "noQuotaUntil", String(cause.until)) : end(why, true, "noQuota")
      }
      const detail = `${reason}. ${what}: ${why}`
      end(`The connection to Grok dropped: ${detail}`, true, "dropped", detail)
    }
    try {
      // One attempt: a service that is down is not waited for.
      up = await input.redial(hangup.signal)
    } catch (cause) {
      return failed(cause, "Connecting again failed")
    }
    if (!input.holds(call) || moves !== at || winding) return up.close()
    log?.write({ type: "reconnected", reconnect: reconnects })
    missedUntold = connect(up, true) || missedUntold
    // It may have closed again already, and the next attempt be under way.
    if (grok !== up) return
    // The local voice asks what Grok could only say is waiting on screen.
    if (up.local && !local) direct.reask()
    local = !!up.local
    const took = up.local ? { engine: "local" as const, switched: true, voice: up.voice } : {}
    emit("link", { callID, state: "restored", ...took, ...(missedUntold ? { missed: true } : {}) })
    missedUntold = false
    for (const each of up.told ?? []) notify(each.message, each.code)
  }

  connect(input.first, false)
  return { call, relay: { url: relay.url, token: relay.token } }
}

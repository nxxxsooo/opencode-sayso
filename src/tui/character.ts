/**
 * What the Say So character is doing for a call, as plain data. Which of the desktop strip's
 * figures a state gets is the desktop's decision (`stripView`, `poseOf`); the terminal only
 * tells apart a few states more, which the strip says in words.
 */
import { stageOf, type CallState } from "../../gui/call/core"
import { poseOf } from "../../gui/ui/buddy"
import { stripView } from "../../gui/ui/model"

export type Mood =
  | "connecting"
  | "asking"
  | "listening"
  | "hearing"
  | "sending"
  | "working"
  | "reading"
  | "muted"
  | "ending"
  | "error"

/** Everything a picture depends on: two equal frames are drawn the same. */
export interface Frame {
  mood: Mood
  /** How loud what is heard or read is, 0 to LEVELS. */
  level: number
  /** The step of the mood's own motion. */
  beat: number
  blink: boolean
  dark: boolean
}

export const LEVELS = 6
/** The desktop character's rate: a picture changes at most this often. */
export const FPS = 12
/** A microphone level above this is taken as speech. */
export const SPEECH = 0.12
const BLINK_EVERY = 43
const BLINK = 2

export function moodOf(state: CallState, now: number): Mood | undefined {
  const view = stripView({
    state,
    stage: stageOf(state, now),
    sessionID: state.sessionID,
    sessionTitle: undefined,
    can: { ok: true },
    now,
    dismissed: false,
    t: (key) => key,
  })
  if (!view) return undefined
  if (view.indicator === "error") return "error"
  if (state.phase === "closing") return "ending"
  if (state.asking) return "asking"
  if (view.indicator === "busy") return "connecting"
  const pose = poseOf(view)
  if (pose === "read") return "reading"
  const draft = state.draft
  // Words that wait, to be sent or for a session to take them.
  if (draft && (draft.state === "holding" || draft.state === "parked" || draft.reason === "failed")) return "sending"
  if (view.muted) return "muted"
  if (draft?.state === "speaking" && draft.text) return "hearing"
  if (state.levels.sent > SPEECH) return "hearing"
  return pose === "work" ? "working" : "listening"
}

/** How many steps a mood's motion has, and how long each lasts in milliseconds. */
const MOTION: Partial<Record<Mood, readonly [steps: number, every: number]>> = {
  connecting: [5, 160],
  hearing: [8, 1000 / FPS],
  sending: [3, 250],
  working: [4, 900],
  reading: [7, 1000 / FPS],
}

/** `time` counts from the start of the call, `level` is the smoothed voice level from 0 to 1. */
export function frameOf(mood: Mood, time: number, level: number, dark: boolean): Frame {
  const [steps, every] = MOTION[mood] ?? [1, 1]
  const heard = mood === "hearing" || mood === "reading"
  // Perceptual curve: quiet speech should still move it.
  const loud = heard ? Math.min(1, Math.sqrt(Math.max(0, level)) * 1.1) : 0
  const open = mood === "listening" || mood === "working" || mood === "sending" || mood === "connecting"
  return {
    mood,
    level: Math.round(loud * LEVELS),
    beat: Math.floor(Math.max(0, time) / every) % steps,
    blink: open && Math.floor((Math.max(0, time) * FPS) / 1000) % BLINK_EVERY >= BLINK_EVERY - BLINK,
    dark,
  }
}

export const frameKey = (frame: Frame) => `${frame.mood}:${frame.level}:${frame.beat}:${+frame.blink}:${+frame.dark}`

/** How high the mouth's or the side's bar `index` of a frame stands, 0 to 1. */
export function reach(frame: Frame, weight: number, index: number) {
  return (frame.level / LEVELS) * weight * (0.82 + 0.18 * Math.sin(frame.beat * 0.9 + index * 1.7))
}

/** The character's two eyes as text, for where there is no room for a picture. */
export function faceOf(mood: Mood, time: number) {
  const step = frameOf(mood, time, 0, false).beat
  switch (mood) {
    case "connecting":
      return step % 2 ? " ·" : "· "
    case "asking":
      return "??"
    case "hearing":
      return "●●"
    case "sending":
      return "››"
    case "working":
      return step % 2 ? "˙˙" : "••"
    case "reading":
      return "^^"
    case "muted":
      return "--"
    case "ending":
      return "··"
    case "error":
      return "××"
    default:
      return "••"
  }
}

/** What a call is doing at a moment, told from its state alone. */
import type { CallState } from "./types"

export type Stage = "idle" | "connecting" | "listening" | "speaking" | "closing" | "error"

export const onLocal = (state: { engine?: CallState["engine"] }) => state.engine === "local"

/** Nobody is listening yet: the call is being connected, the first time or again. */
export const connecting = (state: Pick<CallState, "phase">) =>
  state.phase === "connecting" || state.phase === "reconnecting"

/** The call's sound is up: it is talking, or only reading after a hang-up. */
export const audible = (state: Pick<CallState, "phase">) => state.phase === "live" || state.phase === "reading"

/** While a reply is being played, the pauses between its words and sentences are part of it. */
export const SPEAKING_HOLD = 2_500
/** Once the reply is over, or was cut off, the last of its sound has this long to end. */
export const SPEAKING_TAIL = 350

/** How far back an open turn is looked for: tasks and notices are added while it goes on. */
export const OPEN_WITHIN = 6

/** Whether a reply is still open in the transcript. */
export function replying(state: CallState) {
  return state.entries.slice(-OPEN_WITHIN).some((entry) => entry.kind === "assistant" && !entry.final)
}

/**
 * Whether the voice is speaking: from the first sound of a reply to its end, not word by word.
 * The level alone drops in every pause, so the reply still open in the transcript, which the
 * server closes when it has been heard or cut off, says whether a pause is only a pause.
 */
export function speaking(state: CallState, now: number) {
  if (!audible(state) || state.spokeAt === undefined) return false
  return now - state.spokeAt <= (replying(state) ? SPEAKING_HOLD : SPEAKING_TAIL)
}

/** What the call is doing right now, in the words an interface shows. */
export function stageOf(state: CallState, now: number): Stage {
  switch (state.phase) {
    case "live":
    case "reading":
      return speaking(state, now) ? "speaking" : "listening"
    case "reconnecting":
      return "connecting"
    default:
      return state.phase
  }
}

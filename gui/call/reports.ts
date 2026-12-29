import { clockTime } from "./explain"
/** What the server tells of a running call that only changes what is shown. */
import { END_CODES, type MessageKey } from "./messages"
import type { Transcript } from "./transcript"
import type { CallHost, CallState, DropReason, ServerEvent } from "./types"
import type { Passing } from "./watch"

/** What is said of words that did not become a message, by the server's reason. */
const UNSENT: Record<Exclude<DropReason, "nothing">, MessageKey> = {
  voice: "unsentVoice",
  screen: "unsentScreen",
  withdrawn: "unsentWithdrawn",
  no_session: "unsentNoSession",
  remote: "unsentRemote",
  failed: "unsentFailed",
  permission: "unsentPermission",
  unheard: "unsentUnheard",
}
/** Reasons that are what the user wanted, or had to expect, and so are no error. */
const EXPECTED = new Set<DropReason>(["withdrawn", "voice", "screen"])

export interface Shown {
  host: CallHost
  state: CallState
  transcript: Transcript
  passing: Passing
  set(patch: Partial<CallState>): void
}

type Report = Extract<ServerEvent, { name: "notice" | "transcript" | "task" | "activity" | "draft" | "using" }>

/** Why a call that the server ended, ended: in the interface's words where it has them. */
export function endReason(host: CallHost, event: Extract<ServerEvent, { name: "state" }>) {
  const key = event.code ? END_CODES[event.code] : undefined
  if (!key) return event.message
  // The one that carries a time carries it as its detail.
  const time = event.code === "noQuotaUntil" ? clockTime(Number(event.detail)) : ""
  return host.text(key, { detail: event.detail ?? "", time })
}

/** Says what the server has to tell in the interface's words, on the strip for a while as well. */
export function tell(shown: Shown, code: MessageKey) {
  shown.transcript.notice(shown.host.text(code), "error")
  shown.passing.show("told", code)
}

function draft(shown: Shown, event: Extract<ServerEvent, { name: "draft" }>) {
  const { host, state, transcript } = shown
  const { id, state: stage, text, until, reason, detail, sessionID } = event
  if (stage !== "sent" && stage !== "dropped")
    return shown.set({ draft: { id, state: stage, text, until, ...(reason ? { reason, detail } : {}) } })
  // Word of an earlier message can come after a newer one has begun.
  if (state.draft?.id === id) shown.set({ draft: undefined })
  // A message that went shows as its task.
  if (stage === "sent") {
    if (sessionID) shown.set({ sent: { sessionID, at: host.timers.now() } })
    return
  }
  // Words that went nowhere are said to have.
  if (!reason || reason === "nothing") return
  if (reason === "voice") shown.set({ leftOut: { id, text, at: host.timers.now() } })
  transcript.notice(
    host.text(UNSENT[reason], { text, detail: detail ?? "" }),
    EXPECTED.has(reason) ? "info" : "error",
    reason === "voice" && state.callID ? { callID: state.callID, id } : undefined,
  )
}

function using(shown: Shown, event: Extract<ServerEvent, { name: "using" }>) {
  const { engine, voice, loading, loadingID, switching, toXai, moved, fallback } = event
  // Where the user has chosen an engine, nothing stands in for another any more.
  const stale = fallback?.list ?? (moved ? "engines" : undefined)
  const others = (shown.state.fallbacks ?? []).filter((each) => each.list !== stale)
  shown.set({
    using: {
      engine,
      voice,
      ...(loading ? { loading, loadingID } : {}),
      ...(switching ? { switching } : {}),
      ...(toXai ? { toXai: true } : {}),
    },
    fallbacks: fallback ? [...others, fallback] : others,
    ...(moved ? { note: undefined } : {}),
  })
  if (fallback) shown.passing.show("note", fallback)
}

export function report(shown: Shown, event: Report) {
  switch (event.name) {
    case "notice":
      if (event.code) return tell(shown, event.code as MessageKey)
      shown.transcript.notice(event.message, "error")
      return
    case "transcript":
      return shown.transcript.turn(event.role, event.text, event.final)
    case "task":
      return shown.transcript.task(event.taskID, event.text, event.status, event.detail)
    case "activity":
      return shown.set({ mainActivity: event.busy ? (event.label ?? "working") : undefined })
    case "draft":
      return draft(shown, event)
    case "using":
      return using(shown, event)
  }
}

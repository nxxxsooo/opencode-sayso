/**
 * What the terminal says of a call: the desktop app's own view of it and its English words, so
 * that both interfaces say the same.
 */
import { stageOf, type CallState } from "../../gui/call/core"
import english from "../../gui/locales/en.json"
import { stripView, type StripView, type Translate } from "../../gui/ui/model"

export const t: Translate = (key, variables) =>
  ((english as Record<string, string>)[key] ?? key).replace(/\{\{(\w+)\}\}/g, (all, name) =>
    String(variables?.[name] ?? all),
  )

export function viewOf(
  state: CallState,
  now: number,
  where: { sessionID?: string; sentTitle?: string } = {},
): StripView | null {
  return stripView({
    state,
    stage: stageOf(state, now),
    sessionID: where.sessionID ?? state.sessionID,
    sentTitle: where.sentTitle,
    sessionTitle: undefined,
    can: { ok: true },
    now,
    dismissed: false,
    t,
  })
}

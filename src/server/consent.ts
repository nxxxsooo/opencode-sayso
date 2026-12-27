/**
 * What may decide a permission request. Something said does only when it answers this question,
 * the question was played to its end, the speech is known to have begun after that, and both
 * were on the same connection. And the screen has to be the one it was asked on: once another
 * session, a new session's page or none has been there, the question is disarmed for good, even
 * if the user comes back. Anything else is left to the screen.
 */
import type { Screen } from "./direct"

/** What the user is looking at, as far as a question put to them goes. */
export const viewOf = (screen: Screen) =>
  `${screen.remote ? "remote " : ""}${screen.sessionID ?? (screen.page ? `page ${screen.page.id}` : "")}`

export interface Question {
  requestID: string
  /** When it was heard to its end, and on which connection. */
  heard?: { at: number; connection: number }
  /** When the screen first changed after the question was put. */
  left?: number
}

export interface Said {
  /** The question it was said to. */
  requestID: string
  /** When it began; unknown for words whose speech nobody heard begin. */
  began?: number
  connection: number
}

export function decides(question: Question | undefined, said: Said) {
  const heard = question?.heard
  if (!heard || said.requestID !== question.requestID || said.connection !== heard.connection) return false
  if (said.began === undefined || (question.left !== undefined && said.began >= question.left)) return false
  return said.began > heard.at
}

/**
 * Whether this much sound can have been the whole of the text, said faster than any voice
 * says it: a voice that made none, or a scrap of it, has asked nothing.
 */
export function audible(text: string, ms: number) {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0
  const words = text.match(/(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu)?.length ?? 0
  return ms > 0 && ms >= han * 90 + words * 120
}

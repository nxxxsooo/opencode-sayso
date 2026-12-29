/** Failures and refusals in words. */
import { HelperError } from "./helper"
import type { MessageKey, Variables } from "./messages"

const two = (value: number) => String(value).padStart(2, "0")

/**
 * A date and time of day. Written out by hand: the desktop app's runtime formats no dates of
 * its own, and gives a UTC timestamp instead.
 */
export function clockTime(milliseconds: number) {
  const at = new Date(milliseconds)
  return `${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** What the server says of a call that could not start for want of a voice service. */
export interface Unavailable {
  quota?: boolean
  unreachable?: boolean
  lack?: string
  keyless?: boolean
  until?: number
}

export function unavailableText(
  text: (key: MessageKey, variables?: Variables) => string,
  why: Unavailable | undefined,
) {
  if (why?.lack)
    return text(why.keyless ? "startLackingKeyless" : "startLacking", { why: text(`lack.${why.lack}` as MessageKey) })
  if (why?.unreachable) return text("startNoGrok")
  if (!why?.quota) return text("startUnavailable")
  return why.until ? text("startNoQuotaUntil", { time: clockTime(why.until) }) : text("startNoQuota")
}

/** The helper, the RPC and the network throw all sorts of things: the words in one of them. */
export function describeError(thrown: unknown): string {
  if (typeof thrown !== "object" || thrown === null) return String(thrown)
  if (thrown instanceof Error) return thrown.message
  const { message, data, error } = thrown as { message?: unknown; data?: { message?: unknown }; error?: unknown }
  const said = [message, data?.message].find((each): each is string => typeof each === "string")
  if (said !== undefined) return said
  if (error !== undefined && error !== thrown) return describeError(error)
  try {
    return JSON.stringify(thrown)
  } catch {
    // It holds itself.
    return String(thrown)
  }
}

/** A failure of starting or running the helper, in the interface's words where it has them. */
export function describeHelperError(text: (key: MessageKey) => string, error: unknown) {
  if (error instanceof HelperError && error.code === "helper-mismatch") return text("helperMismatch")
  return describeError(error)
}

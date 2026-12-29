/**
 * What a message spoken on a call looks like in the coding session.
 *
 * On screen it is the user's own words, as they were transcribed. The coding agent gets more
 * than the screen shows: how to answer someone who is listening rather than reading. That is
 * marked in the message's metadata and put into the request to the model by the `context` hook
 * (`expand`), so no client displays it.
 */

/** What the coding agent is told of a message from a call, beyond the message on screen. */
export interface Handoff {
  /** The message holds a tidied version of the words under them: whose model wrote it. */
  tidied?: "Claude" | "Grok"
  /** It reached the session in the middle of other work. */
  joined?: boolean
}

/** The mark that opens the passage of an answer that is meant to be read aloud. */
export const SPOKEN = "🔊"

/** What the model reads under the message. */
export function instructions(handoff: Handoff) {
  const parts = [
    "<voice_call>",
    "The message above was spoken by the user on a voice call and taken down by speech recognition as they said it, so a word may be misheard: read it for what they meant. They are listening, not reading.",
  ]
  if (handoff.tidied)
    parts.push(
      `Under their words is a tidied version of them, marked as ${handoff.tidied}'s. A separate ${handoff.tidied} model wrote it; the user did not say it: where the two differ, go by their own words.`,
    )
  parts.push(
    "",
    "How to answer this message:",
    "- Answer in the language the user spoke.",
    `- Begin with one paragraph that starts with ${SPOKEN} and is written to be read aloud: two to four plain sentences that give the answer or the result itself. No markdown, lists, code, file paths, URLs or identifiers in it. A voice reads this paragraph to the user word for word, and nothing else of your answer, so it has to make sense without anything else.`,
    "- It comes first in your answer, not in your work: when the request needs a tool, use it before you write that paragraph. Never say that something was done unless a tool of yours has done it.",
    "- After a blank line, add the detail that belongs on screen, in your usual form. Add nothing when the paragraph says it all.",
    `- Use ${SPOKEN} for that one paragraph only, in your final answer to a message from the call, and nowhere else.`,
  )
  if (handoff.joined)
    parts.push(
      "- It reached you in the middle of other work. Answer it now, then carry on with that work: it does not replace or cancel what you were doing unless the user's words say so.",
    )
  parts.push("</voice_call>")
  return parts.join("\n")
}

function handoffOf(metadata: unknown): Handoff | undefined {
  const held = metadata as Record<string, { call?: Partial<Handoff> & { direct?: boolean } } | undefined> | undefined
  const call = (held?.saySo ?? held?.openCodeLive)?.call
  if (call?.direct !== true) return undefined
  return {
    tidied: call.tidied === "Claude" || call.tidied === "Grok" ? call.tidied : undefined,
    joined: call.joined === true,
  }
}

interface RequestMessage {
  role?: unknown
  content?: unknown
  metadata?: unknown
}

/**
 * The `context` hook: gives the model, with each message that came from a call, what its
 * metadata holds. The stored message is not touched, so the screen goes on showing the words.
 */
export function expand(messages: unknown[]) {
  for (const [index, value] of messages.entries()) {
    const message = value as RequestMessage
    if (message?.role !== "user" || !Array.isArray(message.content)) continue
    const handoff = handoffOf(message.metadata)
    if (!handoff) continue
    messages[index] = {
      ...message,
      content: [...(message.content as unknown[]), { type: "text", text: instructions(handoff) }],
    }
  }
}

/**
 * What of an answer was written to be read aloud, if it marks anything: every paragraph that
 * opens with the mark, and all of a marked quotation. Only what a voice can say is kept of it.
 */
export function spokenPassage(text: string) {
  const marked: string[] = []
  let taking: "no" | "plain" | "quoted" = "no"
  let fence: string | undefined
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence || mark) {
      if (!fence) fence = mark
      else if (mark?.startsWith(fence)) fence = undefined
      taking = "no"
      continue
    }
    const bare = line.replace(/^[\s>]+/, "")
    const quote = /^\s*>/.test(line)
    if (taking === "no" && /^[\s>*_]*🔊/u.test(line)) taking = quote ? "quoted" : "plain"
    if (taking === "no") continue
    if (bare.trim()) marked.push(bare)
    else if (taking === "plain" || !quote) taking = "no"
  }
  const passage = marked
    .join(" ")
    .replace(/🔊\ufe0f?/gu, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
  return passage || undefined
}

/**
 * The first sentences of an answer that marks no passage, as a voice can say them: markdown,
 * code and tables taken out. As many as fit in `max` characters, and always at least one whole.
 */
export function opening(text: string, max: number) {
  const blocks = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // An item of a list ends where the next begins; a heading goes with what is under it.
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, "\n\n")
    .replace(/^\s{0,3}#{1,6}[ \t]+(.*)\n\s*/gm, "$1 ")
    .replace(/^\s{0,3}(?:#{1,6}|>)\s+/gm, "")
    .replace(/🔊\ufe0f?/gu, "")
    .replace(/[*_`~#]+/g, "")
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s+/g, " ").trim())
    .filter(Boolean)
  const plain = blocks.join(" ")
  if (plain.length <= max) return plain
  let kept = ""
  for (const sentence of blocks.flatMap((block) => block.split(/(?<=[。！？!?])(?![”’"」』）)])|(?<=\.)\s+/u))) {
    const next = kept ? `${kept}${/[。！？]$/u.test(kept) ? "" : " "}${sentence.trim()}` : sentence.trim()
    if (kept && next.length > max) break
    kept = next
  }
  return kept
}

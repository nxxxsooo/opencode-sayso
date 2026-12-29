/**
 * Reading an answer that is already in a session: its marked passage again, or all of it. The
 * server takes it from the session itself, so nothing but what the session wrote can be spoken
 * this way.
 */
import type { Plugin } from "@opencode/plugin"

import { spokenPassage } from "./handoff"
import { clip, pieces, prose } from "./prose"

interface Message {
  id?: string
  type?: string
  content?: readonly { type?: string; text?: string }[]
}

/** Where the app ends an answer and its play button: background results and the like stay in it. */
const ends = (message: Message) => message.type === "user" || message.type === "shell"

/** What was written between two tool calls, and the messages it is in. */
interface Passage {
  messages: Set<string>
  texts: string[]
}

/**
 * The answer this message is a step of, as passages. An answer that used tools is several
 * messages, known to the interface by the first. Only messages the session still has in its
 * context can be read: not those from before it was compacted.
 */
async function turnOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const messages = (await ctx.session.context({ sessionID: sessionID as never }).catch(() => [])) as readonly Message[]
  const at = messages.findIndex((message) => message.id === messageID && message.type === "assistant")
  if (at < 0) return { id: undefined, passages: [] }
  const before = messages.slice(0, at).findLastIndex(ends)
  const start = messages.findIndex((message, index) => index > before && message.type === "assistant")
  const passages: Passage[] = []
  let open: Passage | undefined
  for (const message of messages.slice(start)) {
    if (ends(message)) break
    // Anything that is not the answer's own, such as a background result, parts it too.
    if (message.type !== "assistant") open = undefined
    else
      for (const part of message.content ?? []) {
        if (part.type === "tool") open = undefined
        if (part.type !== "text" || !part.text) continue
        if (!open) passages.push((open = { messages: new Set(), texts: [] }))
        open.messages.add(message.id!)
        open.texts.push(part.text)
      }
  }
  return { id: messages[start]!.id, passages }
}

/** The passages with something a voice can say, which are the ones told apart. */
function sayable(passages: readonly Passage[]) {
  return passages
    .map((passage) => ({ ...passage, blocks: prose(passage.texts.join("\n\n")) }))
    .filter((passage) => passage.blocks.length)
}

/** How much of a passage names it in a menu, in characters. */
const NAMED = 40

/** What an answer can be read by: its passages' first words, and which hold this message's text. */
export async function passagesOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const turn = await turnOf(ctx, sessionID, messageID)
  const passages = sayable(turn.passages)
  return {
    turn: turn.id,
    passages: passages.map((passage) => clip(passage.blocks.join(" "), NAMED)),
    holding: passages.flatMap((passage, index) => (passage.messages.has(messageID) ? [index] : [])),
  }
}

/** What of an answer was written to be read aloud: of the last of its texts that marks anything. */
export async function passageOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const { passages } = await turnOf(ctx, sessionID, messageID)
  return passages
    .flatMap((passage) => passage.texts)
    .map(spokenPassage)
    .findLast((found) => found !== undefined)
}

/** All of an answer, or one of its passages, that a voice can say, in the pieces it is read in. */
export async function readingOf(ctx: Plugin.Context, sessionID: string, messageID: string, passage?: number) {
  const { passages } = await turnOf(ctx, sessionID, messageID)
  if (passage !== undefined) return pieces(sayable(passages)[passage]?.blocks ?? [])
  return pieces(prose(passages.flatMap((each) => each.texts).join("\n\n")))
}

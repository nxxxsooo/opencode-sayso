/**
 * Reading an answer that is already in a session: its marked passage again, or all of it. The
 * server takes it from the session itself, so nothing but what the session wrote can be spoken
 * this way.
 */
import type { Plugin } from "@opencode/plugin"

import { spokenPassage } from "./handoff"
import { pieces, prose } from "./prose"

interface Message {
  id?: string
  type?: string
  content?: readonly { type?: string; text?: string }[]
}

/**
 * The texts of the answer that begins with this message. An answer that used tools is several
 * messages, known to the interface by the first, so all up to the next thing the user said are
 * looked through. Only messages the session still has in its context can be read: not those
 * from before it was compacted.
 */
async function textsOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const messages = (await ctx.session.context({ sessionID: sessionID as never }).catch(() => [])) as readonly Message[]
  const start = messages.findIndex((message) => message.id === messageID && message.type === "assistant")
  if (start < 0) return []
  const texts: string[] = []
  for (const message of messages.slice(start)) {
    if (message.type === "user") break
    if (message.type !== "assistant") continue
    for (const part of message.content ?? []) if (part.type === "text" && part.text) texts.push(part.text)
  }
  return texts
}

/** What of an answer was written to be read aloud: of the last of its texts that marks anything. */
export async function passageOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const texts = await textsOf(ctx, sessionID, messageID)
  return texts.map(spokenPassage).findLast((found) => found !== undefined)
}

/** All of an answer that a voice can say, in the pieces it is read in. */
export async function readingOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const texts = await textsOf(ctx, sessionID, messageID)
  return pieces(prose(texts.join("\n\n")))
}

/**
 * Reading an answer that is already in a session: its marked passage again, all of it, or from
 * any place in it. The server takes it from the session itself and is told only where to read,
 * so nothing but what the session wrote can be spoken this way.
 */
import { createHash } from "node:crypto"

import type { Plugin } from "@opencode/plugin"

import { spokenPassage } from "./handoff"
import { defined } from "./payload"
import { blocks, clip, pieces, spoken, type Block } from "./prose"

interface Message {
  id?: string
  type?: string
  content?: readonly { type?: string; text?: string }[]
}

/** Where the app ends an answer and its play button: background results and the like stay in it. */
const ends = (message: Message) => message.type === "user" || message.type === "shell"

/** What was written between two tool calls, each text with the message it is in. */
type Passage = { message: string; text: string }[]

interface Answer {
  /** Its first message, by which the interface knows it. */
  id: string
  messages: Set<string>
  passages: Passage[]
}

/**
 * The session's answers, each as passages. An answer that used tools is several messages, known
 * to the interface by the first. Only messages the session still has in its context can be read:
 * not those from before it was compacted.
 */
async function answersIn(ctx: Plugin.Context, sessionID: string) {
  const messages = (await ctx.session.context({ sessionID: sessionID as never }).catch(() => [])) as readonly Message[]
  const answers: Answer[] = []
  let answer: Answer | undefined
  let open: Passage | undefined
  for (const message of messages) {
    if (ends(message)) answer = undefined
    // Anything that is not the answer's own, such as a background result, parts it too.
    if (message.type !== "assistant") {
      open = undefined
      continue
    }
    if (!answer) answers.push((answer = { id: message.id!, messages: new Set(), passages: [] }))
    answer.messages.add(message.id!)
    for (const part of message.content ?? []) {
      if (part.type === "tool") open = undefined
      if (part.type !== "text" || !part.text) continue
      if (!open) answer.passages.push((open = []))
      open.push({ message: message.id!, text: part.text })
    }
  }
  return answers
}

const answerOf = async (ctx: Plugin.Context, sessionID: string, messageID: string) =>
  (await answersIn(ctx, sessionID)).find((answer) => answer.messages.has(messageID))

/** A passage's blocks, its stretches counted from its first. */
interface Read {
  blocks: (Block & { message: string; at: number })[]
  units: number
}

/**
 * The passages with something a voice can say, which are the ones told apart. One with nothing,
 * such as code alone, goes with the next, or at the end with the last: copied, it has a place.
 */
function sayable(answer: Answer | undefined) {
  const found: Read[] = []
  let waiting: Omit<Read["blocks"][number], "at">[] = []
  const add = (read: Read, more: typeof waiting) => {
    for (const block of more) {
      read.blocks.push({ ...block, at: read.units })
      read.units += block.units.length
    }
  }
  for (const passage of answer?.passages ?? []) {
    waiting.push(
      ...passage.flatMap(({ message, text }) => blocks(text).map((block) => Object.assign(block, { message }))),
    )
    if (!waiting.some((block) => spoken(block.units))) continue
    const read: Read = { blocks: [], units: 0 }
    add(read, waiting)
    found.push(read)
    waiting = []
  }
  if (waiting.length) {
    if (!found.length) found.push({ blocks: [], units: 0 })
    add(found.at(-1)!, waiting)
  }
  return found
}

/** Changes with anything the answer says, so that a place in an older one is not read. */
const revisionOf = (passages: readonly Read[]) =>
  createHash("sha1")
    .update(JSON.stringify(passages.map((passage) => passage.blocks.map((block) => block.units))))
    .digest("hex")
    .slice(0, 16)

/** How much of a section names it in a menu, in characters. */
const NAMED = 40

/**
 * A passage's sections: those of its headings, and before the first of them its paragraphs, a
 * list or a table being one. `at` and `to` are its first and last stretch.
 */
function sectionsOf(passage: Read) {
  const found: { title: string; at: number; to: number }[] = []
  let headed = false
  let last: Block["kind"] | undefined
  for (const block of passage.blocks) {
    const title = spoken(block.units)
    if (!title) continue
    const goesOn =
      (last === "item" && (block.kind === "item" || block.indented)) || (last === "row" && block.kind === "row")
    if (block.kind === "heading" || (!headed && !goesOn))
      found.push({ title: clip(title, NAMED), at: block.at, to: passage.units - 1 })
    headed ||= block.kind === "heading"
    if (!(last === "item" && block.indented)) last = block.kind
  }
  for (const [index, section] of found.entries()) section.to = (found[index + 1]?.at ?? passage.units) - 1
  return found
}

/** Where the answer goes on after its last paragraph written to be read aloud. */
function afterMarked(passages: readonly Read[]) {
  let after: { passage: number; at: number } | undefined
  let marked = false
  for (const [passage, read] of passages.entries())
    for (const block of read.blocks) {
      if (!spoken(block.units)) continue
      if (block.marked) {
        marked = true
        after = undefined
      } else if (marked) after ??= { passage, at: block.at }
    }
  return after
}

/**
 * What an answer can be read by: the sections of its passages, which passages hold this message's
 * text, and where it goes on after what was marked.
 */
export async function passagesOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const answer = await answerOf(ctx, sessionID, messageID)
  const passages = sayable(answer)
  return defined({
    turn: answer?.id,
    revision: revisionOf(passages),
    passages: passages.map((passage) => ({ sections: sectionsOf(passage) })),
    holding: passages.flatMap((passage, index) =>
      passage.blocks.some((block) => block.message === messageID && spoken(block.units)) ? [index] : [],
    ),
    next: afterMarked(passages),
  })
}

/**
 * The session's answers as they are written, stretch by stretch, for the app to find copied text
 * in: what was copied never leaves it.
 */
export async function sourcesOf(ctx: Plugin.Context, sessionID: string) {
  return (await answersIn(ctx, sessionID)).map((answer) => {
    const passages = sayable(answer)
    return {
      turn: answer.id,
      revision: revisionOf(passages),
      units: passages.flatMap((passage, index) =>
        passage.blocks.flatMap((block) =>
          block.units.map((unit, at) => ({
            passage: index,
            at: block.at + at,
            message: block.message,
            source: unit.source,
          })),
        ),
      ),
    }
  })
}

/** What of an answer was written to be read aloud: of the last of its texts that marks anything. */
export async function passageOf(ctx: Plugin.Context, sessionID: string, messageID: string) {
  const answer = await answerOf(ctx, sessionID, messageID)
  return answer?.passages
    .flat()
    .map((each) => spokenPassage(each.text))
    .findLast((found) => found !== undefined)
}

/** A stretch of an answer: a passage, and a stretch of that passage. */
export interface Place {
  passage: number
  at: number
}

/** Of an answer: from one place to another, both included, as it was at `revision`. */
export interface Part {
  from?: Place
  to?: Place
  revision?: string
}

const before = (a: Place, b: Place) => a.passage < b.passage || (a.passage === b.passage && a.at < b.at)

/** What is read, in the pieces it is read in. */
export interface Script {
  pieces: string[]
  /** The section of each piece, counted through the answer. */
  sections: number[]
  /** The piece it is read from. */
  from: number
}

/**
 * The passages in pieces, none of which goes over from one section into the next, and one of
 * which begins at `from`. With `to`, only what is between the two.
 */
function scripted(passages: readonly Read[], from?: Place, to?: Place): Script {
  /** The blocks said, those of one section together, and those before `from` apart. */
  const runs: { section: number; after: boolean; texts: string[]; heads: Set<number> }[] = []
  let counted = 0
  for (const [passage, read] of passages.entries()) {
    const sections = sectionsOf(read)
    for (const block of read.blocks) {
      const section =
        counted +
        Math.max(
          0,
          sections.findLastIndex((each) => each.at <= block.at),
        )
      for (const after of [false, true]) {
        const text = spoken(
          block.units.filter((_, index) => {
            const place = { passage, at: block.at + index }
            const later = !from || !before(place, from)
            return later === after && !(to && (!later || before(to, place)))
          }),
        )
        if (!text) continue
        let run = runs.at(-1)
        if (run?.section !== section || run.after !== after)
          runs.push((run = { section, after, texts: [], heads: new Set() }))
        if (block.kind === "heading") run.heads.add(run.texts.length)
        run.texts.push(text)
      }
    }
    counted += sections.length
  }
  const script: Script = { pieces: [], sections: [], from: 0 }
  for (const [index, run] of runs.entries()) {
    // Where the reading begins, the first two sentences are apart, to be heard the sooner.
    const begins = !runs[index - 1] || (run.after && !runs[index - 1]!.after)
    for (const piece of pieces(run.texts, undefined, run.heads, begins)) {
      script.pieces.push(piece)
      script.sections.push(run.section)
    }
    if (!run.after) script.from = script.pieces.length
  }
  return script
}

/**
 * All of an answer, or a part of it, that a voice can say. A part with an end is read on its
 * own; one with only a start keeps what is before it, to be gone back to. Nothing where the
 * answer is no longer the one the places were taken from.
 */
export async function readingOf(ctx: Plugin.Context, sessionID: string, messageID: string, part: Part = {}) {
  const passages = sayable(await answerOf(ctx, sessionID, messageID))
  const { from, to, revision } = part
  if ((from || to) && revision !== revisionOf(passages)) return undefined
  return scripted(passages, from, to)
}

const letters = (text: string) => text.replace(/[\s\p{P}]+/gu, "")

/**
 * The answer a reply is part of, to be read on after what the call read of it by itself:
 * after the last paragraph marked to be read aloud, or in one that marks none, from the first
 * section that `said` does not reach. Nothing where there is nothing further.
 */
export async function restOf(ctx: Plugin.Context, sessionID: string, reply: string, said: string) {
  const answer = (await answersIn(ctx, sessionID)).findLast((each) =>
    each.passages.some((passage) => passage.some((part) => part.text === reply)),
  )
  if (!answer) return
  const passages = sayable(answer)
  if (spokenPassage(reply) !== undefined) {
    const after = afterMarked(passages)
    return after && { messageID: answer.id, ...scripted(passages, after) }
  }
  const script = scripted(passages)
  const heard = letters(said)
  const from = script.pieces.findIndex(
    (piece, index) => script.sections[index]! > script.sections[0]! && !heard.includes(letters(piece)),
  )
  return from < 0 ? undefined : { messageID: answer.id, ...script, from }
}

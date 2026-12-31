/**
 * The play button of the answers of a session: a speaker under each one, and the same in the
 * message's menu. It reads the answer aloud, and pressed again it stops.
 *
 * Tool calls part an answer into passages, and its headings, paragraphs, lists and tables into
 * sections. Where there is a choice, the button opens a menu: from a section on, or that one
 * only. The message's menu is that of one step of the answer and reads that step's passage.
 *
 * The app has no way into its own row under an answer (copy icon, model name): the slot comes
 * after that row. So the button is made to the measure of the app's copy button and drawn up
 * onto that row, at its right end. It is always there, so that any answer can be played: in full under the latest one,
 * faint under an earlier one until the pointer is on it. The pointer on the message itself is not
 * told to the slot, so it cannot fade with the app's row.
 *
 * The app (2.7.0) tells a plugin nothing of the selected text. What was copied is read instead:
 * the clipboard is looked at when that is asked for and at no other time, the place is found
 * here, and the server is told only the place.
 */
import ui from "@opencode/ui"

import type { Place, ReadingMove, ReadPart } from "./call/types"

/** The plugin's own `icons/speaker.svg`. */
const SPEAKER = "speaker"
/** The app's copy button, and ours. */
const BUTTON = 20
/**
 * What the app leaves between its row and the slot, under the latest answer and under the others,
 * by version of the app, oldest first. A version not here is given the gaps of the one before it,
 * and `test/play-button.test.ts` fails until it is measured.
 */
export const GAPS: readonly (readonly [version: string, gap: { latest: number; earlier: number }])[] = [
  ["2.6.7", { latest: 18, earlier: 4 }],
  ["2.7.0", { latest: 18, earlier: 4 }],
]

const numbered = (version: string) => version.split(".").map((part) => Number.parseInt(part, 10))

/** The gaps of this version of the app; none for one older than any measured. */
function gapsOf(version: string) {
  const mine = numbered(version)
  return GAPS.findLast(([measured]) => {
    const theirs = numbered(measured)
    const at = theirs.findIndex((part, index) => part !== mine[index])
    return at < 0 || mine[at]! > theirs[at]!
  })?.[1]
}

/** What the server tells of an answer: `passagesOf` and `sourcesOf` in `src/server/replay.ts`. */
export interface Passages {
  /** The answer's first message, by which the interface knows it. */
  turn?: string
  /** Changes with what the answer says. */
  revision?: string
  /** Each with its sections: their first words, and their first and last stretch. */
  passages: { sections: { title: string; at: number; to: number }[] }[]
  /** Those that hold text of the message asked about. */
  holding: number[]
  /** Where the answer goes on after what was marked to be read aloud. */
  next?: Place
  /** Asked for to find what was copied: the answers of the session, stretch by stretch. */
  answers?: Source[]
}

/** An answer as it is written. */
export interface Source {
  turn: string
  revision: string
  units: (Place & { message: string; source: string })[]
}

/** More than this in the clipboard is no selection of an answer, in characters. */
const COPIED = 100_000

/** A text's letters and digits alone: what is left of it written as markdown or as it is shown. */
function bare(text: string) {
  return text
    .replace(/<!--.*?-->|<\/?[a-z][^>]*>/gi, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/^[\s>]*(?:[-*+•]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase()
}

const placeOf = ({ passage, at }: Place) => ({ passage, at })

/**
 * A line of the copied text places it in an answer from this much on, a character of Chinese,
 * Japanese or Korean counting twice: six of those, or twelve letters and digits. Less is a word
 * that may be anywhere.
 */
const ENOUGH = 12
const weight = (text: string) =>
  text.length + (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0)

/**
 * The first of these lines, with those that go on from it, that an answer has and that is long
 * enough to count. With `back` the lines are given last first.
 */
function outermost(lines: readonly string[], has: (run: string) => boolean, back = false) {
  for (let first = 0; first < lines.length; first++) {
    let run = ""
    for (const line of lines.slice(first)) {
      const longer = back ? line + run : run + line
      if (!has(longer)) break
      run = longer
    }
    if (weight(run) >= ENOUGH) return run
  }
}

/**
 * Where the copied text stands: in the answer of the message asked about before any other, and
 * there in that message before the rest; else in the latest answer that has it. Where no answer
 * has all of it, as when it was selected across a tool call and holds what the app showed of
 * that, it goes from the first of its lines that an answer has to the last.
 */
export function find(copied: string, answers: readonly Source[], messageID?: string) {
  if (copied.length > COPIED) return
  const lines = copied.split("\n").map(bare).filter(Boolean)
  const needle = lines.join("")
  if (needle.length < 2) return
  const clicked = answers.find((each) => each.turn === messageID || each.units.some((u) => u.message === messageID))
  const others = answers.filter((each) => each !== clicked).toReversed()
  const written = (clicked ? [clicked, ...others] : others).map((answer) => {
    let text = ""
    const starts = answer.units.map((unit) => {
      const start = text.length
      text += bare(unit.source)
      return start
    })
    const unitAt = (offset: number) => answer.units[starts.findLastIndex((start) => start <= offset)]!
    /** Where `part` begins: in the message asked about, where it is there. */
    const begins = (part: string) => {
      const hits: number[] = []
      for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) hits.push(at)
      return hits.find((at) => unitAt(at).message === messageID) ?? hits[0]
    }
    const place = (from: number, to: number) => ({
      turn: answer.turn,
      revision: answer.revision,
      from: placeOf(unitAt(from)),
      to: placeOf(unitAt(to)),
    })
    return { text, begins, place }
  })
  for (const { begins, place } of written) {
    const at = begins(needle)
    if (at !== undefined) return place(at, at + needle.length - 1)
  }
  for (const { text, begins, place } of written) {
    const first = outermost(lines, (run) => text.includes(run))
    if (!first) continue
    const from = begins(first)!
    const last = outermost(lines.toReversed(), (run) => text.includes(run, from), true)!
    return place(from, text.indexOf(last, from) + last.length - 1)
  }
}

interface Entry {
  kind?: "separator"
  id?: string
  title?: string
  detail?: string
  icon?: string
  children?: Entry[]
}

/** The most entries of one menu; more are put in groups, named by their first. */
const MOST = 12

function grouped(entries: readonly Entry[]) {
  let level = entries.map((entry, index) => ({ entry, from: index + 1, to: index + 1 }))
  while (level.length > MOST) {
    const inner = level
    level = Array.from({ length: Math.ceil(inner.length / MOST) }, (_, index) => {
      const group = inner.slice(index * MOST, (index + 1) * MOST)
      if (group.length === 1) return group[0]!
      const [from, to] = [group[0]!.from, group.at(-1)!.to]
      const children = group.map((each) => each.entry)
      return { entry: { title: children[0]!.title, detail: `${from}–${to}`, children }, from, to }
    })
  }
  return level.map((each) => each.entry)
}

/** The menu of an answer with more than one place to read, and what each of its entries reads. */
export function choices(found: Passages, t: (key: string) => string) {
  const parts = new Map<string, ReadPart | undefined>()
  const entry = (title: string, part?: ReadPart, icon?: string): Entry => {
    const id = String(parts.size)
    parts.set(id, part && { ...part, revision: found.revision })
    return { id, title, ...(icon ? { icon } : {}) }
  }
  /** The entries of the passages' sections: from each on, or with `only` that one alone. */
  const listed = (only: boolean) => {
    const several = found.passages.length > 1
    const passages = found.passages.map(({ sections }, passage) => {
      const entries = sections.map((section) =>
        entry(section.title, {
          from: { passage, at: section.at },
          ...(only ? { to: { passage, at: section.to } } : {}),
        }),
      )
      if (!several || entries.length < 2) return entries
      const whole: Entry[] = only
        ? [
            entry(t("ui.playPart"), { from: { passage, at: 0 }, to: { passage, at: sections.at(-1)!.to } }),
            { kind: "separator" },
          ]
        : []
      return [{ title: sections[0]!.title, children: [...whole, ...grouped(entries)] }]
    })
    return grouped(passages.flat())
  }
  const items: Entry[] = [
    ...(found.next ? [entry(t("ui.playAfter"), { from: found.next }, SPEAKER)] : []),
    entry(t("ui.playAll"), undefined, SPEAKER),
    { kind: "separator" },
    ...listed(false),
    { kind: "separator" },
    { title: t("ui.playOnly"), children: listed(true) },
  ]
  return { items, parts }
}
/** The copy icon's grey, at half its strength. */
const FAINT = "#80808080"

const keyOf = (messageID: string) => `opencode-sayso-replay-${messageID}`

export function addReplay(
  ctx: WindowContext,
  input: {
    /** The message being read. */
    playing(): string | undefined
    /** The session on screen is on the app's own server. */
    local(): boolean
    toggle(sessionID: string, messageID: string, part?: ReadPart): void
    /** With no call on, the reading that can be paused and moved in, and the message it is of. */
    reading(): { messageID?: string; paused: boolean } | undefined
    control(move: ReadingMove): void
    /**
     * Of the answer this message is part of, or with `copied` the text of all of them; nothing,
     * and said so, where it cannot be told.
     */
    passages(sessionID: string, messageID?: string, copied?: boolean): Promise<Passages | undefined>
    /** Says that what was copied is in no answer. */
    notCopied(): void
    onChange(listener: () => void): () => void
  },
) {
  const I18n = ctx.GetService("I18n")
  const Timeline = ctx.GetService("Timeline")
  const Menu = ctx.GetService("Menu")
  const System = ctx.GetService("System")
  const gap = gapsOf(ctx.GetService("App").Version)
  const t = (key: string) => I18n.T(key)

  /** `clicked` is for the message's menu, which says which step of the answer was meant. */
  async function play(sessionID: string, messageID: string, clicked = false) {
    if (input.playing() === messageID) return input.toggle(sessionID, messageID)
    const found = await input.passages(sessionID, messageID)
    if (!found?.turn) return
    const { turn, passages, holding, next, revision } = found
    const sections = passages.reduce((count, passage) => count + passage.sections.length, 0)
    if (input.playing() === turn || (sections < 2 && !next)) return input.toggle(sessionID, turn)
    if (clicked && passages.length > 1 && holding.length === 1) {
      const passage = holding[0]!
      const to = { passage, at: passages[passage]!.sections.at(-1)!.to }
      return input.toggle(sessionID, turn, { from: { passage, at: 0 }, to, revision })
    }
    const { items, parts } = choices(found, t)
    const picked = await Menu.OpenAsync({ anchorKey: keyOf(turn), side: "top", label: t("ui.play"), items })
    if (picked) input.toggle(sessionID, turn, parts.get(picked))
  }

  /** Reads from what was copied on, or with `only` that alone. */
  async function readCopied(sessionID: string, messageID: string | undefined, only: boolean) {
    const copied = await System.ClipboardTextAsync()
    const found = copied ? await input.passages(sessionID, messageID, true) : undefined
    if (copied && !found) return
    const place = copied ? find(copied, found!.answers ?? [], messageID) : undefined
    if (!place) return input.notCopied()
    const { turn, from, to, revision } = place
    input.toggle(sessionID, turn, { from, ...(only ? { to } : {}), revision })
  }

  // The app draws these once: they are taken out and put back when they have to look different.
  const add = () => [
    ctx.AddSlot({
      id: "replay",
      at: "session.message.footer",
      render: (view, props) => {
        if (!input.local() || !props.completed) return null
        // The footer is told no text. The turn it closes has all of it, by the same message.
        const turns = Timeline.Turns(props.sessionId)
        const turn = turns.find((item) => item.messageId === props.messageId)
        if (turn?.role !== "assistant" || !turn.text?.trim()) return null
        const latest = turn === turns.at(-1)
        const now = input.playing() === props.messageId
        const label = t(now ? "ui.stopPlay" : "ui.play")
        const full = latest ? "icon-weak" : FAINT
        const reading = input.reading()
        const moves =
          reading?.messageID === props.messageId
            ? (["previous", "toggle", "next"] as const).map((move) => {
                const [icon, name] =
                  move !== "toggle"
                    ? [move, move === "previous" ? "ui.previousSection" : "ui.nextSection"]
                    : reading.paused
                      ? (["play", "ui.resumeReading"] as const)
                      : (["pause", "ui.pauseReading"] as const)
                return ui.box(
                  {
                    key: `${keyOf(props.messageId)}-${move}`,
                    w: BUTTON,
                    h: BUTTON,
                    center: true,
                    radius: 4,
                    role: "button",
                    hover: "surface-hover",
                    label: t(name),
                    help: t(name),
                    helpSide: "top",
                    onPress: view.Handler(() => input.control(move)),
                  },
                  [ui.icon(icon, { size: 15, color: "icon-weak" })],
                )
              })
            : []
        const button = ui.box(
          {
            key: keyOf(props.messageId),
            w: BUTTON,
            h: BUTTON,
            ml: gap ? 0 : -2,
            center: true,
            radius: 4,
            role: "button",
            hover: "surface-hover",
            label,
            help: label,
            helpSide: "top",
            hoverGroup: true,
            onPress: view.Handler(() => void play(props.sessionId, props.messageId)),
          },
          [
            ui.icon(SPEAKER, {
              size: 15,
              color: now ? "accent" : full,
              hoverGroupColor: now ? "accent" : "icon-weak",
            }),
          ],
        )
        if (!gap) return moves.length ? ui.row({}, [...moves, button]) : ui.box({}, [button])
        // At the end of the row: beside the copy button the app shows the model's name.
        const mt = -((latest ? gap.latest : gap.earlier) + BUTTON)
        return ui.row({ w: "full", justify: "end", mt }, [...moves, button])
      },
    }),
    ctx.AddMenuItem({
      id: "replay",
      menu: "session.message",
      title: t("ui.play"),
      icon: SPEAKER,
      when: (_messageID, message) => input.local() && message?.role === "assistant" && !!message.text?.trim(),
      run: (_messageID, message) => {
        if (message) void play(message.sessionId, message.messageId, true)
      },
    }),
    ...([false, true] as const).map((only) =>
      ctx.AddMenuItem({
        id: only ? "replay-copied-only" : "replay-copied",
        menu: "session.message",
        title: t(only ? "ui.readCopiedOnly" : "ui.readCopied"),
        icon: SPEAKER,
        when: (_messageID, message) => input.local() && message?.role === "assistant" && !!message.text?.trim(),
        run: (_messageID, message) => {
          if (message) void readCopied(message.sessionId, message.messageId, only)
        },
      }),
    ),
  ]
  const lookOf = () => {
    const reading = input.reading()
    return [input.local(), input.playing(), reading?.messageID, reading?.paused, I18n.Locale().id].join("\n")
  }
  let look = lookOf()
  let added = add()
  const refresh = () => {
    const next = lookOf()
    if (next === look) return
    look = next
    for (const contribution of added) contribution.Withdraw()
    added = add()
  }
  const offChange = input.onChange(refresh)
  const locale = I18n.Changed.Connect(refresh)
  return {
    readCopied: (sessionID: string, only: boolean) => readCopied(sessionID, undefined, only),
    dispose() {
      offChange()
      locale.Disconnect()
    },
  }
}

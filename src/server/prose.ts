/**
 * What of an answer can be read aloud: its headings, paragraphs, list items and tables, in
 * order. Code blocks, diagrams and where links lead are for the eyes; a path or an address
 * in a sentence is said by its name.
 */

/** `text` within `max` characters, ending in a mark where it was cut. */
export function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

/** The longest piece handed to a voice at once, in characters. */
const PIECE = 200

/** A path, a file with its line, or an address: no voice can say all of it usefully. */
const PATH =
  /(?:https?:\/\/|www\.)[^\s，。；）)]+|(?<![\p{L}\p{N}])(?:~|\.{1,2})?\/[\w@.-]+(?:\/[\w@.-]*)*(?::\d+)*|(?<![\p{L}\p{N}/@._-])[\w@.-]+(?:\/[\w@.-]+)*\.(?:tsx?|jsx?|json[c5]?|md|py|rs|toml|ya?ml|sh|go|html|css|swift|kt|java|c|h|cpp)(?::\d+)*(?![\p{L}\p{N}])/gu

/** An address on its own. */
const ADDRESS = /^<?(?:https?:\/\/|www\.)\S+$/u

/** Code with a space in it, or in one word, longer than this is not said, in characters. */
const COMMAND = 32
const WORD = 60

/** A line that begins a block of its own. */
const STARTS = /^\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/u

/** What marks a line's kind, before its words. */
const MARKER = /^\s{0,3}(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/u

/** Where a sentence ends in a line, and what it does not end inside of: code, links, comments. */
const CUT =
  /(`+)[\s\S]*?\1|<!--.*?-->|!?\[[^\]]*\]\([^)]*\)|(?:[。！？…]+|[.;!?](?=[”’"」』）)*_]*\s))[”’"」』）)*_]*/gu

/** The name of what a path leads to, or the site of an address. */
function lastPart(path: string) {
  const tail = /[.,;:!?]*$/.exec(path)![0]
  const bare = path.slice(0, path.length - tail.length).replace(/^<|>$/g, "")
  const name = /^(?:https?:\/\/|www\.)/.test(bare)
    ? /^(?:https?:\/\/)?(?:www\.)?([^/?#:]*)/.exec(bare)![1]!
    : (bare
        .split("/")
        .findLast(Boolean)
        ?.replace(/:[\d:]+$/, "") ?? "")
  return `${name}${tail}`
}

/** What a voice says of code inside a sentence: a word or a name as it is, a path by its name. */
function code(text: string, han: boolean) {
  if (/^<\/?[\w-]+>$/.test(text)) return text.replace(/[<>/]/g, "")
  const spaced = /\s/.test(text)
  if (text.length > (spaced ? COMMAND : WORD) && !/^[^\s]*\/[^\s]*$/u.test(text)) return han ? "这段代码" : "the code"
  const path = !spaced && (ADDRESS.test(text) || /^[~./]|\/$|\/.*\/|\/[^/]*\.\w+(?::\d+)*$/u.test(text))
  return path ? lastPart(text) : text.replace(PATH, lastPart)
}

/** A line's words without its markdown, `han` telling the language of what stands for code. */
function inline(text: string, han: boolean) {
  const held: string[] = []
  return text
    .replace(/(`+)\s*([\s\S]*?)\s*\1/g, (_, __, inner: string) => `\0${held.push(code(inner, han)) - 1}\0`)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<!--.*?-->|<\/?[a-z][^>]*>/gi, " ")
    .replace(PATH, lastPart)
    .replace(/🔊\ufe0f?/gu, "")
    .replace(/\*\*|__|~~|[*`]/g, "")
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "")
    .replace(/[（(]\s*[）)]/g, "")
    .replace(/\0(\d+)\0/g, (_, index: string) => held[Number(index)]!)
    .replace(/\s+/g, " ")
    .trim()
}

/** A line cut at its sentences' ends. */
function sentences(line: string) {
  const found: string[] = []
  let from = 0
  for (const match of line.matchAll(CUT)) {
    if (/^(?:`|<!--)|\]\(/.test(match[0])) continue
    const end = match.index + match[0].length
    found.push(line.slice(from, end))
    from = end
  }
  found.push(line.slice(from))
  return found.filter((each) => each.trim())
}

/** A table's cell longer than this is a phrase of its own, in characters. */
const LONG = 12

const stop = (han: boolean) => (han ? "。" : ". ")

/** The line between a table's head and its rows. */
const divides = (line: string) => line.includes("|") && line.includes("-") && /^[\s|:-]+$/.test(line)

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, "|").trim())

/** What a voice can say of a cell. */
function said(cell: string) {
  if (ADDRESS.test(cell)) return ""
  const han = /\p{Script=Han}/u.test(cell)
  const text = inline(cell.replace(MARKER, ""), han)
    .replace(/[。.；;，,：:]+$/u, "")
    .replace(/\s*(?:→|->|⇒)\s*/gu, han ? "，" : ", ")
  return /[\p{L}\p{N}]/u.test(text) ? text : ""
}

/**
 * A table's row as a sentence: what the row is about, then its values. From three columns on
 * each value comes with its column's name.
 */
function row(heads: readonly string[], line: string) {
  const [about = "", ...rest] = cells(line)
  const subject = said(about)
  const han = /\p{Script=Han}/u.test(line + heads.join(""))
  const [colon, comma, semicolon] = han ? ["：", "，", "；"] : [": ", ", ", "; "]
  const found = rest.map((cell, index) => [heads.length > 2 ? said(heads[index + 1] ?? "") : "", said(cell)] as const)
  const values = found.filter(([, value]) => value)
  // Whole sentences need a pause after the column's name and a longer one between them.
  const long = values.some(([, value]) => value.length > LONG)
  const all = values.map(([head, value]) => (head ? `${head}${long ? colon : " "}${value}` : value))
  return [subject, all.join(long ? semicolon : comma).replace(/(?<=[？！?!][”"’'」』）)]*)[；;]/gu, "")]
    .filter(Boolean)
    .join(long && values.some(([head]) => head) ? stop(han) : colon)
}

/** A stretch of a block: what the answer has there, and what a voice says of it, if anything. */
export interface Unit {
  source: string
  said: string
}

export interface Block {
  kind: "heading" | "item" | "row" | "text"
  /** It goes on from an item of a list: indented under it. */
  indented: boolean
  /** It was written to be read aloud: see `spokenPassage`. */
  marked: boolean
  units: Unit[]
}

/** The words of a block's stretches as one text, ending where a voice would stop. */
export function spoken(units: readonly Unit[]) {
  const text = units
    .map((unit) => unit.said)
    .filter(Boolean)
    .join(" ")
    .replace(/(?<=\p{Script=Han}|[，。！？；：]) (?=\p{Script=Han})/gu, "")
  if (!/[\p{L}\p{N}]/u.test(text)) return ""
  const closed = /[。！？!?.…:：;；]["”’」』）)]*$/u.test(text)
  return closed ? text : `${text}${/\p{Script=Han}/u.test(text) ? "。" : "."}`
}

/** The blocks of a markdown text, those that are for the eyes among them. */
export function blocks(markdown: string) {
  const found: Block[] = []
  const han = /\p{Script=Han}/u.test(markdown)
  let open: Block | undefined
  const end = () => (open = undefined)
  let fence: string | undefined
  let heads: string[] | undefined
  let marked: "no" | "plain" | "quoted" = "no"
  const add = (units: Unit[], kind: Block["kind"] = "text", line = "") => {
    if (!open) found.push((open = { kind, indented: /^\s{2,}/.test(line), marked: marked !== "no", units: [] }))
    open.units.push(...units)
  }
  const unsaid = (line: string) => add([{ source: line, said: "" }])
  const lines = markdown.split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence || mark) {
      marked = "no"
      if (!fence) {
        end()
        fence = mark
        continue
      }
      if (mark?.startsWith(fence)) {
        fence = undefined
        end()
      } else unsaid(line)
      continue
    }
    const quote = /^\s*>/.test(line)
    if (marked !== "no" && !line.replace(/^[\s>]+/, "").trim() && (marked === "plain" || !quote)) marked = "no"
    if (marked === "no" && /^[\s>*_]*🔊/u.test(line)) {
      end()
      marked = quote ? "quoted" : "plain"
    }
    if (heads && line.includes("|")) {
      if (!divides(line)) add([{ source: line, said: row(heads, line) }], "row")
      end()
      continue
    }
    heads = undefined
    if (line.includes("|") && divides(lines[index + 1] ?? "")) {
      end()
      heads = cells(line)
      unsaid(line)
      end()
      continue
    }
    const rule = /^\s*([-*_=])(\s*\1){2,}\s*$/.test(line)
    // Indented far after a blank line, and no item of a list: code.
    const indented = /^( {4}|\t)/.test(line) && !open && !STARTS.test(line.trim())
    if (!line.trim() || rule) {
      end()
      continue
    }
    if (indented) {
      unsaid(line)
      end()
      continue
    }
    if (STARTS.test(line)) end()
    const heading = /^\s{0,3}#{1,6}\s/.test(line)
    const kind = heading ? "heading" : /^\s*(?:[-*+]|\d+[.)])\s/u.test(line) ? "item" : "text"
    add(
      sentences(line.replace(MARKER, "")).map((source) => ({ source, said: inline(source, han) })),
      kind,
      line,
    )
    if (heading) end()
  }
  return found
}

/** The blocks of a markdown text as a voice can say them. */
export function prose(markdown: string) {
  return blocks(markdown)
    .map((block) => spoken(block.units))
    .filter(Boolean)
}

/** How long a voice takes to say this, roughly, in milliseconds: a Chinese character is a syllable. */
export function lasts(text: string) {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0
  return han * 200 + (text.length - han) * 65
}

/** The first piece lasts at least this long where it can, for the next to be made meanwhile, in milliseconds. */
const START = 5_000

/**
 * The same, cut at sentence ends into pieces a voice is given one at a time. The first is short,
 * so that the first sound comes early. A block named in `heads` begins a piece: a
 * heading is not said in one breath with what is before it.
 */
export function pieces(texts: readonly string[], max = PIECE, heads?: ReadonlySet<number>, first = true) {
  const cut = texts.flatMap((block, index) =>
    block
      .split(/(?<=[。！？!?…])(?![”’"」』）)])|(?<=[.;])\s+/u)
      .flatMap((sentence) =>
        sentence.length <= max
          ? [sentence]
          : (sentence.match(new RegExp(`[\\s\\S]{1,${max}}(?:[，,、：:]|\\s|$)|[\\s\\S]{1,${max}}`, "gu")) ?? []),
      )
      .map((sentence) => sentence.trim())
      .filter(Boolean)
      .map((sentence, at) => ({ sentence, begins: at === 0 && !!heads?.has(index) })),
  )
  const found: string[] = []
  for (const { sentence, begins } of cut) {
    const last = found.at(-1)
    const joint = last && /[。！？；，、：]$/u.test(last) ? "" : " "
    const open = last && (!first || found.length > 1 || lasts(last) < START)
    if (!begins && open && last.length + joint.length + sentence.length <= max)
      found[found.length - 1] = `${last}${joint}${sentence}`
    else found.push(sentence)
  }
  return found
}

/** A text this long or shorter is given to a voice in one. */
const ONE = 400

/** A text to be read, as it is given to a voice: in one, or in pieces where it is long. */
export function readable(text: string) {
  return text.length <= ONE ? [text] : pieces([text])
}

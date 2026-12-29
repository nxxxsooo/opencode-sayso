/**
 * What of an answer can be read aloud: its headings, paragraphs, list items and tables, in
 * order. Code, diagrams, where links lead and file paths are for the eyes.
 */

/** `text` within `max` characters, ending in a mark where it was cut. */
export function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

/** The longest piece handed to a voice at once, in characters. */
const PIECE = 200

/** A path, a file with its line, or an address: no voice can say it usefully. */
const PATH =
  /(?:https?:\/\/|www\.)[^\s，。；）)]+|(?<![\p{L}\p{N}])(?:~|\.{1,2})?\/[\w@.-]+(?:\/[\w@.-]*)*(?::\d+)*|(?<![\p{L}\p{N}/@._-])[\w@.-]+(?:\/[\w@.-]+)*\.(?:tsx?|jsx?|json[c5]?|md|py|rs|toml|ya?ml|sh|go|html|css|swift|kt|java|c|h|cpp)(?::\d+)*(?![\p{L}\p{N}])/gu

/** A line that begins a block of its own. */
const STARTS = /^\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/u

function plain(line: string) {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<!--.*?-->|<\/?[a-z][^>]*>/gi, " ")
    .replace(PATH, " ")
    .replace(/🔊\ufe0f?/gu, "")
    .replace(/^\s{0,3}(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/u, "")
    .replace(/\*\*|__|~~|[*`]/g, "")
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "")
    .replace(/[（(]\s*[）)]/g, "")
    .replace(/\s+/g, " ")
    .trim()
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

/** The name of the file or folder a cell is the path of. */
function named(cell: string) {
  if (/:\/\/|\]\(/.test(cell)) return ""
  const name =
    cell
      .replace(/[`*]/g, "")
      .split("/")
      .findLast(Boolean)
      ?.replace(/:[\d:]+$/, "") ?? ""
  return /[\p{L}\p{N}]/u.test(name) ? name : ""
}

/** What a voice can say of a cell. */
function said(cell: string) {
  const text = plain(cell)
    .replace(/[。.；;，,：:]+$/u, "")
    .replace(/\s*(?:→|->|⇒)\s*/gu, /\p{Script=Han}/u.test(cell) ? "，" : ", ")
  return /[\p{L}\p{N}]/u.test(text) ? text : ""
}

/**
 * A table's row as a sentence: what the row is about, then its values. From three columns on
 * each value comes with its column's name. A file it is about is named by the path's last part.
 */
function row(heads: readonly string[], line: string) {
  const [about = "", ...rest] = cells(line)
  const subject = said(about) || named(about)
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

/** The blocks of a markdown text as a voice can say them, each ending where a voice would stop. */
export function prose(markdown: string) {
  const blocks: string[] = []
  let block: string[] = []
  const end = () => {
    const text = block.join(" ").replace(/(?<=\p{Script=Han}|[，。！？；：]) (?=\p{Script=Han})/gu, "")
    block = []
    if (!/[\p{L}\p{N}]/u.test(text)) return
    const closed = /[。！？!?.…:：;；]["”’」』）)]*$/u.test(text)
    blocks.push(closed ? text : `${text}${/\p{Script=Han}/u.test(text) ? "。" : "."}`)
  }
  let fence: string | undefined
  let heads: string[] | undefined
  const lines = markdown.split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark?.startsWith(fence)) fence = undefined
      continue
    }
    if (mark) {
      end()
      fence = mark
      continue
    }
    if (heads && line.includes("|")) {
      if (!divides(line)) block.push(row(heads, line))
      end()
      continue
    }
    heads = undefined
    if (line.includes("|") && divides(lines[index + 1] ?? "")) {
      end()
      heads = cells(line)
      continue
    }
    const rule = /^\s*([-*_=])(\s*\1){2,}\s*$/.test(line)
    // Indented far after a blank line, and no item of a list: code.
    const code = /^( {4}|\t)/.test(line) && !block.length && !STARTS.test(line.trim())
    if (!line.trim() || rule || code) {
      end()
      continue
    }
    if (STARTS.test(line)) end()
    const text = plain(line)
    if (text) block.push(text)
    if (/^\s{0,3}#{1,6}\s/.test(line)) end()
  }
  end()
  return blocks
}

/**
 * The same, cut at sentence ends into pieces a voice is given one at a time. The first is one
 * sentence, so that the first sound comes early.
 */
export function pieces(blocks: readonly string[], max = PIECE) {
  const sentences = blocks.flatMap((block) =>
    block
      .split(/(?<=[。！？!?…])(?![”’"」』）)])|(?<=[.;])\s+/u)
      .flatMap((sentence) =>
        sentence.length <= max
          ? [sentence]
          : (sentence.match(new RegExp(`[\\s\\S]{1,${max}}(?:[，,、：:]|\\s|$)|[\\s\\S]{1,${max}}`, "gu")) ?? []),
      )
      .map((sentence) => sentence.trim())
      .filter(Boolean),
  )
  const found: string[] = []
  for (const sentence of sentences) {
    const last = found.at(-1)
    const joint = last && /[。！？；，、：]$/u.test(last) ? "" : " "
    if (found.length > 1 && last && last.length + joint.length + sentence.length <= max)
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

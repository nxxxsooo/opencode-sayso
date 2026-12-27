/**
 * What of an answer can be read aloud as it stands: its headings, paragraphs and list items,
 * in order. Code, tables, diagrams, where links lead and file paths are for the eyes.
 */

/** The longest piece handed to a voice at once, in characters. */
const PIECE = 200

/** A path, a file with its line, or an address: no voice can say it usefully. */
const PATH =
  /(?:https?:\/\/|www\.)[^\s，。；）)]+|(?<![\p{L}\p{N}])(?:~|\.{1,2})?\/[\w@.-]+(?:\/[\w@.-]*)*(?::\d+)*|(?<![\p{L}\p{N}/])[\w@.-]+(?:\/[\w@.-]+)*\.(?:tsx?|jsx?|json[c5]?|md|py|rs|toml|ya?ml|sh|go|html|css|swift|kt|java|c|h|cpp)(?::\d+)*(?![\p{L}\p{N}])/gu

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
    const table = /^\s*\|/.test(line) || (line.includes("|") && /^[\s|:-]*-[\s|:-]*$/.test(lines[index + 1] ?? ""))
    const rule = /^\s*([-*_=])(\s*\1){2,}\s*$/.test(line)
    // Indented far after a blank line, and no item of a list: code.
    const code = /^( {4}|\t)/.test(line) && !block.length && !STARTS.test(line.trim())
    if (!line.trim() || table || rule || code || /^[\s|:-]*-[\s|:-]*\|[\s|:-]*$/.test(line)) {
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

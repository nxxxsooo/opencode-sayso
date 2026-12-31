/**
 * The place a reading is at, among the pieces it is read in: where its sections begin, where
 * a sentence of a piece begins, and where "previous" and "next" lead.
 */

/** Within this long of a section's start, "previous" goes to the one before, in milliseconds. */
export const AGAIN = 3_000

export type Move = "toggle" | "previous" | "next"

/** Where the sentence that had begun when `heard` characters of `said` had sounded begins. */
export function sentenceAt(said: string, heard: number) {
  let at = 0
  for (const end of said.matchAll(/[。！？\n]|[.!?](?=\s)/g)) {
    if (end.index + 1 > heard) break
    at = end.index + 1
  }
  return at
}

/**
 * The piece that "previous" or "next" leads to from piece `index`, where `sections` names each
 * piece's section and `heard` is how long that of `index` has been heard. Nothing after the last.
 */
export function moved(sections: readonly number[], index: number, heard: number, move: "previous" | "next") {
  const section = sections[index]!
  if (move === "next") {
    const next = sections.findIndex((each) => each > section)
    return next < 0 ? undefined : next
  }
  const start = sections.indexOf(section)
  return heard < AGAIN && start > 0 ? sections.indexOf(sections[start - 1]!) : start
}

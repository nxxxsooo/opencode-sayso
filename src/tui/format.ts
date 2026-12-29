/** Small pieces of text the views share. */

const two = (value: number) => String(value).padStart(2, "0")

/** `3:07`, or `1:02:05` from an hour on. */
export function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`
}

/** How far each of the character's five mouth bars goes, out of the eight block heights. */
const MOUTH = [4, 6, 7, 6, 4]
const BLOCKS = "▁▂▃▄▅▆▇█"

/** A level from 0 to 1 as the character's mouth: flat in silence. Block elements no font lacks. */
export function meter(level: number) {
  const loud = Math.max(0, Math.min(1, level))
  return MOUTH.map((top) => BLOCKS[Math.round(loud * top)]).join("")
}

const TURN = "▖▘▝▗"

export const spinner = (now: number) => TURN[Math.floor(now / 120) % TURN.length]

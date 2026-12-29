/**
 * A picture as kitty graphics, written in one go through the renderer's own output queue
 * so the bytes cannot land in the middle of a frame.
 */
import { deflateSync } from "node:zlib"

const MIN_ID = 2 ** 24
const SPAN = 2 ** 32 - MIN_ID
const BUDGET = 65_000
const CHUNK = 4096
const ESC = "\x1b"

/** Unknown cell size: 8×16, so 24×12 cells are 192×192. */
const FALLBACK_CELL = { width: 8, height: 16 }

let seed = Math.floor(Math.random() * 2 ** 32)

/** The process seed. Tests set it; a layer's two numbers stay put until the process does. */
export function setImageSeed(next: number) {
  seed = next >>> 0
}

function mix(text: string, salt: number) {
  let hash = salt >>> 0
  for (const char of text) {
    const code = char.codePointAt(0)
    if (code === undefined) continue
    hash = Math.imul(hash ^ code, 0x01000193) >>> 0
  }
  return hash
}

/** Two ids for one layer: at least 2^24, below 2^32, stable here, different from another layer's. */
export function imageNumbers(layer: string): [number, number] {
  const base = mix(layer, seed || 1)
  const first = MIN_ID + (base % SPAN)
  let second = MIN_ID + ((base + 0x9e3779b9) % SPAN)
  if (second === first) second = MIN_ID + ((first - MIN_ID + 1) % SPAN)
  return [first, second]
}

export interface CellSize {
  width: number
  height: number
}

/** The box in cells, at the terminal's real cell size, scaled down to about 65,000 pixels. */
export function pixelSize(cols: number, rows: number, cell?: CellSize | null): { width: number; height: number } {
  const known = cell && cell.width > 0 && cell.height > 0 ? cell : FALLBACK_CELL
  let width = Math.max(1, Math.round(Math.max(1, cols) * known.width))
  let height = Math.max(1, Math.round(Math.max(1, rows) * known.height))
  if (width * height <= BUDGET) return { width, height }
  const scale = Math.sqrt(BUDGET / (width * height))
  width = Math.max(1, Math.floor(width * scale))
  height = Math.max(1, Math.floor(height * scale))
  while (width * height > BUDGET) {
    if (width >= height && width > 1) width--
    else if (height > 1) height--
    else break
  }
  return { width, height }
}

export interface KittyHost {
  writeOut?(text: string): void
  resolution?: { width: number; height: number } | null
  terminalWidth?: number
  terminalHeight?: number
}

export interface KittyPlace {
  col: number
  row: number
  cols: number
  rows: number
}

function cellOf(host: KittyHost): CellSize | undefined {
  const { resolution, terminalWidth, terminalHeight } = host
  if (!resolution?.width || !resolution.height || !terminalWidth || !terminalHeight) return undefined
  return { width: resolution.width / terminalWidth, height: resolution.height / terminalHeight }
}

function command(keys: string, payload = "") {
  return payload ? `${ESC}_G${keys};${payload}${ESC}\\` : `${ESC}_G${keys}${ESC}\\`
}

function transmit(id: number, width: number, height: number, cols: number, rows: number, compressed: string) {
  const parts: string[] = []
  for (let at = 0; at < compressed.length || at === 0; at += CHUNK) {
    const payload = compressed.slice(at, at + CHUNK)
    const more = at + CHUNK < compressed.length
    const keys =
      at === 0
        ? `a=T,f=32,o=z,s=${width},v=${height},i=${id},p=1,c=${cols},r=${rows},C=1,z=-1,q=2,m=${more ? 1 : 0}`
        : `m=${more ? 1 : 0},q=2`
    parts.push(command(keys, payload))
    if (!compressed.length) break
  }
  return parts.join("")
}

function deletion(id: number) {
  return command(`a=d,d=I,i=${id},q=2`)
}

export interface KittyStream {
  readonly kind: "kitty"
  pixels(cols: number, rows: number): { width: number; height: number }
  place(rgba: Uint8Array, width: number, height: number, place: KittyPlace): "taken" | "waiting" | "failed"
  remove(): void
  failure(): string | undefined
  /** The two numbers this layer alternates, for a test that cannot see the seed. */
  numbers(): [number, number]
}

export function kittyStream(layer: string, host: KittyHost): KittyStream {
  const numbers = imageNumbers(layer)
  let which = 0
  let up: number | undefined
  let reason: string | undefined

  const write = (text: string) => {
    if (typeof host.writeOut !== "function") {
      reason = "the renderer has no writeOut"
      return false
    }
    try {
      host.writeOut(text)
      return true
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error)
      return false
    }
  }

  return {
    kind: "kitty",
    numbers: () => numbers,
    pixels(cols, rows) {
      return pixelSize(cols, rows, cellOf(host))
    },
    place(rgba, width, height, place) {
      if (reason) return "failed"
      const id = which === 0 ? numbers[0] : numbers[1]
      const compressed = deflateSync(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)).toString("base64")
      const picture = transmit(id, width, height, place.cols, place.rows, compressed)
      const old = up === undefined ? "" : deletion(up)
      // The new picture goes up under the free number; only then is the one on screen deleted.
      const update = `${ESC}[?2026h${ESC}7${ESC}[${place.row + 1};${place.col + 1}H${picture}${old}${ESC}8${ESC}[?2026l`
      if (!write(update)) return "failed"
      up = id
      which = 1 - which
      return "taken"
    },
    remove() {
      if (up === undefined) return
      const id = up
      up = undefined
      which = numbers[0] === id ? 0 : 1
      write(deletion(id))
    },
    failure: () => reason,
  }
}

/**
 * A picture in the terminal: an empty box of cells with an image laid over it, or the same
 * cells as half blocks when the terminal cannot take an image. Chosen once, when the view is made.
 */
import type { Renderable, RGBA, TextRenderable } from "@opentui/core"

import { core } from "./core"
import { debug } from "./debug"
import { herdrStream, type HerdrStream } from "./herdr-stream"
import { kittyStream, type KittyStream } from "./kitty-graphics"

export type PictureKind = "herdr" | "kitty" | "blocks"
export type DrawResult = "shown" | "later" | "never"

export interface Painter {
  (width: number, height: number): Uint8Array
}

export interface Picture {
  readonly element: Renderable
  readonly kind: PictureKind
  draw(id: string, paint: Painter, cols: number, rows: number, ground: string | RGBA): DrawResult
  clear(): void
}

interface Host {
  width: number
  height: number
  root: Renderable
  capabilities?: { kitty_graphics?: boolean } | null
  writeOut?(text: string): void
  resolution?: { width: number; height: number } | null
  terminalWidth?: number
  terminalHeight?: number
}

const KINDS = ["herdr", "kitty", "blocks"] as const

function named(value: unknown): PictureKind | undefined {
  return KINDS.find((kind) => kind === value)
}

function insideHerdr(env: NodeJS.ProcessEnv) {
  return env.HERDR_ENV === "1" && !!env.HERDR_SOCKET_PATH && !!env.HERDR_PANE_ID
}

function nested(env: NodeJS.ProcessEnv) {
  return env.TMUX !== undefined || env.STY !== undefined || env.ZELLIJ !== undefined
}

/**
 * Which way of drawing. A named option wins; an unrecognised option is automatic and hides the
 * environment variable. Automatic is herdr, then kitty, then half blocks, with the fallbacks
 * the terminal forces.
 */
export function chooseKind(
  visual: unknown,
  env: NodeJS.ProcessEnv,
  host: { capabilities?: { kitty_graphics?: boolean } | null; writeOut?: unknown },
): { kind: PictureKind; forced: PictureKind | undefined } {
  const fromOption = named(visual)
  const forced = fromOption ?? (visual === undefined ? named(env.OPENCODE_SAYSO_VISUAL) : undefined)
  let kind: PictureKind = forced ?? "blocks"
  if (!forced) {
    if (insideHerdr(env) && !nested(env)) kind = "herdr"
    else if (host.capabilities?.kitty_graphics) kind = "kitty"
  }
  // A forced herdr does not look for a nested multiplexer; a forced kitty does not look at the capability.
  if (kind === "herdr" && !insideHerdr(env)) kind = "blocks"
  if (kind === "kitty" && typeof host.writeOut !== "function") kind = "blocks"
  return { kind, forced }
}

/** The node and every ancestor visible, not destroyed, and attached to the renderer's root. */
export function seen(node: Renderable | null | undefined, host: { root: Renderable }): boolean {
  let current = node ?? undefined
  while (current) {
    if (current.isDestroyed || !current.visible) return false
    if (current === host.root) return true
    current = current.parent ?? undefined
  }
  return false
}

function box(host: Host) {
  const { BoxRenderable, RGBA } = core()
  return new BoxRenderable(host as never, {
    flexShrink: 0,
    flexDirection: "column",
    backgroundColor: RGBA.fromInts(0, 0, 0, 0),
  })
}

function asColor(value: string | RGBA) {
  const { RGBA } = core()
  return typeof value === "string" ? RGBA.fromHex(value) : value
}

/** Kept: an ancestor's background counts as the ground from alpha 0.5. No reason is recorded. */
const GROUND = 0.5
const ABSENT = 0.03

function opaque(color: RGBA | undefined) {
  if (!color || typeof color.toInts !== "function") return false
  return color.toInts()[3] / 255 > GROUND
}

function groundOf(node: Renderable, fallback: RGBA): RGBA {
  let current: Renderable | undefined = node
  while (current) {
    const color = (current as { backgroundColor?: RGBA }).backgroundColor
    if (color && opaque(color)) return color
    current = current.parent ?? undefined
  }
  return fallback
}

interface Pixel {
  r: number
  g: number
  b: number
  a: number
}

function pixelAt(buf: Uint8Array, width: number, x: number, y: number): Pixel | undefined {
  const index = (y * width + x) * 4
  const alpha = (buf[index + 3] ?? 0) / 255
  if (alpha < ABSENT) return undefined
  return { r: buf[index] ?? 0, g: buf[index + 1] ?? 0, b: buf[index + 2] ?? 0, a: alpha }
}

function blend(src: number, dst: number, alpha: number) {
  return Math.round(src * alpha + dst * (1 - alpha))
}

function over(pixel: Pixel, ground: RGBA) {
  const { RGBA } = core()
  const [r, g, b] = ground.toInts()
  return RGBA.fromInts(blend(pixel.r, r, pixel.a), blend(pixel.g, g, pixel.a), blend(pixel.b, b, pixel.a), 255)
}

/** Half blocks. Always on screen until the node is destroyed; nothing sits outside the cells. */
export function blockPicture(host: Host): Picture {
  const element = box(host)
  const lines: TextRenderable[] = []
  let painted = ""

  const rowsOf = (count: number) => {
    const { TextRenderable } = core()
    while (lines.length < count) {
      const line = new TextRenderable(host as never, { content: "", wrapMode: "none", height: 1, flexShrink: 0 })
      lines.push(line)
      element.add(line)
    }
    while (lines.length > count) {
      const line = lines.pop()
      if (!line) break
      element.remove(line)
      if (!line.isDestroyed) line.destroyRecursively()
    }
  }

  return {
    element,
    kind: "blocks",
    draw(id, paint, cols, rows, ground) {
      if (element.isDestroyed) return "never"
      const width = Math.max(0, cols)
      const height = Math.max(0, rows)
      element.width = width
      element.height = height
      const tone = groundOf(element, asColor(ground))
      const key = `${id}:${width}x${height}:${tone.toInts().join(",")}`
      if (key === painted) return "shown"
      painted = key
      rowsOf(height)
      if (!width || !height) return "shown"
      const pixels = paint(width, height * 2)
      const { StyledText } = core()
      for (let row = 0; row < height; row++) {
        const chunks = []
        for (let col = 0; col < width; col++) {
          const upper = pixelAt(pixels, width, col, row * 2)
          const lower = pixelAt(pixels, width, col, row * 2 + 1)
          if (upper && lower)
            chunks.push({ __isChunk: true as const, text: "▀", fg: over(upper, tone), bg: over(lower, tone) })
          else if (upper) chunks.push({ __isChunk: true as const, text: "▀", fg: over(upper, tone) })
          else if (lower) chunks.push({ __isChunk: true as const, text: "▄", fg: over(lower, tone) })
          else chunks.push({ __isChunk: true as const, text: " " })
        }
        const line = lines[row]
        if (line) line.content = new StyledText(chunks)
      }
      return "shown"
    },
    clear() {},
  }
}

interface Place {
  col: number
  row: number
  cols: number
  rows: number
  termCols: number
  termRows: number
}

function same(left: Place, right: Place) {
  return (
    left.col === right.col &&
    left.row === right.row &&
    left.cols === right.cols &&
    left.rows === right.rows &&
    left.termCols === right.termCols &&
    left.termRows === right.termRows
  )
}

function placeOf(element: Renderable, cols: number, rows: number, host: Host): Place | undefined {
  if (!seen(element, host) || cols < 1 || rows < 1) return undefined
  if (element.width < 1 || element.height < 1) return undefined
  const screen = element as Renderable & { screenX?: number; screenY?: number }
  return {
    col: Math.round(screen.screenX ?? element.x),
    row: Math.round(screen.screenY ?? element.y),
    cols,
    rows,
    termCols: host.width,
    termRows: host.height,
  }
}

interface Sink {
  readonly kind: "herdr" | "kitty"
  pixels(cols: number, rows: number): { width: number; height: number }
  place(rgba: Uint8Array, width: number, height: number, place: Place): "taken" | "waiting" | "failed"
  remove(): void
  failure(): string | undefined
}

const RESEND = 1000

/**
 * An image over an empty box. The box must be seen in the same place twice before the first
 * send, so a layout that only passed through does not flash. After that a move is followed at once.
 */
export function overlay(host: Host, sink: Sink, now: () => number = Date.now): Picture {
  const element = box(host)
  let dead = false
  let held: Place | undefined
  let settled = false
  /** The sink has been asked for something, if only to open its connection. */
  let used = false
  let sent: { id: string; place: Place; at: number } | undefined
  let cache: { id: string; width: number; height: number; rgba: Uint8Array } | undefined

  const takeDown = () => {
    if (!used) return
    sink.remove()
    used = false
    sent = undefined
  }

  const fresh = () => {
    takeDown()
    held = undefined
    settled = false
    cache = undefined
  }

  return {
    element,
    kind: sink.kind,
    draw(id, paint, cols, rows, _ground) {
      if (dead || element.isDestroyed) return "never"
      element.width = Math.max(0, cols)
      element.height = Math.max(0, rows)
      const place = placeOf(element, cols, rows, host)
      if (!place) {
        fresh()
        return "later"
      }
      if (!settled) {
        if (held && same(held, place)) settled = true
        else {
          held = place
          return "later"
        }
      }
      held = place
      const due = !sent || sent.id !== id || !same(sent.place, place) || now() - sent.at >= RESEND
      if (!due) return "shown"
      const size = sink.pixels(place.cols, place.rows)
      const rgba =
        cache && cache.id === id && cache.width === size.width && cache.height === size.height
          ? cache.rgba
          : paint(size.width, size.height)
      cache = { id, width: size.width, height: size.height, rgba }
      used = true
      const answer = sink.place(rgba, size.width, size.height, place)
      if (answer === "waiting") return "later"
      if (answer === "failed") {
        takeDown()
        debug("image-failed", { kind: sink.kind, error: sink.failure() ?? "failed" })
        dead = true
        return "never"
      }
      sent = { id, place, at: now() }
      return "shown"
    },
    clear() {
      fresh()
    },
  }
}

/** The picture for a view: the best the terminal has, logged once. */
export function choosePicture(
  context: { options: { visual?: unknown }; renderer: Host },
  layer: string,
  env: NodeJS.ProcessEnv = process.env,
): Picture {
  const { kind, forced } = chooseKind(context.options.visual, env, context.renderer)
  debug("surface", { layer, kind, forced: forced ?? null, capabilities: context.renderer.capabilities ?? null })
  if (kind === "herdr") return overlay(context.renderer, herdrStream(layer, env))
  if (kind === "kitty") return overlay(context.renderer, kittyStream(layer, context.renderer))
  return blockPicture(context.renderer)
}

export type { HerdrStream, KittyStream }

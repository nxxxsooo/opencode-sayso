/** The character in the layout: its picture and, under it, a word on what the call is doing. */
import type { Plugin } from "@opencode/plugin/tui"

import { audible } from "../../gui/call/core"
import { smooth } from "../../gui/ui/model"
import { FPS, frameKey, frameOf, moodOf, type Frame } from "./character"
import { FRAME, type View } from "./clock"
import type { VoiceController } from "./controller"
import { core } from "./core"
import { debug } from "./debug"
import { elapsed } from "./format"
import { paintImage, paintPixels } from "./paint"
import { blockPicture, choosePicture, seen, type Picture } from "./picture"
import { span, styled, type Span } from "./spans"
import { viewOf } from "./words"

/** Which views have the character on screen, so that the strip shows it where no other does. */
export class Presence {
  private readonly showing = new Set<object>()

  report(view: object, on: boolean) {
    if (on) this.showing.add(view)
    else this.showing.delete(view)
  }

  get any() {
    return this.showing.size > 0
  }
}

/** Cells: in full above the transcript, and modest in the sidebar. */
const SIZES = { full: { cols: 32, rows: 12 }, small: { cols: 16, rows: 6 } }

export interface CharacterOptions {
  visible: () => boolean
  presence: Presence
  /** Names its picture among the layers drawn over the terminal. */
  layer: string
  size: keyof typeof SIZES
}

export function characterView(context: Plugin.Context, voice: VoiceController, options: CharacterOptions): View {
  const { BoxRenderable, TextRenderable } = core()
  const renderer = context.renderer
  const size = SIZES[options.size]
  const root = new BoxRenderable(renderer, {
    flexDirection: "column",
    alignItems: "center",
    flexShrink: 0,
    paddingTop: 1,
    paddingBottom: 1,
    visible: false,
  })
  const caption = new TextRenderable(renderer, { content: "", wrapMode: "none", height: 1, flexShrink: 0 })
  let picture: Picture = choosePicture(context, options.layer)
  root.add(picture.element)
  root.add(caption)

  let level = 0
  let shown: { frame: Frame; step: number } | undefined
  let placed = false

  // A failed call keeps the character, which says so.
  const wanted = () => options.visible() && (voice.active || voice.state.phase === "error")

  const view: View = {
    root,
    dispose() {
      options.presence.report(view, false)
      picture.clear()
    },
    draw(now) {
      const state = voice.state
      const mood = wanted() ? moodOf(state, now) : undefined
      if (!mood) {
        picture.clear()
        options.presence.report(view, false)
        placed = false
        root.visible = false
        return undefined
      }
      root.visible = true
      const theme = context.themeMode

      level = smooth(level, mood === "reading" ? state.levels.speaker : state.muted ? 0 : state.levels.sent)
      // The loudness is read once for each step of the motion, so the picture changes no oftener.
      const step = Math.floor((now * FPS) / 1000)
      const dark = theme === "dark"
      if (!shown || shown.step !== step || shown.frame.mood !== mood || shown.frame.dark !== dark)
        shown = { step, frame: frameOf(mood, now - state.startedAt, level, dark) }
      const { frame } = shown

      const room = Math.max(8, (root.parent?.width ?? size.cols + 2) - 2)
      const cols = Math.min(size.cols, room - (room % 2))
      const rows = Math.min(size.rows, Math.floor(room / 2))
      const put = () =>
        picture.draw(
          frameKey(frame),
          (width, height) => (picture.kind === "blocks" ? paintPixels : paintImage)(frame, width, height),
          cols,
          rows,
          context.theme.background.base,
        )
      let drawn = put()
      if (drawn === "never") {
        debug("surface-fallback", { layer: options.layer, from: picture.kind })
        picture.clear()
        picture.element.destroyRecursively()
        picture = blockPicture(renderer)
        root.add(picture.element, 0)
        drawn = put()
      }
      placed = drawn === "shown"
      options.presence.report(view, !!root.parent && seen(root.parent, renderer))

      const call = viewOf(state, now)
      const tone: Span["tone"] =
        mood === "reading"
          ? "read"
          : mood === "hearing"
            ? "you"
            : mood === "error"
              ? "error"
              : mood === "muted" || mood === "asking"
                ? "warn"
                : "muted"
      const time = audible(state) && state.liveAt ? `  ${elapsed(now - state.liveAt)}` : ""
      // A modest picture leaves room for the time only: the strip says the rest.
      const title = options.size === "full" || !time ? (call?.title ?? "") : ""
      caption.content = styled([span(title, tone), span(title ? time : time.trim(), "faint")], theme)
      // A failed call's picture does not move: redraw only until it is up.
      return voice.active || !placed ? FRAME : undefined
    },
  }
  return view
}

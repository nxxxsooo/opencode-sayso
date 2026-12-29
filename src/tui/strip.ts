/**
 * The strip above the composer and the badge in the footer. The strip says what the desktop
 * app's does, and shows the character itself while neither the panel nor the sidebar does.
 */
import type { Plugin } from "@opencode/plugin/tui"

import { audible, queuedTasks, type CallState } from "../../gui/call/core"
import { activityText, type StripView } from "../../gui/ui/model"
import { faceOf, frameKey, frameOf, moodOf } from "./character"
import type { Presence } from "./character-view"
import { FRAME, type View } from "./clock"
import type { VoiceController } from "./controller"
import { core } from "./core"
import { elapsed, meter } from "./format"
import { paintPixels } from "./paint"
import { blockPicture } from "./picture"
import { quoted, span, styled, widthOf, type Span } from "./spans"
import { t, viewOf } from "./words"

export interface Keys {
  panel: string
  mute: string
  toggle: string
}

export interface StripRows {
  state: CallState
  view: StripView
  now: number
  width: number
  /** The small character stands beside the rows, which then have a line more and no face. */
  mini: boolean
  keys: Keys
}

/** The beginning or the end of `text` that fits in `room` cells, marked where it was cut. */
function clip(text: string, room: number, keep: "start" | "end") {
  if (Bun.stringWidth(text) <= room) return text
  const letters = [...text]
  if (keep === "end") letters.reverse()
  let kept = ""
  for (const letter of letters) {
    if (Bun.stringWidth(kept + letter) > room - 1) break
    kept = keep === "end" ? letter + kept : kept + letter
  }
  return keep === "end" ? `…${kept}` : `${kept}…`
}

/** One row, with `right` against the far edge when there is room for it. */
function spread(left: Span[], right: Span[], width: number): Span[] {
  const gap = width - widthOf(left) - widthOf(right)
  return gap >= 2 ? [...left, span(" ".repeat(gap)), ...right] : left
}

function detailOf(view: StripView, room: number): Span[] {
  if (!view.detail || room < 4) return []
  // Their words: the end is what they are saying now.
  if (view.words) return quoted(clip(view.detail, room - 2, "end"))
  return [span(clip(view.detail, room, "start"), view.important ? "text" : "muted")]
}

const hint = (key: string, does: string) => [span(key, "muted"), span(` ${does}`, "faint")]

/** The keys that fit, giving up the panel's first and the mute key next. */
function hints({ state, view, keys }: StripRows, room: number): Span[] {
  const end = hint(keys.toggle, "end")
  const mute = hint(keys.mute, state.muted ? "unmute" : "mute")
  const choices = view.actions.includes("send")
    ? [[span("/voice-send  /voice-discard", "muted")]]
    : [
        [...hint(keys.panel, "transcript"), span("  "), ...mute, span("  "), ...end],
        [...mute, span("  "), ...end],
        [...end],
      ]
  return choices.find((choice) => widthOf(choice) <= room) ?? (view.actions.includes("send") ? [] : end)
}

/** The character's eyes on a patch of its orange, with room round them to be told apart. */
function face(state: CallState, now: number) {
  const [left, right] = faceOf(moodOf(state, now) ?? "listening", now - state.startedAt)
  return span(` ${left} ${right} `, "face", true)
}

export function stripRows(input: StripRows): Span[][] {
  const { state, view, now, width, mini } = input
  const tone: Span["tone"] =
    view.tone === "danger"
      ? "error"
      : view.tone === "warning"
        ? "warn"
        : view.tone === "success"
          ? "you"
          : view.indicator === "voice"
            ? "read"
            : "text"
  const time = audible(state) && state.liveAt ? [span(elapsed(now - state.liveAt), "muted")] : []
  const patch = mini ? [] : [face(state, now), span(" ")]
  const title = [...patch, span(clip(view.title, width - widthOf(patch), "start"), tone, true)]

  const loud = state.muted ? 0 : state.levels.input
  const level = [span(`${t("ui.you")} `, "muted"), span(meter(loud), loud ? "you" : "faint")]
  // The session's work, where the state's own line is about something else.
  const doing = state.mainActivity ? t("ui.opencode", { activity: activityText(state.mainActivity, t) }) : undefined
  const waiting = queuedTasks(state.entries)
  const queued = waiting ? t("ui.queued", { count: waiting }) : undefined
  const work = [doing, queued].filter(Boolean).join(" · ")
  const also = work && !view.detail?.includes(doing ?? queued!) ? work : ""
  const foot = (used: Span[]) => {
    const room = width - widthOf(used)
    const activity = also && room > 20 ? [span("  "), span(clip(also, room - 2, "start"), "muted")] : []
    const left = [...used, ...activity]
    return spread(left, hints(input, width - widthOf(left) - 2), width)
  }

  if (mini) return [spread(title, time, width), detailOf(view, width), foot(level)]
  const room = width - widthOf(title) - widthOf(time) - (time.length ? 4 : 2)
  const detail = detailOf(view, room)
  return [spread(detail.length ? [...title, span("  "), ...detail] : title, time, width), foot(level)]
}

/** Cells of the small character, and the space after it. */
const MINI = { cols: 7, rows: 3, gap: 2 }

export function callStrip(
  context: Plugin.Context,
  voice: VoiceController,
  sessionID: () => string | undefined,
  presence: Presence,
): View {
  const { BoxRenderable, TextRenderable } = core()
  const renderer = context.renderer
  const root = new BoxRenderable(renderer, {
    flexDirection: "row",
    paddingLeft: 1,
    paddingRight: 1,
    flexShrink: 0,
    visible: false,
  })
  const character = blockPicture(renderer)
  character.element.width = MINI.cols
  character.element.marginRight = MINI.gap
  const text = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1 })
  const lines = Array.from(
    { length: 3 },
    () => new TextRenderable(renderer, { content: "", wrapMode: "none", height: 1, flexShrink: 0 }),
  )
  for (const line of lines) text.add(line)
  root.add(character.element)
  root.add(text)

  const key = (id: string, command: string) => context.keymap.shortcuts(id)[0] ?? command

  return {
    root,
    draw(now) {
      const state = voice.state
      const view = voice.shows(sessionID())
        ? viewOf(state, now, {
            sessionID: sessionID(),
            sentTitle: state.sent && context.data.session.get(state.sent.sessionID)?.title,
          })
        : null
      root.visible = !!view
      // A session that shows the call keeps being drawn while there is nothing to put up.
      if (!view) return voice.shows(sessionID()) ? FRAME : undefined
      const mini = !presence.any
      const theme = context.themeMode
      character.element.visible = mini
      if (mini) {
        const frame = frameOf(
          moodOf(state, now) ?? "listening",
          now - state.startedAt,
          state.levels.sent,
          theme === "dark",
        )
        const paint = (width: number, height: number) => paintPixels(frame, width, height)
        character.draw(frameKey(frame), paint, MINI.cols, MINI.rows, context.theme.background.base)
      }
      const room = (root.width || renderer.width) - 2 - (mini ? MINI.cols + MINI.gap : 0)
      const made = stripRows({
        state,
        view,
        now,
        width: Math.max(20, room),
        mini,
        keys: {
          panel: key("sayso.panel", "/voice-panel"),
          mute: key("sayso.mute", "/voice-mute"),
          toggle: key("sayso.toggle", "/voice"),
        },
      })
      for (const [index, line] of lines.entries()) {
        line.visible = index < made.length
        line.content = styled(made[index] ?? [], theme)
      }
      return FRAME
    },
  }
}

export function footerBadge(context: Plugin.Context, voice: VoiceController): View {
  const root = new (core().TextRenderable)(context.renderer, {
    content: "",
    wrapMode: "none",
    height: 1,
    visible: false,
  })
  return {
    root,
    draw(now) {
      const state = voice.state
      root.visible = voice.active
      if (!voice.active) return undefined
      const time = audible(state) && state.liveAt ? ` ${elapsed(now - state.liveAt)}` : ""
      root.content = styled([face(state, now), span(" Say So", "muted"), span(time, "faint")], context.themeMode)
      return FRAME
    },
  }
}

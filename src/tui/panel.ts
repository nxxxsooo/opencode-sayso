/** The transcript panel: the character, the call's name and devices, and what was said. */
import type { Plugin } from "@opencode/plugin/tui"
import type { TextRenderable } from "@opentui/core"

import { readerName, transcriptItems, type TranscriptItem } from "../../gui/ui/model"
import { characterView, type Presence } from "./character-view"
import { FRAME, type View } from "./clock"
import type { VoiceController } from "./controller"
import { core } from "./core"
import { spinner } from "./format"
import { quoted, span, styled, type Span } from "./spans"
import { t } from "./words"

/** For this long after they arrive, new words stand out. */
const FRESH_FOR = 400

/** One row of the transcript. `arrivals[i]` is when character i of its words came. */
export function itemSpans(item: TranscriptItem, now: number, arrivals: readonly number[] = []): Span[] {
  if (item.type === "notice") {
    const tone = item.tone === "error" ? "error" : "muted"
    return [span(item.tone === "error" ? "! " : "· ", tone), span(item.text, tone)]
  }
  if (item.type === "task") {
    const tone = item.status === "failed" ? "error" : item.status === "done" ? "you" : "read"
    return [
      span("▌ ", tone),
      span("OpenCode", "text", true),
      span(` · ${item.statusLabel}\n`, "faint"),
      span("▌ ", tone),
      span(item.text, "muted"),
      ...(item.detail ? [span(`\n▌ ${item.detail}`, "error")] : []),
    ]
  }
  const speaker = item.type === "user" ? "you" : "read"
  const letters = [...item.text]
  let settled = letters.length
  while (settled > 0 && now - (arrivals[settled - 1] ?? 0) < FRESH_FOR) settled--
  return [
    span(`${item.speaker}  `, speaker, true),
    span(letters.slice(0, settled).join(""), "text"),
    ...(settled < letters.length ? [span(letters.slice(settled).join(""), speaker)] : []),
    ...(item.final ? [] : [span(` ${spinner(now)}`, "faint")]),
  ]
}

export interface PanelOptions {
  visible: () => boolean
  presence: Presence
}

export function transcriptPanel(context: Plugin.Context, voice: VoiceController, options: PanelOptions): View {
  const { BoxRenderable, TextRenderable, ScrollBoxRenderable } = core()
  const renderer = context.renderer
  const root = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, paddingLeft: 1, paddingRight: 1 })
  // Given their height: two empty lines otherwise share one row.
  const line = () => new TextRenderable(renderer, { content: "", wrapMode: "none", height: 1, flexShrink: 0 })
  const name = line()
  const devices = line()
  const scroll = new ScrollBoxRenderable(renderer, {
    flexGrow: 1,
    marginTop: 1,
    stickyScroll: true,
    stickyStart: "bottom",
    // The keyboard stays with the prompt.
    focusable: false,
  })
  const character = characterView(context, voice, { ...options, layer: "sayso-character-panel", size: "full" })
  for (const child of [character.root, name, devices, scroll]) root.add(child)

  const rows = new Map<string, { text: TextRenderable; said: string }>()
  const lastArrival = () => {
    const entry = voice.state.entries.at(-1)
    return entry && (entry.kind === "user" || entry.kind === "assistant") ? (entry.arrivals.at(-1) ?? 0) : 0
  }
  const arriving = (now: number) => now - lastArrival() < FRESH_FOR

  return {
    root,
    dispose: () => character.dispose!(),
    draw(now) {
      const moving = character.draw(now) !== undefined
      const state = voice.state
      const theme = context.themeMode
      const call = state.call ? [span(` · call ${state.call}`, "faint")] : []
      name.content = styled([...quoted("Say So", true), ...call], theme)
      devices.content = styled(
        state.devices ? [span(`${state.devices.input} → ${state.devices.output}`, "faint")] : [],
        theme,
      )

      const items = transcriptItems(state.entries, t, readerName(state), state.callID)
      const key = context.keymap.shortcuts("sayso.toggle")[0]
      const spans = items.map((item) => {
        const entry = state.entries.find((each) => each.id === item.key)
        const arrivals = entry && "arrivals" in entry ? entry.arrivals : []
        return [item.key, itemSpans(item, now, arrivals)] as const
      })
      if (!items.length && !voice.active)
        spans.push(["empty", [span(`${t("ui.empty")} · /voice${key ? ` · ${key}` : ""}`, "faint")]])

      for (const [index, [id, content]] of spans.entries()) {
        let row = rows.get(id)
        if (!row) {
          const text = new TextRenderable(renderer, { content: "", wrapMode: "word", marginBottom: 1 })
          scroll.add(text, index)
          rows.set(id, (row = { text, said: "" }))
        }
        const said = `${theme}${JSON.stringify(content)}`
        if (row.said === said) continue
        row.said = said
        row.text.content = styled(content, theme)
      }
      const kept = new Set(spans.map(([id]) => id))
      for (const [id, row] of rows) {
        if (kept.has(id)) continue
        row.text.destroy()
        rows.delete(id)
      }
      return voice.active || moving || arriving(now) ? FRAME : undefined
    },
  }
}

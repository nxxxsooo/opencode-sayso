/** A screen in memory for the terminal views, and a call for them to show. */
import * as core from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"

import type { CallState } from "../../gui/call/core"
import { useCore } from "../../src/tui/core"

useCore(core)

export function callState(patch: Partial<CallState> = {}): CallState {
  return {
    phase: "live",
    sessionID: "s",
    voice: "claudia",
    call: 1,
    startedAt: Date.now() - 74_000,
    liveAt: Date.now() - 72_000,
    muted: false,
    levels: { input: 0, sent: 0, speaker: 0 },
    entries: [],
    revision: 1,
    ...patch,
  }
}

export function fakeVoice(state: CallState) {
  return {
    state,
    get active() {
      return ["connecting", "live", "reconnecting", "reading", "closing"].includes(this.state.phase)
    },
    shows: () => true,
    failed: () => true,
    onChange: () => () => {},
  }
}

export async function screen(cols: number, rows: number, options: Record<string, unknown> = {}) {
  const setup = await createTestRenderer({ width: cols, height: rows })
  const context = {
    renderer: setup.renderer,
    themeMode: "dark" as const,
    theme: { background: { base: core.RGBA.fromInts(10, 10, 10, 255) } },
    options: { visual: "blocks", ...options },
    keymap: {
      shortcuts: (id: string) =>
        [{ "sayso.panel": "ctrl+s", "sayso.mute": "ctrl+y", "sayso.toggle": "ctrl+x v" }[id]].filter(Boolean),
    },
    data: { session: { get: () => undefined } },
  }
  return { ...setup, context: context as never }
}

import { afterEach, describe, expect, test } from "bun:test"

import type { Draft } from "../gui/call/core"
import { Presence } from "../src/tui/character-view"
import { callStrip, footerBadge, stripRows } from "../src/tui/strip"
import { viewOf } from "../src/tui/words"
import { callState, fakeVoice, screen } from "./support/terminal"

const KEYS = { panel: "ctrl+s", mute: "ctrl+y", toggle: "ctrl+x v" }
const draft = (state: Draft["state"], text = "update the changelog") => ({ id: "d", state, text })

function rows(patch: Parameters<typeof callState>[0] = {}, width = 110, mini = false) {
  const state = callState(patch)
  const now = Date.now()
  const view = viewOf(state, now)!
  return stripRows({ state, view, now, width, mini, keys: KEYS }).map((row) => row.map((part) => part.text).join(""))
}

const waiting = (id: string) => ({ id, kind: "task" as const, taskID: id, text: "", status: "queued" as const, at: 0 })

describe("what the strip says", () => {
  test("is the face, the state, who is on the call, the time, the level and the keys", () => {
    const [head, foot] = rows({
      liveAt: Date.now() - 72_000,
      using: { engine: "Local", voice: "Aria" },
      levels: { input: 0.5, sent: 0, speaker: 0 },
    })
    expect(head.startsWith(" • •  You can speak now  Local · Aria")).toBe(true)
    expect(head.endsWith("1:12")).toBe(true)
    expect(foot.startsWith("You ▃▄▅▄▃")).toBe(true)
    expect(foot.endsWith("ctrl+s transcript  ctrl+y mute  ctrl+x v end")).toBe(true)
    expect(Bun.stringWidth(head)).toBe(110)
  })

  test("quotes what you are saying, keeping its end where there is no room", () => {
    const [head, foot] = rows({ draft: draft("speaking") })
    expect(head).toContain(" ● ●  Listening to you  “update the changelog”")
    expect(foot).toContain("/voice-send  /voice-discard")
    const [narrow] = rows({ draft: draft("holding", `${"very ".repeat(30)}last words`) }, 60)
    expect(narrow).toContain("“…")
    expect(narrow).toContain("last words”")
    expect(Bun.stringWidth(narrow)).toBeLessThanOrEqual(60)
  })

  test("keeps width for wide characters", () => {
    const [head] = rows({ draft: draft("speaking", "把更新日志补一下".repeat(8)) }, 50)
    expect(Bun.stringWidth(head)).toBeLessThanOrEqual(50)
    expect(head).toContain("补一下”")
  })

  test("says what the session is doing", () => {
    const [, foot] = rows({
      mainActivity: "running a command",
      entries: [waiting("a"), waiting("b")],
      draft: draft("speaking"),
    })
    expect(foot).toContain("OpenCode: running a command · 2 queued")
  })

  test("drops keys as it narrows, the one that ends the call last", () => {
    expect(rows({}, 40)[1]).toContain("ctrl+y mute  ctrl+x v end")
    expect(rows({}, 40)[1]).not.toContain("transcript")
    expect(rows({}, 26)[1]).toContain("ctrl+x v end")
    expect(rows({}, 26)[1]).not.toContain("mute")
    for (const width of [110, 60, 40, 26])
      for (const row of rows({}, width)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(width)
  })

  test("offers to unmute while muted, with a flat level", () => {
    const [head, foot] = rows({ muted: true, levels: { input: 0.8, sent: 0, speaker: 0 } })
    expect(head).toContain(" - -  Muted")
    expect(foot).toContain("ctrl+y unmute")
    expect(foot.startsWith("You ▁▁▁▁▁")).toBe(true)
  })

  test("has a third row, and no face, beside the small character", () => {
    const made = rows({ using: { engine: "Local", voice: "Aria" }, liveAt: Date.now() - 72_000 }, 80, true)
    expect(made).toHaveLength(3)
    expect(made[0].startsWith("You can speak now")).toBe(true)
    expect(made[1]).toBe("Local · Aria")
    expect(made[2].startsWith("You ▁")).toBe(true)
  })
})

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function strip(presence = new Presence()) {
  const setup = await screen(100, 10)
  cleanups.push(() => setup.renderer.destroy())
  const voice = fakeVoice(callState())
  const view = callStrip(setup.context, voice as never, () => "s", presence)
  setup.renderer.root.add(view.root)
  const frame = async () => {
    view.draw(Date.now())
    await setup.renderOnce()
    view.draw(Date.now())
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  return { voice, view, frame }
}

describe("the strip on screen", () => {
  test("shows the character itself while nothing else does", async () => {
    const presence = new Presence()
    const s = await strip(presence)
    const alone = await s.frame()
    expect(alone).toContain("▀")
    expect(alone.split("\n").filter((line) => line.trim())).toHaveLength(3)
    presence.report({}, true)
    const beside = await s.frame()
    expect(beside).not.toContain("▀")
    expect(beside).toContain("• •")
    expect(beside.split("\n").filter((line) => line.trim())).toHaveLength(2)
  })

  test("is gone without a call", async () => {
    const s = await strip()
    s.voice.state.phase = "idle"
    expect((await s.frame()).trim()).toBe("")
    expect(s.view.draw(Date.now())).toBeDefined()
  })

  test("leaves the eyes, with orange all round, the name and the time in the footer", async () => {
    const setup = await screen(40, 2)
    cleanups.push(() => setup.renderer.destroy())
    const voice = fakeVoice(callState({ liveAt: Date.now() - 72_000 }))
    const badge = footerBadge(setup.context, voice as never)
    setup.renderer.root.add(badge.root)
    badge.draw(Date.now())
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain(" • •  Say So 1:12")
    voice.state.phase = "idle"
    badge.draw(Date.now())
    await setup.renderOnce()
    expect(setup.captureCharFrame().trim()).toBe("")
  })
})

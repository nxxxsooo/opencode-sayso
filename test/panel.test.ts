import { afterEach, describe, expect, test } from "bun:test"

import type { Entry } from "../gui/call/core"
import { Presence } from "../src/tui/character-view"
import { transcriptPanel } from "../src/tui/panel"
import { callState, fakeVoice, screen } from "./support/terminal"

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const said = (id: string, kind: "user" | "assistant", text: string, extra: object = {}): Entry => ({
  id,
  kind,
  text,
  arrivals: [],
  final: true,
  at: 0,
  ...extra,
})

async function panel(patch: Parameters<typeof callState>[0] = {}) {
  const setup = await screen(50, 40)
  cleanups.push(() => setup.renderer.destroy())
  const state = callState(patch)
  const voice = fakeVoice(state)
  const presence = new Presence()
  const view = transcriptPanel(setup.context, voice as never, { visible: () => true, presence })
  setup.renderer.root.add(view.root)
  const frame = async () => {
    view.draw(Date.now())
    await setup.renderOnce()
    view.draw(Date.now())
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  return { state, voice, view, presence, frame }
}

describe("the transcript panel", () => {
  test("has the character on top, the name in quotation marks, the call and its devices", async () => {
    const p = await panel({ devices: { input: "Mic", output: "Speakers" } })
    const text = await p.frame()
    expect(text).toContain("▀")
    expect(text).toContain("You can speak now")
    expect(text).toContain("“Say So” · call 1")
    expect(text).toContain("Mic → Speakers")
    expect(text.indexOf("▀")).toBeLessThan(text.indexOf("Say So"))
    expect(p.presence.any).toBe(true)
  })

  test("says who said what, and shows work and notices", async () => {
    const p = await panel({
      entries: [
        said("2", "user", "run the tests"),
        said("3", "assistant", "All of them pass."),
        { id: "4", kind: "task", taskID: "t", text: "run the tests", status: "failed", detail: "exit 1", at: 0 },
        { id: "5", kind: "notice", text: "Left out", tone: "info", at: 0 },
        { id: "6", kind: "notice", text: "Audio stopped", tone: "error", at: 0 },
      ],
    })
    const text = await p.frame()
    for (const line of [
      "You  run the tests",
      "Claudia  All of them pass.",
      "▌ OpenCode · Failed",
      "▌ exit 1",
      "· Left out",
      "! Audio stopped",
    ])
      expect(text).toContain(line)
  })

  test("follows what is said as it grows, and drops what is gone", async () => {
    const p = await panel({ entries: [said("1", "user", "half a", { final: false })] })
    expect(await p.frame()).toContain("half a ▖".slice(0, 6))
    p.state.entries = [said("1", "user", "half a sentence")]
    p.state.revision++
    expect(await p.frame()).toContain("half a sentence")
    p.state.entries = []
    p.state.revision++
    expect(await p.frame()).not.toContain("half a sentence")
  })

  test("says how to start a call when there has been none", async () => {
    const p = await panel({ phase: "idle", call: undefined, sessionID: undefined })
    const text = await p.frame()
    expect(text).toContain("No call yet")
    expect(text).toContain("/voice")
    expect(text).toContain("ctrl+x v")
    expect(p.presence.any).toBe(false)
  })

  test("keeps the character for a call that failed", async () => {
    const p = await panel({ phase: "error", error: "closed" })
    const text = await p.frame()
    expect(text).toContain("▀")
    expect(text).toContain("The call failed")
  })

  test("animates while a call is on or words are still arriving, and rests after", async () => {
    const p = await panel()
    await p.frame()
    expect(p.view.draw(Date.now())).toBeDefined()
    p.state.phase = "idle"
    p.state.entries = [said("1", "user", "done")]
    p.state.revision++
    await p.frame()
    expect(p.view.draw(Date.now())).toBeUndefined()
  })
})

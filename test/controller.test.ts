import { afterEach, describe, expect, jest, mock, test } from "bun:test"

import { VoiceController } from "../src/tui/controller"
import { deferred, terminal } from "./support/plugin"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
  mock.restore()
  jest.useRealTimers()
})

function controller() {
  jest.useFakeTimers()
  const host = terminal()
  const voice = new VoiceController(host.context, {})
  cleanups.push(() => voice.dispose())
  return { ...host, voice }
}

describe("a call from the terminal", () => {
  test("puts the model on the session first, then starts on the session's location", async () => {
    const h = controller()
    await h.voice.start("main", h.model)
    expect(h.session.switchModel).toHaveBeenCalledWith({ sessionID: "main", model: h.model })
    expect(h.rpc.start.mock.calls[0]).toEqual([
      expect.objectContaining({ sessionID: "main" }),
      { location: h.location },
    ])
    expect(h.voice.state.phase).toBe("live")
    expect(h.helper.connect).toHaveBeenCalledWith(h.call.url, h.call.token)
  })

  test("says so, and opens nothing, when the model cannot be put on the session", async () => {
    const h = controller()
    h.session.switchModel.mockRejectedValue(new Error("session unavailable"))
    await h.voice.start("main", h.model)
    expect(h.voice.state.error).toBe("session unavailable")
    expect(h.spawn).not.toHaveBeenCalled()
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Say So", variant: "error" }))
  })

  test("shows over whichever session is on screen while it is on", async () => {
    const h = controller()
    expect(h.voice.shows("main")).toBe(false)
    await h.voice.start("main", undefined)
    expect(h.voice.shows("another")).toBe(true)
    expect(h.voice.shows(undefined)).toBe(false)
    expect(h.voice.failed("main")).toBe(false)
  })

  test("that failed is still the session's to read", async () => {
    const h = controller()
    h.helper.start.mockRejectedValue(new Error("no input device"))
    await h.voice.start("main", undefined)
    expect(h.voice.shows("main")).toBe(false)
    expect(h.voice.failed("main")).toBe(true)
    expect(h.voice.failed("another")).toBe(false)
  })

  test("tells the server the session on screen, what to do with a draft, and the mute", async () => {
    const h = controller()
    await h.voice.start("main", undefined)
    h.voice.screen("other")
    h.events.draft({ data: { callID: "call", id: "d", state: "holding", text: "words" } })
    await h.voice.draft("send")
    h.voice.toggleMute()
    for (let turn = 0; turn < 10; turn++) {
      // oxlint-disable-next-line no-await-in-loop
      await Promise.resolve()
    }
    expect(h.rpc.screen).toHaveBeenCalledWith({ callID: "call", sessionID: "other" }, { location: h.location })
    expect(h.rpc.draft).toHaveBeenCalledWith({ callID: "call", action: "send", id: "d" }, { location: h.location })
    expect(h.rpc.mute).toHaveBeenCalledWith({ callID: "call", muted: true }, { location: h.location })
    expect(h.helper.mute).toHaveBeenCalledWith(true)
  })

  test("creates nothing after it is disposed of", async () => {
    const h = controller()
    const pending = deferred()
    h.session.switchModel.mockImplementation(() => pending.promise)
    const starting = h.voice.start("main", h.model)
    await h.voice.dispose()
    pending.resolve()
    await starting
    expect(h.spawn).not.toHaveBeenCalled()
    expect(h.rpc.start).not.toHaveBeenCalled()
  })

  test("names the command that builds a missing helper", async () => {
    const h = controller()
    h.find.mockRestore()
    const previous = process.env.OPENCODE_SAYSO_HOST
    process.env.OPENCODE_SAYSO_HOST = "/nonexistent/helper"
    try {
      await h.voice.start("main", undefined)
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_SAYSO_HOST
      else process.env.OPENCODE_SAYSO_HOST = previous
    }
    expect(h.voice.state.error).toContain("cargo build --release")
    expect(h.rpc.start).not.toHaveBeenCalled()
  })
})

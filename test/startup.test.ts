import { afterEach, describe, expect, jest, mock, test } from "bun:test"

import { deferred, terminal } from "./support/plugin"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
  mock.restore()
  jest.useRealTimers()
})

async function start(options: Parameters<typeof terminal>[0] = {}) {
  jest.useFakeTimers()
  const host = terminal(options)
  const plugin = await host.load()
  cleanups.push(plugin.dispose)
  return { ...host, ...plugin }
}

/** Lets what is waiting on promises go on, and the wait for a new session's prompt look again. */
async function settle() {
  for (let turn = 0; turn < 20; turn++) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve()
  }
  jest.advanceTimersByTime(25)
}

test("the plugin takes its places in the terminal", async () => {
  const h = await start()
  expect(h.slots).toEqual([
    "app",
    "session.composer.top",
    "session.panel",
    "sidebar.content",
    "prompt.footer.status",
    "home.footer.status",
  ])
})

describe("the transcript panel", () => {
  test("stays closed when a call starts, and opens and closes on request", async () => {
    const h = await start()
    await h.run("sayso.toggle")
    expect(h.rpc.start).toHaveBeenCalledTimes(1)
    expect(h.panel.open).not.toHaveBeenCalled()
    await h.run("sayso.panel")
    expect(h.panel.current()?.name).toBe("sayso.transcript")
    await h.run("sayso.panel")
    expect(h.panel.current()).toBeUndefined()
  })

  test("opens with the call when asked for in the options, in a wide terminal only", async () => {
    const wide = await start({ plugin: { panel: true } })
    await wide.run("sayso.toggle")
    expect(wide.panel.open).toHaveBeenCalledTimes(1)

    const narrow = await start({ plugin: { panel: true } })
    narrow.renderer.terminalWidth = 139
    await narrow.run("sayso.toggle")
    expect(narrow.panel.open).not.toHaveBeenCalled()
  })

  test("gives the keyboard back to the prompt", async () => {
    const h = await start()
    const prompt = h.renderer.currentFocusedEditor
    await h.run("sayso.panel")
    jest.advanceTimersByTime(1)
    expect(h.renderer.focusRenderable).toHaveBeenCalledWith(prompt)
  })

  test("closes when the call ends well, and says why it cannot open without a session", async () => {
    const h = await start()
    await h.run("sayso.toggle")
    await h.run("sayso.panel")
    await h.run("sayso.stop")
    await settle()
    expect(h.panel.current()).toBeUndefined()

    h.panel.open.mockReturnValue(false)
    await h.run("sayso.panel")
    expect(h.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Say So", variant: "info" }))
  })
})

describe("starting and ending", () => {
  test("the same command starts a call and ends it", async () => {
    const h = await start()
    await h.run("sayso.toggle")
    await h.run("sayso.toggle")
    await settle()
    expect(h.rpc.start).toHaveBeenCalledTimes(1)
    expect(h.rpc.stop).toHaveBeenCalledTimes(1)
  })

  test("uses the voice of the Grok engine in the options, or the one picked", async () => {
    const h = await start({ plugin: { engines: [{ kind: "grok", voice: "rex" }] } })
    await h.run("sayso.toggle")
    expect(h.rpc.start.mock.calls[0][0]).toMatchObject({ sessionID: "main", voice: "rex" })
    h.select.mockResolvedValue("eve")
    await h.run("sayso.voice")
    expect(h.select).toHaveBeenCalledWith(expect.objectContaining({ title: "Say So" }))
    expect(h.rpc.stop).toHaveBeenCalledTimes(1)
    expect(h.rpc.start.mock.calls[1][0]).toMatchObject({ voice: "eve" })
  })

  test("from the home screen makes a session with the model that was chosen then", async () => {
    const h = await start({ home: true })
    const created = deferred<{ id: string }>()
    h.session.create.mockImplementation(() => created.promise)
    const starting = h.run("sayso.toggle")
    h.selected.mockReturnValue({ providerID: "other", modelID: "other" })
    created.resolve({ id: "created" })
    await settle()
    await starting
    expect(h.session.create).toHaveBeenCalledWith({ location: h.location, model: h.model })
    expect(h.navigate).toHaveBeenCalledWith({ type: "session", sessionID: "created" })
    expect(h.session.switchModel).toHaveBeenCalledWith({ sessionID: "created", model: h.model })
    expect(h.rpc.start.mock.calls[0][0]).toMatchObject({ sessionID: "created" })
  })

  test("with no model chosen leaves the session its own", async () => {
    const h = await start({ home: true })
    h.selected.mockReturnValue(undefined)
    const starting = h.run("sayso.toggle")
    await settle()
    await starting
    expect(h.session.create).toHaveBeenCalledWith({ location: h.location })
    expect(h.session.switchModel).not.toHaveBeenCalled()
  })

  test("says when no session could be made", async () => {
    const h = await start({ home: true })
    h.session.create.mockRejectedValue(new Error("server down"))
    await h.run("sayso.toggle")
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Couldn't start a new session: server down", variant: "error" }),
    )
    expect(h.rpc.start).not.toHaveBeenCalled()
  })

  test("is given up when the new session is left before the call starts", async () => {
    const h = await start({ home: true })
    h.navigate.mockImplementation(() => h.go({ type: "session", sessionID: "other" }))
    const starting = h.run("sayso.toggle")
    await settle()
    jest.advanceTimersByTime(2_000)
    await starting
    expect(h.session.switchModel).not.toHaveBeenCalled()
    expect(h.rpc.start).not.toHaveBeenCalled()
  })

  test.each(["sayso.stop", "the plugin going"])("is given up for good by %s", async (how) => {
    const h = await start({ home: true })
    const created = deferred<{ id: string }>()
    h.session.create.mockImplementation(() => created.promise)
    const starting = h.run("sayso.toggle")
    await (how === "sayso.stop" ? h.run("sayso.stop") : h.dispose())
    created.resolve({ id: "created" })
    await starting
    expect(h.navigate).not.toHaveBeenCalled()
    expect(h.spawn).not.toHaveBeenCalled()
    expect(h.rpc.start).not.toHaveBeenCalled()
  })

  test("a second start while the first is being prepared does nothing", async () => {
    const h = await start({ home: true })
    const created = deferred<{ id: string }>()
    h.session.create.mockImplementation(() => created.promise)
    h.select.mockResolvedValue(undefined)
    const starting = h.run("sayso.toggle")
    await h.run("sayso.voice")
    created.resolve({ id: "created" })
    await settle()
    await starting
    expect(h.session.create).toHaveBeenCalledTimes(1)
    expect(h.rpc.start).toHaveBeenCalledTimes(1)
  })
})

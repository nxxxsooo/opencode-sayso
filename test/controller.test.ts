import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test"

import type { MicrophoneAccess } from "../gui/call/helper"
import { VoiceController } from "../src/tui/controller"
import * as helpers from "../src/tui/helper"
import { createTuiPlugin } from "../src/tui/index"
import type { Core } from "../src/tui/ui"

type Context = ConstructorParameters<typeof VoiceController>[0]
type Selection = NonNullable<ReturnType<Context["ui"]["model"]["current"]>>

const cleanups: Array<() => void | Promise<void>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
  mock.restore()
  jest.useRealTimers()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function fixture(home = false) {
  jest.useFakeTimers()
  const selected = { providerID: "openai", modelID: "reasoner", variant: "high" }
  const model = { providerID: "openai", id: "reasoner", variant: "high" }
  const selection = jest.fn((): Selection | undefined => selected)
  const location = { directory: "/project" }
  const call = {
    callID: "call",
    previous: [],
    url: "ws://127.0.0.1:1/",
    token: "one-time-token",
    voice: "claudia",
    model: "grok-voice-latest",
    call: 1,
  }
  const events: Record<string, (event: { data: Record<string, unknown> }) => void> = {}
  const rpc = {
    events: {
      on: (name: string, handler: (event: { data: Record<string, unknown> }) => void) => {
        events[name] = handler
        return () => {}
      },
    },
    start: jest.fn(async () => call),
    stop: jest.fn(async () => ({ stopped: true })),
    alive: jest.fn(async () => ({ active: true })),
  }
  const session = {
    create: jest.fn(async () => ({ id: "created" })),
    switchModel: jest.fn(async () => {}),
  }
  const find = spyOn(helpers, "findHelper").mockReturnValue("fake")
  const helper = {
    access: jest.fn(async (): Promise<MicrophoneAccess> => ({ microphone: "allowed", app: "Terminal" })),
    start: jest.fn(async () => {}),
    connect: jest.fn(async () => {}),
    close: jest.fn(async () => {}),
    kill: jest.fn(() => {}),
  }
  const callbacks: helpers.HelperCallbacks[] = []
  const constructors = helpers as unknown as {
    HelperProcess: (binary: string, hooks?: helpers.HelperCallbacks) => helpers.HelperProcess
  }
  const spawn = spyOn(constructors, "HelperProcess").mockImplementation(function (_binary, hooks) {
    callbacks.push(hooks ?? {})
    return { ...helper } as unknown as helpers.HelperProcess
  })
  let route: { type: "home" } | { type: "session"; sessionID: string } = home
    ? { type: "home" }
    : { type: "session", sessionID: "main" }
  const renderer = {
    terminalWidth: 200,
    currentFocusedEditor: { isDestroyed: false },
    focusRenderable: jest.fn(),
  }
  const commands: Array<{ id: string; run: () => Promise<void> }> = []
  const navigate = jest.fn((next: typeof route) => {
    route = next
    renderer.currentFocusedEditor = { isDestroyed: false }
  })
  const panel = { current: () => undefined, close: jest.fn(), open: jest.fn(() => true) }
  const toast = jest.fn()
  const context = {
    options: { panel: home },
    data: { session: { get: () => ({ location }) }, location: { default: () => location } },
    renderer,
    keymap: {
      shortcuts: () => [],
      layer: (read: () => { commands: typeof commands }) => commands.push(...read().commands),
    },
    ui: {
      model: { current: selection },
      router: { current: () => route, navigate },
      panel,
      toast: { show: toast },
      slot: (slot: { append?: string; render: () => void }) => {
        if (slot.append === "app") slot.render()
        return () => {}
      },
    },
    client: { session, rpc: () => rpc },
  } as unknown as Context
  const controller = new VoiceController(context, {})
  cleanups.push(() => controller.dispose())
  return {
    context,
    controller,
    model,
    selected,
    selection,
    location,
    call,
    rpc,
    events,
    session,
    find,
    helper,
    callbacks,
    spawn,
    navigate,
    panel,
    renderer,
    toast,
    commands,
    route: (next: typeof route) => {
      route = next
    },
  }
}

async function plugin(f: ReturnType<typeof fixture>) {
  const cleanup = await createTuiPlugin({} as Core).setup(f.context)
  if (typeof cleanup !== "function") throw new Error("Missing plugin cleanup")
  cleanups.push(cleanup)
  const run = (id: string) => {
    const command = f.commands.find((item) => item.id === id)
    if (!command) throw new Error(`Missing command: ${id}`)
    return command.run()
  }
  return { run, dispose: cleanup }
}

describe("the transcript panel", () => {
  test("opens by itself with the call in a wide terminal", async () => {
    const f = fixture(true)
    f.route({ type: "session", sessionID: "main" })
    const { run: command } = await plugin(f)
    await command("sayso.toggle")
    expect(f.rpc.start).toHaveBeenCalledTimes(1)
    expect(f.panel.open).toHaveBeenCalledTimes(1)
  })

  test("stays closed in a narrow terminal, where it would cover the session", async () => {
    const f = fixture(true)
    f.route({ type: "session", sessionID: "main" })
    f.renderer.terminalWidth = 139
    const { run: command } = await plugin(f)
    await command("sayso.toggle")
    expect(f.rpc.start).toHaveBeenCalledTimes(1)
    expect(f.panel.open).not.toHaveBeenCalled()
  })
})

describe("voice model during Home startup", () => {
  test("uses one copied selection for creation and persistence across navigation", async () => {
    const f = fixture(true)
    const { run: command } = await plugin(f)
    const created = deferred<{ id: string }>()
    f.session.create.mockImplementation(() => created.promise)
    const starting = command("sayso.toggle")
    f.selected.providerID = "other"
    f.selected.modelID = "other-model"
    f.selected.variant = "low"
    created.resolve({ id: "created" })
    await created.promise
    jest.advanceTimersByTime(25)
    await starting
    expect(f.selection).toHaveBeenCalledTimes(1)
    expect(f.session.create).toHaveBeenCalledWith({ location: f.location, model: f.model })
    expect(f.session.switchModel).toHaveBeenCalledWith({ sessionID: "created", model: f.model })
    expect(f.panel.open).toHaveBeenCalledTimes(1)
    expect(f.rpc.start).toHaveBeenCalledWith(
      { sessionID: "created", voice: undefined, fresh: false },
      { location: f.location },
    )
  })

  test("does not start or persist another session's model after leaving the created session", async () => {
    const f = fixture(true)
    const { run: command } = await plugin(f)
    f.navigate.mockImplementation(() => {
      f.route({ type: "session", sessionID: "other" })
      f.selection.mockReturnValue({ providerID: "other", modelID: "other-model" })
    })
    const starting = command("sayso.toggle")
    await Promise.resolve()
    jest.advanceTimersByTime(2_000)
    await starting
    expect(f.selection).toHaveBeenCalledTimes(1)
    expect(f.session.switchModel).not.toHaveBeenCalled()
    expect(f.find).not.toHaveBeenCalled()
    expect(f.rpc.start).not.toHaveBeenCalled()
    expect(f.panel.open).not.toHaveBeenCalled()
  })

  test("starts with the default model when no selection is available", async () => {
    const f = fixture(true)
    const { run: command } = await plugin(f)
    f.selection.mockReturnValue(undefined)
    const starting = command("sayso.toggle")
    await Promise.resolve()
    jest.advanceTimersByTime(25)
    await starting
    expect(f.session.create).toHaveBeenCalledWith({ location: f.location })
    expect(f.session.switchModel).not.toHaveBeenCalled()
    expect(f.find).toHaveBeenCalledTimes(1)
    expect(f.helper.connect).toHaveBeenCalledWith(f.call.url, f.call.token)
    expect(f.rpc.start).toHaveBeenCalledWith(
      { sessionID: "created", voice: undefined, fresh: false },
      { location: f.location },
    )
  })
})

describe("voice startup cancellation", () => {
  test("allows a retry before the cancelled model sync settles", async () => {
    const f = fixture()
    const reached = deferred<void>()
    const resume = deferred<void>()
    let syncs = 0
    f.session.switchModel.mockImplementation(async () => {
      syncs++
      if (syncs === 1) {
        reached.resolve()
        await resume.promise
      }
    })

    const first = f.controller.start("main", f.model)
    await reached.promise
    await f.controller.stop()
    await f.controller.start("main", f.model)
    expect(f.controller.state.phase).toBe("live")

    resume.resolve()
    await first
    expect(f.controller.state.phase).toBe("live")
    expect(f.rpc.start).toHaveBeenCalledTimes(1)
  })

  test.each(["model", "devices", "call", "connect"] as const)(
    "stop invalidates an attempt waiting for %s",
    async (stage) => {
      const f = fixture()
      const reached = deferred<void>()
      const resume = deferred<void>()
      const wait = async () => {
        reached.resolve()
        await resume.promise
      }
      if (stage === "model") f.session.switchModel.mockImplementation(wait)
      if (stage === "devices") f.helper.start.mockImplementation(wait)
      if (stage === "call")
        f.rpc.start.mockImplementation(async () => {
          await wait()
          return f.call
        })
      if (stage === "connect") f.helper.connect.mockImplementation(wait)
      const starting = f.controller.start("main", f.model)
      await reached.promise
      await f.controller.stop()
      const revision = f.controller.state.revision
      const notices = f.toast.mock.calls.length
      resume.resolve()
      await starting
      expect(f.controller.state.phase).toBe("idle")
      expect(f.controller.state.revision).toBe(revision)
      expect(f.toast).toHaveBeenCalledTimes(notices)
      if (stage === "model") {
        expect(f.spawn).not.toHaveBeenCalled()
        expect(f.rpc.start).not.toHaveBeenCalled()
      } else {
        // The devices open while Grok connects, so a call exists and must be stopped.
        expect(f.helper.close).toHaveBeenCalledTimes(1)
        expect(f.rpc.stop).toHaveBeenCalledWith({ callID: f.call.callID }, { location: f.location })
      }
      if (stage !== "connect") expect(f.helper.connect).not.toHaveBeenCalled()
      jest.advanceTimersByTime(5_000)
      expect(f.rpc.alive).not.toHaveBeenCalled()
      await f.controller.start("main", f.model)
      expect(f.controller.state.phase).toBe("live")
    },
  )

  test("dispose prevents a pending model sync and all subsequent starts from creating resources", async () => {
    const f = fixture()
    const pending = deferred<void>()
    f.session.switchModel.mockImplementation(() => pending.promise)
    const starting = f.controller.start("main", f.model)
    await f.controller.dispose()
    pending.resolve()
    await starting
    await f.controller.start("main", f.model)
    expect(f.session.switchModel).toHaveBeenCalledTimes(1)
    expect(f.find).not.toHaveBeenCalled()
    expect(f.spawn).not.toHaveBeenCalled()
    expect(f.rpc.start).not.toHaveBeenCalled()
    expect(f.controller.state.phase).toBe("idle")
  })

  test("ignores a cancelled attempt's late rejection", async () => {
    const f = fixture()
    const pending = deferred<void>()
    f.session.switchModel.mockImplementation(() => pending.promise)
    const starting = f.controller.start("main", f.model)
    await f.controller.stop()
    const notices = f.toast.mock.calls.length
    pending.reject(new Error("late failure"))
    await starting
    expect(f.controller.state.error).toBeUndefined()
    expect(f.toast).toHaveBeenCalledTimes(notices)
    expect(f.find).not.toHaveBeenCalled()
  })

  test("a persistence failure is visible and cannot start the helper", async () => {
    const f = fixture()
    f.session.switchModel.mockRejectedValue(new Error("session unavailable"))
    await f.controller.start("main", f.model)
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toBe("session unavailable")
    expect(f.find).not.toHaveBeenCalled()
    expect(f.rpc.start).not.toHaveBeenCalled()
    expect(f.toast).toHaveBeenCalledWith(expect.objectContaining({ message: "session unavailable", variant: "error" }))
  })

  test("callbacks from an old helper cannot affect the next call", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    const old = f.callbacks[0]
    await f.controller.stop()
    await f.controller.start("main", f.model)
    const revision = f.controller.state.revision
    old.onEvent?.({ type: "warning", message: "late warning" })
    old.onEvent?.({ type: "audio", input: { name: "old microphone" } })
    old.onEvent?.({ type: "error", fatal: true, message: "late failure" })
    old.onExit?.(1, "late exit")
    expect(f.controller.state.phase).toBe("live")
    expect(f.controller.state.revision).toBe(revision)
    expect(f.helper.close).toHaveBeenCalledTimes(1)
  })
})

describe("Home preparation cancellation", () => {
  test("voice-new during session creation starts a fresh attempt", async () => {
    const f = fixture(true)
    const { run: command } = await plugin(f)
    const firstCreated = deferred<{ id: string }>()
    let creates = 0
    f.session.create.mockImplementation(() => {
      creates++
      return creates === 1 ? firstCreated.promise : Promise.resolve({ id: "second" })
    })

    const first = command("sayso.toggle")
    await Promise.resolve()
    const restart = command("sayso.new")
    await Promise.resolve()
    await Promise.resolve()
    jest.advanceTimersByTime(25)
    await restart
    expect(f.session.create).toHaveBeenCalledTimes(2)
    expect(f.session.switchModel).toHaveBeenCalledWith({ sessionID: "second", model: f.model })
    expect(f.rpc.start).toHaveBeenCalledTimes(1)
    expect(f.rpc.start).toHaveBeenCalledWith(
      { sessionID: "second", voice: undefined, fresh: true },
      { location: f.location },
    )

    firstCreated.resolve({ id: "first" })
    await first
    expect(f.navigate).toHaveBeenCalledTimes(1)
    expect(f.navigate).toHaveBeenCalledWith({ type: "session", sessionID: "second" })
  })

  test.each(["stop", "dispose"] as const)("%s during creation prevents late navigation and startup", async (action) => {
    const f = fixture(true)
    const { run: command, dispose } = await plugin(f)
    const created = deferred<{ id: string }>()
    f.session.create.mockImplementation(() => created.promise)
    const starting = command("sayso.toggle")
    if (action === "stop") await command("sayso.stop")
    else await dispose()
    created.resolve({ id: "created" })
    await starting
    expect(f.navigate).not.toHaveBeenCalled()
    expect(f.panel.open).not.toHaveBeenCalled()
    expect(f.session.switchModel).not.toHaveBeenCalled()
    expect(f.find).not.toHaveBeenCalled()
    if (action === "dispose") {
      await command("sayso.toggle")
      expect(f.session.create).toHaveBeenCalledTimes(1)
    }
  })

  test("stop while waiting for focus prevents model persistence and helper startup", async () => {
    const f = fixture(true)
    const { run: command } = await plugin(f)
    const starting = command("sayso.toggle")
    await Promise.resolve()
    expect(f.navigate).toHaveBeenCalled()
    await command("sayso.stop")
    jest.advanceTimersByTime(25)
    await starting
    expect(f.session.switchModel).not.toHaveBeenCalled()
    expect(f.spawn).not.toHaveBeenCalled()
    expect(f.rpc.start).not.toHaveBeenCalled()
  })
})

/** One heartbeat interval, and time for the RPC it sends to settle. */
async function beat() {
  jest.advanceTimersByTime(5_000)
  for (let turn = 0; turn < 10; turn++) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve()
  }
}

/** A heartbeat to a server that is not there. */
async function down(): Promise<{ active: boolean }> {
  throw new Error("connect ECONNREFUSED")
}

describe("failures during a call", () => {
  test("a helper that was never built is reported with the command that builds it", async () => {
    const f = fixture()
    f.find.mockRestore()
    const previous = process.env.OPENCODE_SAYSO_HOST
    process.env.OPENCODE_SAYSO_HOST = "/nonexistent/opencode-sayso-host"
    try {
      await f.controller.start("main", f.model)
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_SAYSO_HOST
      else process.env.OPENCODE_SAYSO_HOST = previous
    }
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toContain('or run "cargo build --release" in ')
    expect(f.spawn).not.toHaveBeenCalled()
    expect(f.rpc.start).not.toHaveBeenCalled()
  })

  test("a microphone that cannot be opened stops the call that was starting", async () => {
    const f = fixture()
    f.helper.start.mockRejectedValue(new Error("no input device"))
    await f.controller.start("main", f.model)
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toBe("no input device")
    expect(f.rpc.stop).toHaveBeenCalledWith({ callID: f.call.callID }, { location: f.location })
    expect(f.helper.connect).not.toHaveBeenCalled()
    expect(f.helper.close).toHaveBeenCalledTimes(1)
  })

  test("a refused call closes the helper and shows the server's reason", async () => {
    const f = fixture()
    f.rpc.start.mockRejectedValue({ data: { message: "Grok rejected the key or sign-in (401)" } })
    await f.controller.start("main", f.model)
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toBe("Grok rejected the key or sign-in (401)")
    expect(f.helper.close).toHaveBeenCalledTimes(1)
    expect(f.rpc.stop).not.toHaveBeenCalled()
  })

  test("the helper crashing ends the call on the server and says why", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    f.callbacks[0].onExit?.(101, "thread 'audio-engine' panicked\nstream error")
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(f.rpc.stop).toHaveBeenCalledWith({ callID: f.call.callID }, { location: f.location })
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toBe("Audio stopped unexpectedly: stream error")
    jest.advanceTimersByTime(10_000)
    expect(f.rpc.alive).not.toHaveBeenCalled()
  })

  test("a lost audio link shows the server's reason when it arrives in time", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    f.callbacks[0].onEvent?.({ type: "disconnected" })
    f.events.state({
      data: { callID: "call", state: "error", message: "The connection to Grok dropped: closed (1006)" },
    })
    await Promise.resolve()
    await Promise.resolve()
    jest.advanceTimersByTime(2_000)
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toBe("The connection to Grok dropped: closed (1006)")
    expect(f.helper.close).toHaveBeenCalledTimes(1)
    expect(f.rpc.stop).not.toHaveBeenCalled()
  })

  test("a lost audio link with no word from the server stops the call anyway", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    f.callbacks[0].onEvent?.({ type: "disconnected" })
    jest.advanceTimersByTime(1_999)
    expect(f.controller.state.phase).toBe("live")
    jest.advanceTimersByTime(1)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(f.rpc.stop).toHaveBeenCalledTimes(1)
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toBe("The audio link to OpenCode closed")
  })

  test("several failed heartbeats in a row end the call, release the microphone and say why", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    // A blip is not the end: two misses, then the server answers again.
    f.rpc.alive.mockImplementation(down)
    await beat()
    await beat()
    f.rpc.alive.mockImplementation(async () => ({ active: true }))
    await beat()
    f.rpc.alive.mockImplementation(down)
    await beat()
    await beat()
    expect(f.controller.state.phase).toBe("live")
    expect(f.helper.close).not.toHaveBeenCalled()

    await beat()
    expect(f.controller.state.phase).toBe("error")
    expect(f.controller.state.error).toBe(
      "Lost contact with the OpenCode server, so the call was ended. Start it again once the server is back.",
    )
    // Closing the helper is what releases the microphone and lets other audio back up.
    expect(f.helper.close).toHaveBeenCalledTimes(1)
    expect(f.toast).toHaveBeenLastCalledWith(expect.objectContaining({ variant: "error" }))
    // The server is told too, in case it can still hear.
    expect(f.rpc.stop).toHaveBeenCalledWith({ callID: f.call.callID }, { location: f.location })
    const beats = f.rpc.alive.mock.calls.length
    await beat()
    expect(f.rpc.alive).toHaveBeenCalledTimes(beats)
  })

  test("heartbeats that never come back count as failed", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    f.rpc.alive.mockImplementation(() => new Promise<{ active: boolean }>(() => {}))
    await beat()
    await beat()
    await beat()
    expect(f.controller.state.phase).toBe("live")
    await beat()
    expect(f.controller.state.phase).toBe("error")
    expect(f.helper.close).toHaveBeenCalledTimes(1)
  })

  test("events for another call are ignored", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    f.events.state({ data: { callID: "someone-else", state: "error", message: "nope" } })
    f.events.notice({ data: { callID: "someone-else", message: "nope" } })
    expect(f.controller.state.phase).toBe("live")
    expect(JSON.stringify(f.controller.state.entries)).not.toContain("nope")
  })
})

function turns(f: ReturnType<typeof fixture>) {
  return f.controller.state.entries.flatMap((entry) =>
    entry.kind === "user" || entry.kind === "assistant"
      ? [`${entry.kind}${entry.final ? "" : "…"}: ${entry.text}`]
      : [],
  )
}

function say(f: ReturnType<typeof fixture>, role: string, text: string, final: boolean) {
  f.events.transcript({ data: { callID: "call", role, text, final } })
}

describe("transcript", () => {
  test("each update replaces the open turn with the whole text so far", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    say(f, "user", "帮我在...", false)
    say(f, "user", "帮我在项目里创建", false)
    expect(turns(f)).toEqual(["user…: 帮我在项目里创建"])
    say(f, "user", "帮我在项目里创建 hello.txt。", true)
    say(f, "assistant", "好的，", false)
    say(f, "assistant", "好的，马上。", false)
    say(f, "assistant", "好的，马上。", true)
    expect(turns(f)).toEqual(["user: 帮我在项目里创建 hello.txt。", "assistant: 好的，马上。"])
  })

  test("a reply that was interrupted before it was heard disappears", async () => {
    const f = fixture()
    await f.controller.start("main", f.model)
    say(f, "assistant", "任务完成了。", false)
    say(f, "assistant", "", true)
    say(f, "user", "", true)
    expect(turns(f)).toEqual([])
  })
})

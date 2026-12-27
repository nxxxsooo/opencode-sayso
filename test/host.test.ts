import { describe, expect, test } from "bun:test"

import { CallCore } from "../gui/call/core"
import { english } from "../gui/call/messages"
import { callable, createHost, type Desk, type DeskProcess, type RpcResponse } from "../gui/host"
import { LOCATION, STARTED, fakeTimers, settle } from "./support/call"

const HELPER = "/plugins/opencode-sayso/native/target/release/opencode-sayso-host"

/** The desktop app as the plugin sees it, with a helper that answers like the real one. */
function desk(options: { status?: Record<string, unknown>; translate?: Desk["translate"]; watching?: boolean } = {}) {
  const clock = fakeTimers()
  const requests: { method: string; input: unknown; directory?: string }[] = []
  const toasts: string[] = []
  const spawned: string[] = []
  const written: Record<string, unknown>[] = []
  const answers: Record<string, RpcResponse | (() => RpcResponse)> = {
    status: { ok: true, status: 200, json: { output: { signedIn: true, helper: HELPER, ...options.status } } },
    start: { ok: true, status: 200, json: { output: STARTED } },
    alive: { ok: true, status: 200, json: { output: { active: true } } },
    stop: { ok: true, status: 200, json: { output: { stopped: true } } },
  }
  let listener: ((type: string, data: unknown) => void) | undefined
  let subscribed = ""
  const child = {
    running: false,
    killed: 0,
    output: (_stream: string, _text: string) => {},
    exit: (_exit: { code?: number; error?: string }) => {},
    /** What the helper does with a command; replaced to misbehave. */
    react(command: Record<string, unknown>) {
      if (command.type === "access") child.say({ type: "access", microphone: "allowed", app: "OpenCode" })
      if (command.type === "start") child.say({ type: "audio", input: { name: "Mic" }, output: { name: "Speakers" } })
      if (command.type === "connect") child.say({ type: "connected" })
      if (command.type === "close") child.end({ code: 0 })
    },
    say: (event: Record<string, unknown>) => child.output("stdout", JSON.stringify(event)),
    end(exit: { code?: number; error?: string }) {
      child.running = false
      child.exit(exit)
    },
  }
  const made = createHost({
    async rpc(method, input, directory) {
      requests.push({ method, input, directory })
      const answer = answers[method] ?? { ok: false, status: 404 }
      return typeof answer === "function" ? answer() : answer
    },
    events(prefix, next) {
      subscribed = prefix
      listener = next
      return () => {
        listener = undefined
      }
    },
    spawn(program): DeskProcess {
      spawned.push(program)
      child.running = true
      // The real helper announces itself as soon as it is up.
      queueMicrotask(() => child.say({ type: "ready", protocol: 2 }))
      return {
        write(text) {
          if (!child.running) return false
          const command = JSON.parse(text) as Record<string, unknown>
          written.push(command)
          child.react(command)
          return true
        },
        kill() {
          child.killed++
          child.end({})
        },
        onOutput: (next) => void (child.output = next),
        onExit: (next) => void (child.exit = next),
      }
    },
    translate: options.translate ?? (() => undefined),
    toast: (message) => void toasts.push(message),
    watching: () => options.watching ?? false,
    timers: clock.timers,
  })
  const core = new CallCore(made.host)
  const start = () =>
    core.start({ sessionID: "main", location: LOCATION, voice: "claudia", prepare: () => made.prepare(LOCATION) })
  return {
    ...made,
    core,
    start,
    clock,
    requests,
    answers,
    toasts,
    spawned,
    written,
    child,
    subscribed: () => subscribed,
    listening: () => listener !== undefined,
    event: (type: string, data: unknown) => listener?.(type, data),
  }
}

describe("a call from the desktop app", () => {
  test("asks the server part for the helper, starts it itself, and connects it", async () => {
    const f = desk()
    await f.start()
    expect(f.core.state.phase).toBe("live")
    expect(f.spawned).toEqual([HELPER])
    expect(f.requests.map((request) => request.method)).toEqual(["status", "start"])
    expect(f.requests.every((request) => request.directory === "/project")).toBe(true)
    expect(f.requests[1].input).toEqual({ sessionID: "main", voice: "claudia", fresh: undefined })
    // The microphone is the real one: nothing names a file. The token goes over stdin.
    expect(f.written).toEqual([
      { type: "access" },
      { type: "start" },
      { type: "connect", url: STARTED.url, token: STARTED.token },
    ])
    expect(f.core.state.devices).toEqual({ input: "Mic", output: "Speakers" })
  })

  test("says in its own words that the voice service is not there, not in the server's", async () => {
    const f = desk()
    f.answers.start = {
      ok: false,
      status: 400,
      json: { _tag: "RpcError", type: "unavailable", message: "whisper at 10.0.0.1: Unable to connect" },
    }
    await f.start()
    await settle()
    expect(f.core.state.error).toBe(english("startUnavailable"))
  })

  test("follows the server's events for its call by their names", async () => {
    const f = desk()
    await f.start()
    expect(f.subscribed()).toBe("rpc.sayso.")
    f.event("rpc.sayso.transcript", { callID: "call", role: "user", text: "你好", final: true })
    f.event("rpc.sayso.transcript", { callID: "other", role: "user", text: "not ours", final: true })
    f.event("rpc.sayso.activity", "not an object")
    expect(f.core.state.entries.filter((entry) => entry.kind === "user").map((entry) => entry.text)).toEqual(["你好"])
    f.event("rpc.sayso.state", {
      callID: "call",
      state: "closed",
      message: "Moved to another window",
      code: "moved",
    })
    await settle()
    expect(f.core.state.phase).toBe("idle")
    expect(f.child.running).toBe(false)
  })

  test("speaks the app's language where it has the words, and English where it has not", async () => {
    const f = desk({
      translate: (key, variables) =>
        key === "connecting" ? "正在连接 Grok…" : key === "minutes" ? `${variables?.minutes} 分钟` : undefined,
    })
    expect(f.text("connecting")).toBe("正在连接 Grok…")
    expect(f.text("minutes", { minutes: 3 })).toBe("3 分钟")
    expect(f.text("closed")).toBe("Call closed")
  })
})

async function failed(f: ReturnType<typeof desk>) {
  await f.start()
  expect(f.core.state.phase).toBe("error")
  // Nothing was started, so nothing is left.
  expect(f.child.running).toBe(false)
  expect(f.requests.some((request) => request.method === "start")).toBe(false)
  expect(f.clock.pending()).toBe(0)
  return f.core.state.error
}

describe("what the desktop app says in a toast", () => {
  test("a dropped connection is said even where the strip shows the call connecting", async () => {
    const f = desk({ watching: true })
    f.host.toast("The connection to Grok dropped: closed (1006). Reconnecting…", "reconnecting")
    expect(f.toasts).toEqual(["The connection to Grok dropped: closed (1006). Reconnecting…"])
  })

  test("that its call replaced one in another window", async () => {
    const f = desk({ watching: true })
    f.answers.start = { ok: true, status: 200, json: { output: { ...STARTED, moved: true } } }
    await f.start()
    expect(f.toasts).toEqual(["This call replaced the one in another window."])
  })

  test("that its call moved to another window, even with the call's session on screen", async () => {
    const f = desk({ watching: true })
    await f.start()
    f.event("rpc.sayso.state", { callID: "call", state: "closed", message: "Moved", code: "moved" })
    await settle()
    expect(f.toasts).toEqual(["Call ended (moved to another window)."])
  })

  test("a failure only when the strip that shows it is not on screen", async () => {
    for (const watching of [true, false]) {
      const f = desk({ watching })
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      await f.start()
      f.child.end({ code: 101 })
      // oxlint-disable-next-line no-await-in-loop
      await settle()
      expect(f.core.state.error).toBe("Audio stopped unexpectedly: exit code 101")
      expect(f.toasts).toEqual(watching ? [] : ["Audio stopped unexpectedly: exit code 101"])
    }
  })
})

describe("what stops a call before it starts", () => {
  test("no server part on the local server", async () => {
    const f = desk()
    f.answers.status = { ok: false, status: 404, error: "rpc sayso is not registered" }
    expect(await failed(f)).toBe(
      "The Say So plugin did not answer on this computer's OpenCode server: rpc sayso is not registered",
    )
    expect(f.spawned).toEqual([])
  })

  test("a server that does not answer at all", async () => {
    const f = desk()
    f.answers.status = { ok: false, status: 0 }
    expect(await failed(f)).toBe("The Say So plugin did not answer on this computer's OpenCode server: no answer")
  })

  test("no xAI key", async () => {
    const f = desk({ status: { signedIn: false } })
    expect(await failed(f)).toBe(
      "Say So has nothing to reach Grok with. Under Settings → Say So, set up a SuperGrok sign-in, an xAI API key or your own gateway, then call again.",
    )
    expect(f.spawned).toEqual([])
  })

  test("a helper that was never built", async () => {
    const f = desk({ status: { helper: undefined, helperMissing: 'Run "cargo build --release" in /plugins/native.' } })
    expect(await failed(f)).toBe('The audio helper cannot be started: Run "cargo build --release" in /plugins/native.')
    expect(f.spawned).toEqual([])
  })

  test("a server that names some other program", async () => {
    const f = desk({ status: { helper: "/bin/sh" } })
    expect(await failed(f)).toBe("The audio helper cannot be started: /bin/sh")
    expect(f.spawned).toEqual([])
  })

  test("a helper the system will not run", async () => {
    const f = desk()
    f.child.react = () => {}
    const starting = f.start()
    await settle()
    f.child.end({ error: "Permission denied (os error 13)" })
    await starting
    expect(f.core.state.error).toBe("Audio stopped unexpectedly: Permission denied (os error 13)")
    expect(f.requests.some((request) => request.method === "start")).toBe(false)
  })

  test("a microphone the system has turned off for the app", async () => {
    const f = desk()
    f.child.react = (command) => {
      if (command.type === "access") f.child.say({ type: "access", microphone: "denied", app: "OpenCode" })
      if (command.type === "close") f.child.end({ code: 0 })
    }
    expect(await failed(f)).toStartWith("Microphone access is turned off for OpenCode.")
    expect(f.written.map((command) => command.type)).toEqual(["access", "close"])
  })

  test("Grok refusing the call, in the server's words", async () => {
    const f = desk()
    f.answers.start = {
      ok: false,
      status: 400,
      json: { failed: "rejected", data: { message: "Grok rejected the key or sign-in (401)" } },
    }
    await f.start()
    expect(f.core.state.error).toBe("Grok rejected the key or sign-in (401)")
    expect(f.child.running).toBe(false)
  })
})

describe("what ends a call from the desktop app", () => {
  test("closing the window, disabling or reloading the plugin, quitting: the server is told and the helper closed", async () => {
    const f = desk()
    await f.start()
    await f.core.dispose()
    expect(f.requests.at(-1)).toMatchObject({ method: "stop", input: { callID: "call" } })
    expect(f.written.at(-1)).toEqual({ type: "close" })
    expect(f.child.running).toBe(false)
    expect(f.listening()).toBe(false)
    expect(f.clock.pending()).toBe(0)
  })

  test("the helper being ended from outside: the call ends and says so", async () => {
    const f = desk()
    await f.start()
    f.child.end({})
    await settle()
    expect(f.core.state.error).toBe("Audio stopped unexpectedly: it was ended")
    expect(f.requests.at(-1)).toMatchObject({ method: "stop" })
    expect(f.clock.pending()).toBe(0)
  })

  test("the helper crashing: the call ends with what it last said", async () => {
    const f = desk()
    await f.start()
    f.child.output("stderr", "thread 'audio-engine' panicked")
    f.child.output("stderr", "stream error")
    f.child.end({ code: 101 })
    await settle()
    expect(f.core.state.error).toBe("Audio stopped unexpectedly: stream error")
    expect(f.toasts).toEqual(["Audio stopped unexpectedly: stream error"])
    expect(f.requests.at(-1)).toMatchObject({ method: "stop" })
  })

  test("a helper that ignores the request to close is killed", async () => {
    const f = desk()
    await f.start()
    f.child.react = () => {}
    const stopping = f.core.stop()
    await settle()
    await f.clock.advance(3_000)
    await stopping
    expect(f.child.killed).toBe(1)
    expect(f.core.state.phase).toBe("idle")
  })

  test("the local server going away: three missed heartbeats end the call and close the helper", async () => {
    const f = desk()
    await f.start()
    f.answers.alive = { ok: false, status: 0 }
    f.answers.stop = { ok: false, status: 0 }
    await f.clock.advance(15_000)
    expect(f.core.state.error).toStartWith("Lost contact with the OpenCode server")
    expect(f.child.running).toBe(false)
    expect(f.clock.pending()).toBe(0)
  })
})

describe("where a call can start", () => {
  const words = {
    text: english,
    serverName: (key: string) => (key === "wsl:Ubuntu" ? "Ubuntu" : key),
    sessionTitle: (sessionID: string) => (sessionID === "main" ? "Fix the README" : undefined),
  }
  const idle = { phase: "idle" as const, sessionID: undefined }

  test("a session on the app's own server", () => {
    expect(callable({ id: "main", serverId: "local" }, idle, words)).toEqual({ ok: true })
  })

  test("not without a session", () => {
    expect(callable(undefined, idle, words)).toEqual({ ok: false, reason: "Open a session to start a voice call." })
  })

  test("not in a session on another server, and it says which and why", () => {
    const answer = callable({ id: "far", serverId: "wsl:Ubuntu" }, idle, words)
    expect(answer.ok).toBe(false)
    expect(!answer.ok && answer.reason).toContain("because the microphone, the speaker and the audio link are here")
    expect(!answer.ok && answer.reason).toEndWith("This session runs on Ubuntu.")
  })

  test("not while a call runs in another session, which it names", () => {
    for (const phase of ["connecting", "live", "closing"] as const) {
      expect(callable({ id: "other", serverId: "local" }, { phase, sessionID: "main" }, words)).toEqual({
        ok: false,
        reason: "A voice call is running in “Fix the README”. Go back to it or hang up first.",
      })
      expect(callable({ id: "main", serverId: "local" }, { phase, sessionID: "main" }, words)).toEqual({ ok: true })
    }
    expect(callable({ id: "other", serverId: "local" }, { phase: "live", sessionID: "gone" }, words)).toEqual({
      ok: false,
      reason: "A voice call is running in “another session”. Go back to it or hang up first.",
    })
  })

  test("in any local session while a direct call runs, since it goes with the screen", () => {
    const live = { phase: "live" as const, sessionID: "main", mode: "direct" as const }
    expect(callable({ id: "other", serverId: "local" }, live, words)).toEqual({ ok: true })
    expect(callable({ id: "far", serverId: "wsl:Ubuntu" }, live, words).ok).toBe(false)
  })

  test("again after a call in another session ended or failed", () => {
    for (const phase of ["idle", "error"] as const)
      expect(callable({ id: "other", serverId: "local" }, { phase, sessionID: "main" }, words)).toEqual({ ok: true })
  })
})

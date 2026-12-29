import { CallCore, type CallHost, type Location, type ServerEvent, type Started } from "../../gui/call/core"
import { HelperError, type HelperLink, type HelperListener, type MicrophoneAccess } from "../../gui/call/helper"
import { english } from "../../gui/call/messages"
import type { Timers } from "../../gui/call/timers"

/** Time that moves only when told to. */
export function fakeTimers() {
  let now = 1_000_000
  let ids = 0
  const pending = new Map<number, { at: number; every?: number; run: () => void }>()
  const timers: Timers = {
    now: () => now,
    after(ms, run) {
      const id = ++ids
      pending.set(id, { at: now + ms, run })
      return () => void pending.delete(id)
    },
    every(ms, run) {
      const id = ++ids
      pending.set(id, { at: now + ms, every: ms, run })
      return () => void pending.delete(id)
    },
  }
  return {
    timers,
    pending: () => pending.size,
    /** Moves time on, running what falls due in order, and lets what that started settle. */
    async advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, timer]) => timer.at <= end)
          .toSorted((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        const [id, timer] = due
        now = timer.at
        if (timer.every) timer.at += timer.every
        else pending.delete(id)
        timer.run()
        // oxlint-disable-next-line no-await-in-loop
        await settle()
      }
      now = end
      await settle()
    },
  }
}

/** Lets promise chains started by the last step run to their next wait. */
export async function settle() {
  for (let turn = 0; turn < 20; turn++) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve()
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

export const LOCATION: Location = { directory: "/project" }

export const STARTED: Started = {
  callID: "call",
  url: "ws://127.0.0.1:1/",
  token: "one-time-token",
  model: "grok-voice-latest",
  voice: "claudia",
  call: 1,
}

/** A call with everything around it faked: the server, the helper and the clock. */
export function fakeCall(options: { access?: MicrophoneAccess; audio?: CallHost["audio"] } = {}) {
  const clock = fakeTimers()
  const calls: string[] = []
  const started: Parameters<CallHost["rpc"]["start"]>[0][] = []
  const toasts: { message: string; kind: string }[] = []
  let handler: ((event: ServerEvent) => void) | undefined
  let listening = false
  const server = {
    start: async (): Promise<Started> => STARTED,
    alive: async (): Promise<{ active: boolean }> => ({ active: true }),
    stop: async (): Promise<unknown> => ({ stopped: true }),
  }
  const helper = {
    access: async (): Promise<MicrophoneAccess> => options.access ?? { microphone: "allowed", app: "OpenCode" },
    start: async (_options?: Parameters<HelperLink["start"]>[0]): Promise<void> => {},
    connect: async (): Promise<void> => {},
    close: async (): Promise<void> => {},
  }
  let callbacks: HelperListener = {}
  let running = false
  const link = {
    access: () => (calls.push("helper.access"), helper.access()),
    start: (given?: Parameters<HelperLink["start"]>[0]) => (calls.push("helper.start"), helper.start(given)),
    connect: () => (calls.push("helper.connect"), helper.connect()),
    mute: (muted: boolean) => void calls.push(`helper.mute ${muted}`),
    get watching() {
      return running
    },
    hold: () => void calls.push("helper.hold"),
    deafen: () => void calls.push("helper.deafen"),
    close: async () => {
      calls.push("helper.close")
      await helper.close()
      running = false
    },
    kill: () => {
      calls.push("helper.kill")
      running = false
    },
  }
  const host: CallHost = {
    opened: (sessionID, page) => void calls.push(`opened ${page} ${sessionID}`),
    rpc: {
      start: (input) => (
        started.push(input),
        calls.push(`rpc.start ${input.sessionID}${input.voice ? ` as ${input.voice}` : ""}`),
        server.start()
      ),
      stop: (callID) => (calls.push(`rpc.stop ${callID}`), server.stop()),
      alive: () => server.alive(),
      screen: async (_callID, screen) =>
        void calls.push(
          `rpc.screen ${screen.sessionID ?? (screen.page ? `page ${screen.page.id} ${screen.page.agent}` : "none")}${screen.remote ? " (remote)" : ""}${screen.followUp ? ` ${screen.followUp}` : ""}`,
        ),
      draft: async (_callID, action, id) => void calls.push(`rpc.draft ${action} ${id}`),
      hold: async (_callID, open, _location, tap, stops) =>
        void calls.push(`rpc.hold ${open}${tap ? " tap" : ""}${stops ? " stops" : ""}`),
      mute: async (_callID, muted) => void calls.push(`rpc.mute ${muted}`),
      settings: async (_callID, patch) => (calls.push(`rpc.settings ${JSON.stringify(patch)}`), { applied: true }),
      replay: async (_callID, sessionID, messageID) => (
        calls.push(`rpc.replay ${sessionID} ${messageID}`),
        { started: true }
      ),
      listen: (next) => {
        handler = next
        listening = true
        return () => {
          listening = false
        }
      },
    },
    helper: (given) => {
      calls.push("helper.spawn")
      callbacks = given
      running = true
      return link as unknown as HelperLink
    },
    text: english,
    toast: (message, kind) => void toasts.push({ message, kind }),
    timers: clock.timers,
    audio: options.audio,
  }
  const core = new CallCore(host)
  const notices = () =>
    core.state.entries.flatMap((entry) => (entry.kind === "notice" ? [`${entry.tone}: ${entry.text}`] : []))
  return {
    core,
    host,
    clock,
    calls,
    started,
    toasts,
    server,
    helper,
    notices,
    /** Whether the helper process is still there. */
    running: () => running,
    listening: () => listening,
    emit: (event: ServerEvent) => handler?.(event),
    /** An event from the helper. */
    event: (event: { type: string } & Record<string, unknown>) => callbacks.event?.(event),
    /** The helper process ends by itself. */
    exit(code: number | null, why = `exit code ${code}`) {
      running = false
      callbacks.ended?.(code, why)
    },
    /** Starts a call and brings it up. */
    /** Says this, as the helper would. */
    says(event: { type: string } & Record<string, unknown>) {
      callbacks.event?.(event)
    },
    async live() {
      await core.start({ sessionID: "main", location: LOCATION })
      callbacks.event?.({ type: "audio", input: { name: "USB Microphone" }, output: { name: "MacBook Speakers" } })
    },
    /** Level reports every 50 ms for this long, as the helper sends them. */
    async levels(ms: number, levels: { silent: boolean; input?: number; mic?: number; speaker?: number }) {
      for (let passed = 0; passed < ms; passed += 50) {
        // oxlint-disable-next-line no-await-in-loop
        await clock.advance(50)
        callbacks.event?.({ type: "levels", input: 0, mic: 0, speaker: 0, muted: core.state.muted, ...levels })
      }
    },
    denied(app = "OpenCode") {
      const error = new HelperError("Microphone access is turned off")
      error.code = "microphone-denied"
      error.app = app
      return error
    },
  }
}

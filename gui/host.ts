/**
 * How the desktop app's side of a call reaches the world: the server plugin over the app's
 * RPC, the audio helper as a process the app starts and supervises, and the app's language.
 * What it needs from the app is spelled out as `Desk`, so this can run against stand-ins.
 */
import {
  unavailableText,
  type CallHost,
  type CallState,
  type Location,
  type ReadAnswer,
  type ReadingEvent,
  type ServerEvent,
  type Setup,
  type Started,
  type Unavailable,
} from "./call/core"
import { HelperLink, type HelperCallbacks } from "./call/helper"
import { english, type MessageKey, type Variables } from "./call/messages"
import type { Timers } from "./call/timers"

/** The app's own server, the only one whose sessions can call: the audio link is local. */
export const LOCAL = "local"
const EVENTS = "rpc.sayso."
/** Seconds. Starting a call includes connecting to Grok. */
const START_TIMEOUT = 40
/** The local voice loads a model, after Grok has turned the call away if it was asked first. */
const LOCAL_START_TIMEOUT = 75
const TIMEOUT = 10

export interface RpcResponse {
  ok: boolean
  status: number
  error?: string
  json?: unknown
}

/** A process the app runs for the plugin, and ends when the plugin or its window goes away. */
export interface DeskProcess {
  write(text: string): boolean
  kill(): void
  onOutput(listener: (stream: string, text: string) => void): void
  onExit(listener: (exit: { code?: number; error?: string }) => void): void
}

export interface Desk {
  /** Calls the server plugin on the app's own server. `timeout` is in seconds. */
  rpc(method: string, input: unknown, directory: string | undefined, timeout: number): Promise<RpcResponse>
  /** Every event of the app's own server whose type starts with `prefix`. */
  events(prefix: string, listener: (type: string, data: unknown) => void): () => void
  spawn(program: string): DeskProcess
  /** The message in the app's language, when it has one. */
  translate(key: string, variables?: Variables): string | undefined
  toast(message: string, kind: "ended" | "failed" | "no-input" | "reconnecting"): void
  /** Whether the call's session is the one on screen, with its strip above the composer. */
  watching(): boolean
  timers: Timers
  /** What the server part says would polish a message; null when nothing would. */
  polisher?(family: Status["polish"]): void
  /** What the server part says of the engines and the voice. */
  setup?(setup: Setup | undefined): void
  /** Shows the session made for what was said on a new session's page. */
  opened?(sessionID: string, page: string): void
  /** A file as the microphone or the speaker, for a call without either. */
  audio?: CallHost["audio"]
}

export interface Status {
  signedIn: boolean
  callID?: string
  sessionID?: string
  helper?: string
  helperMissing?: string
  polish?: "Claude" | "Grok" | null
  setup?: Setup
}

type Json = Record<string, unknown>

const record = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined

/** What a failed RPC says, wherever the server put it. */
function failure(response: RpcResponse) {
  const body = record(response.json)
  const data = record(body?.data)
  const error = record(body?.error)
  for (const candidate of [data?.message, data?.reason, error?.message, body?.message, body?.error, response.error])
    if (typeof candidate === "string" && candidate) return candidate
  return response.status ? `HTTP ${response.status}` : "no answer"
}

/** The typed failure of an RPC method, such as `not_signed_in`. */
function failureTag(response: RpcResponse) {
  const body = record(response.json)
  const names = [
    body?.failed,
    body?.name,
    record(body?.error)?.name,
    record(body?.data)?.failed,
    body?.code,
    body?.type,
  ]
  for (const candidate of names) if (typeof candidate === "string" && candidate) return candidate
  return undefined
}

export type Callable = { ok: true } | { ok: false; reason: string }

/**
 * Whether the session on screen can start a call, and if not, why. Only the app's own server
 * will do, and only one call runs at a time: a call in another session has to end first.
 */
export function callable(
  session: { id: string; serverId: string } | null | undefined,
  call: Pick<CallState, "phase" | "sessionID" | "mode">,
  words: {
    text(key: MessageKey, variables?: Variables): string
    serverName(key: string): string
    sessionTitle(sessionID: string): string | undefined
  },
): Callable {
  if (!session) return { ok: false, reason: words.text("needSession") }
  if (session.serverId !== LOCAL)
    return { ok: false, reason: words.text("remoteSession", { server: words.serverName(session.serverId) }) }
  const busy = call.phase === "connecting" || call.phase === "live" || call.phase === "closing"
  // A direct call is not tied to the session it started in: what is said goes to the one on screen.
  if (busy && call.mode !== "direct" && call.sessionID !== session.id) {
    const title = (call.sessionID && words.sessionTitle(call.sessionID)) || words.text("anotherSession")
    return { ok: false, reason: words.text("elsewhere", { title }) }
  }
  return { ok: true }
}

export function createHost(desk: Desk) {
  const text = (key: MessageKey, variables?: Variables) =>
    desk.translate(key, { app: desk.translate("name") ?? english("name"), ...variables }) ?? english(key, variables)
  /** What entries without a name of their own are called here, for the server to use. */
  const names = () => {
    const local = desk.translate("page.name.local")
    const remote = desk.translate("page.name.remote")
    const system = desk.translate("page.name.system")
    return local && remote && system ? { names: { local, remote, system } } : {}
  }
  let helper: string | undefined
  /** What the server last said. A call that may go to the local engine takes longer to start. */
  let setup: Setup | undefined

  async function call<T>(method: string, input: unknown, location: Location | undefined, timeout = TIMEOUT) {
    const response = await desk.rpc(method, input, location?.directory, timeout)
    if (response.ok) {
      const output = record(response.json)?.output
      if (output !== undefined) return output as T
    }
    if (failureTag(response) === "not_signed_in") throw new Error(text("notSignedIn"))
    if (failureTag(response) === "unavailable")
      throw new Error(unavailableText(text, record(record(response.json)?.data) as Unavailable | undefined))
    // The server part's own words where it has any: it knows what went wrong.
    if (response.status >= 400 && response.status !== 404 && record(response.json)) throw new Error(failure(response))
    throw new Error(text("serverPart", { detail: failure(response) }))
  }

  /**
   * Asks the server part where it stands. The app cannot look for the helper itself: it reads
   * nothing but the plugin's interface files.
   */
  async function status(location: Location | undefined) {
    const answer = await call<Status>("status", names(), location)
    helper = answer.helper
    if (answer.polish !== undefined) desk.polisher?.(answer.polish)
    setup = answer.setup
    desk.setup?.(answer.setup)
    return answer
  }

  /** The server names the program, and only this one is started. */
  function requireHelper(named: string) {
    if (!/(^|[\\/])opencode-sayso-host(\.exe)?$/.test(named)) throw new Error(text("helperMissing", { detail: named }))
  }

  const host: CallHost = {
    rpc: {
      async start(input, location) {
        const chosen = setup?.engines.find((engine) => engine.id === input.engine)
        const slow = !!setup?.local?.ready && chosen?.kind !== "grok"
        const started = await call<Started>(
          "start",
          { ...input, ...names() },
          location,
          slow ? LOCAL_START_TIMEOUT : START_TIMEOUT,
        )
        if (started.moved) desk.toast(text("takenOver"), "ended")
        return started
      },
      stop: (callID, location, finish) => call("stop", { callID, ...(finish ? { finish } : {}) }, location),
      alive: (callID, location) => call<{ active: boolean }>("alive", { callID }, location),
      say: (callID, said, location) => call("say", { callID, text: said }, location),
      screen: (callID, screen, location) => call("screen", { callID, ...screen }, location),
      draft: (callID, action, id, location) => call("draft", { callID, action, id }, location),
      hold: (callID, open, location, tap, stops) =>
        call("hold", { callID, open, ...(tap ? { tap } : {}), ...(stops ? { stops } : {}) }, location),
      mute: (callID, muted, location) => call("mute", { callID, muted }, location),
      settings: (callID, patch, location) => call<{ applied: boolean }>("settings", { callID, ...patch }, location),
      replay: (callID, sessionID, messageID, location) =>
        call<{ started: boolean }>("replay", { callID, sessionID, messageID }, location),
      read: (input, location) => call<ReadAnswer>("read", input, location),
      preview: (input, location) => call<ReadAnswer>("preview", input, location, 60),
      unread: (callID, location, readID) => call("unread", { callID, readID }, location),
      readings: (handler) =>
        desk.events(`${EVENTS}reading`, (type, data) => {
          const payload = record(data)
          if (type === `${EVENTS}reading` && payload) handler(payload as unknown as ReadingEvent)
        }),
      listen: (handler) =>
        desk.events(EVENTS, (type, data) => {
          const payload = record(data)
          if (payload && typeof payload.callID === "string")
            handler({ ...payload, name: type.slice(EVENTS.length) } as ServerEvent)
        }),
    },
    helper(callbacks: HelperCallbacks) {
      if (!helper) throw new Error(text("helperMissing", { detail: "the server part named none" }))
      const link = new HelperLink(callbacks, desk.timers)
      const process = desk.spawn(helper)
      link.attach({
        write(line) {
          if (!process.write(line)) throw new Error("audio helper is not running")
        },
        kill: () => process.kill(),
      })
      // The app hands over whole lines, with or without their line break.
      process.onOutput((stream, chunk) => {
        if (stream === "stdout") link.output(chunk.endsWith("\n") ? chunk : `${chunk}\n`)
        else link.errors(chunk.endsWith("\n") ? chunk : `${chunk}\n`)
      })
      process.onExit((exit) => link.exit(exit.code ?? null, exit.error))
      return link
    },
    text,
    // The strip shows a failure and a silent microphone where the call is; a toast is for when
    // another session is on screen. The end of a call takes its strip away, so it is always
    // said, and so is a dropped connection: the strip only shows that the call is connecting.
    toast(message, kind) {
      if (kind === "ended" || kind === "reconnecting" || !desk.watching()) desk.toast(message, kind)
    },
    opened: desk.opened,
    timers: desk.timers,
    audio: desk.audio,
  }

  return {
    host,
    text,
    status,
    /** Any other method of the server part, for the settings. */
    call,
    names,
    /** Run before reading with no call on: a helper is all it takes, and no sign-in. */
    async prepareReading(location: Location | undefined) {
      const answer = await status(location)
      if (!answer.helper) throw new Error(text("helperMissing", { detail: answer.helperMissing ?? "" }))
      requireHelper(answer.helper)
    },
    /**
     * Run before a call: the server part must be there and signed in, and must have named the
     * helper, before the microphone is touched.
     */
    async prepare(location: Location) {
      const answer = await status(location)
      if (!answer.signedIn) throw new Error(text("notSignedIn"))
      if (!answer.helper) throw new Error(text("helperMissing", { detail: answer.helperMissing ?? "" }))
      requireHelper(answer.helper)
    },
  }
}

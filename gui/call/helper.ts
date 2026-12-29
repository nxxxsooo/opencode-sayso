/**
 * The plugin's end of the helper's protocol (`native/src/protocol.rs`): a JSON object to a line,
 * commands one way and events the other. Each command has an `id`, and its answer or the error
 * in place of one has the same. How the process is started and how its output arrives differ
 * between the terminal and the desktop app, so that part is a `HelperTransport`.
 */
import type { Timers } from "./timers"

/** What this plugin speaks. A helper that says another number is not used. */
export const PROTOCOL = 3

export type HelperEvent = { type: string } & Record<string, unknown>

export interface HelperTransport {
  /** Writes one line to the helper's stdin. May throw when it is gone. */
  write(line: string): void
  kill(): void
}

/** Who is told what comes from the helper. */
export interface HelperListener {
  event?(event: HelperEvent): void
  /** The process has ended. `why` is one line that says what is known of it. */
  ended?(code: number | null, why: string): void
}

/** Whether the system allows the microphone, and for which app. */
export interface MicrophoneAccess {
  microphone: "allowed" | "undetermined" | "denied" | "restricted" | "unknown"
  /** The app the system holds responsible, as System Settings names it. */
  app?: string
}

/** Something asked of the helper that it cannot do. `code` names what the interface has its own words for. */
export class HelperError extends Error {
  code?: string
  app?: string
}

/** How much of what the helper wrote to standard error is kept. */
const STDERR_KEPT = 4_000

/** How long a helper has to leave after being asked, in milliseconds. */
const LEAVE_WITHIN = 3000

const NOT_RUNNING = "audio helper is not running"

interface Waiting {
  resolve(event: HelperEvent): void
  reject(error: Error): void
}

function deferred<Value>() {
  let resolve!: (value: Value) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Value>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

export class HelperLink {
  /** Settles with the helper's first word: that it is up, and speaks what this plugin does. */
  readonly ready: Promise<HelperEvent>
  private readonly greeting: Waiting
  private transport: HelperTransport | undefined
  private readonly listener: HelperListener
  private readonly timers: Timers
  /** Commands that have not been answered, by their ids. */
  private readonly unanswered = new Map<number, Waiting>()
  private lastID = 0
  private readonly gone: Promise<void>
  private readonly go: () => void
  private partial = ""
  private stderr = ""
  private exited = false
  /** It has said it is running, in our protocol: before that nothing but `close` is written to it. */
  private running = false
  private muted = false

  constructor(listener: HelperListener, timers: Timers) {
    this.listener = listener
    this.timers = timers
    const leaving = deferred<void>()
    this.gone = leaving.promise
    this.go = () => leaving.resolve()
    const greeting = deferred<HelperEvent>()
    this.ready = greeting.promise
    this.greeting = greeting
    // Nobody may be waiting for it when the helper fails to start.
    this.ready.catch(() => undefined)
  }

  /** The running process. Its output goes to `output`, `errors` and `exit`. */
  attach(transport: HelperTransport) {
    this.transport = transport
  }

  /** Standard output, in whatever pieces it arrives. */
  output(text: string) {
    const lines = (this.partial + text).split("\n")
    this.partial = lines.pop() ?? ""
    for (const line of lines) {
      let event: HelperEvent | null
      try {
        event = JSON.parse(line) as HelperEvent | null
      } catch {
        continue
      }
      if (typeof event?.type === "string") this.receive(event)
    }
  }

  /** Standard error: kept to explain an unexpected exit. */
  errors(text: string) {
    this.stderr = (this.stderr + text).slice(-STDERR_KEPT)
  }

  exit(code: number | null, reason?: string) {
    if (this.exited) return
    this.exited = true
    const last = (reason || this.stderr).trim().split("\n").pop()
    this.failAll(new Error(last || `audio helper exited (${code})`))
    this.go()
    this.listener.ended?.(code, last || (code === null ? "it was ended" : `exit code ${code}`))
  }

  private failAll(error: Error) {
    this.greeting.reject(error)
    for (const waiting of this.unanswered.values()) waiting.reject(error)
    this.unanswered.clear()
  }

  private receive(event: HelperEvent) {
    if (event.type === "ready") this.greet(event)
    const waiting = typeof event.id === "number" ? this.unanswered.get(event.id) : undefined
    if (waiting) {
      this.unanswered.delete(event.id as number)
      if (event.type === "error") waiting.reject(refusal(event))
      else waiting.resolve(event)
    }
    this.listener.event?.(event)
  }

  private greet(event: HelperEvent) {
    if (event.protocol === PROTOCOL) {
      this.running = true
      return this.greeting.resolve(event)
    }
    const error = new HelperError(
      `The audio helper speaks protocol ${String(event.protocol)}, and this plugin ${PROTOCOL}.`,
    )
    error.code = "helper-mismatch"
    this.greeting.reject(error)
  }

  /** Writes a command and returns the id it went under. */
  private send(command: Record<string, unknown>) {
    if (this.exited || !this.transport) throw new Error(NOT_RUNNING)
    const id = ++this.lastID
    this.transport.write(`${JSON.stringify({ ...command, id })}\n`)
    return id
  }

  /** A command nobody waits on. A pipe that is gone is reported by the helper's exit. */
  private tell(command: Record<string, unknown>) {
    try {
      this.send(command)
    } catch {}
  }

  /** Sends a command and waits for its answer. */
  private ask(command: Record<string, unknown>) {
    return new Promise<HelperEvent>((resolve, reject) => {
      // A helper that answers at once must find the command waiting.
      const id = this.lastID + 1
      this.unanswered.set(id, { resolve, reject })
      try {
        this.send(command)
      } catch (error) {
        this.unanswered.delete(id)
        reject(error)
      }
    })
  }

  /** Asks the system, without opening the microphone and without a prompt. */
  async access(): Promise<MicrophoneAccess> {
    await this.ready
    const { microphone, app } = await this.ask({ type: "access" })
    return {
      microphone: String(microphone) as MicrophoneAccess["microphone"],
      app: typeof app === "string" ? app : undefined,
    }
  }

  /**
   * Opens the audio devices, so a missing microphone fails before a call is paid for. Where
   * the system has yet to ask the user for the microphone, this waits for their answer.
   */
  async start({ input, output, autoGain }: { input?: unknown; output?: unknown; autoGain?: boolean } = {}) {
    await this.ready
    // Ahead of the devices, so that a call that starts muted hears nothing first.
    if (this.muted) this.send({ type: "mute", muted: true })
    await this.ask({
      type: "start",
      ...(input ? { input } : {}),
      ...(output ? { output } : {}),
      ...(autoGain ? { autoGain } : {}),
    })
  }

  /** The token travels over stdin so it never appears in the process list. */
  async connect(url: string, token: string): Promise<void> {
    await this.ask({ type: "connect", url, token })
  }

  mute(muted: boolean) {
    this.muted = muted
    if (this.watching) this.tell({ type: "mute", muted })
  }

  /** It can be asked to watch a key's release. */
  get watching() {
    return this.running && !this.exited
  }

  /** Closes the microphone for good and goes on playing. */
  deafen() {
    if (this.watching) this.tell({ type: "deafen" })
  }

  /** Watches the keys that are down now; `released` comes once they are let go. */
  hold() {
    if (this.watching) this.send({ type: "hold" })
  }

  /** Asks it to go, which a helper of any protocol understands, and ends one that does not. */
  async close(): Promise<void> {
    if (this.exited) return
    this.tell({ type: "close" })
    const cancel = this.timers.after(LEAVE_WITHIN, () => this.kill())
    await this.gone
    cancel()
  }

  kill() {
    if (!this.exited) this.transport?.kill()
  }
}

function refusal(event: HelperEvent) {
  const error = new HelperError(String(event.message))
  if (typeof event.code === "string") error.code = event.code
  if (typeof event.app === "string") error.app = event.app
  return error
}

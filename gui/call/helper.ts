/**
 * The conversation with a running opencode-sayso-host: newline-delimited JSON, commands one way
 * and events the other. How the process is started and how its output arrives differ between
 * the terminal and the desktop app, so that part is a `HelperTransport`.
 */
import type { Timers } from "./timers"

export type HelperEvent = { type: string } & Record<string, unknown>

export interface HelperTransport {
  /** Writes one line to the helper's stdin. May throw when it is gone. */
  write(line: string): void
  kill(): void
}

export interface HelperCallbacks {
  onEvent?: (event: HelperEvent) => void
  onExit?: (code: number | null, stderr: string) => void
}

/** Whether the system allows the microphone, and for which app. */
export interface MicrophoneAccess {
  microphone: "allowed" | "undetermined" | "denied" | "restricted" | "unknown"
  /** The app the system holds responsible, as System Settings names it. */
  app?: string
}

/** A command the helper turned down. `code` names the cases the interface explains itself. */
export class HelperError extends Error {
  code?: string
  app?: string
}

interface Pending {
  expect: string
  resolve: (event: HelperEvent) => void
  reject: (error: Error) => void
}

export class HelperLink {
  readonly ready: Promise<HelperEvent>
  private transport: HelperTransport | undefined
  private readonly callbacks: HelperCallbacks
  private readonly timers: Timers
  private readonly pending: Pending[] = []
  private readonly gone: Promise<void>
  private finish: () => void = () => {}
  private buffer = ""
  private stderr = ""
  private exited = false
  /** It has said it is running: before that nothing can be written to it. */
  private running = false
  private muted = false

  constructor(callbacks: HelperCallbacks, timers: Timers) {
    this.callbacks = callbacks
    this.timers = timers
    this.gone = new Promise((resolve) => {
      this.finish = resolve
    })
    this.ready = this.expect("ready")
    // Nobody may be waiting for it when the helper fails to start.
    this.ready.catch(() => undefined)
  }

  /** The running process. Its output goes to `output`, `errors` and `exit`. */
  attach(transport: HelperTransport) {
    this.transport = transport
  }

  /** Standard output, in whatever pieces it arrives. */
  output(text: string) {
    this.buffer += text
    let newline: number
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (!line) continue
      let event: HelperEvent
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (event && typeof event.type === "string") this.dispatch(event)
    }
  }

  /** Standard error: kept to explain an unexpected exit. */
  errors(text: string) {
    this.stderr = (this.stderr + text).slice(-4000)
  }

  exit(code: number | null, reason?: string) {
    if (this.exited) return
    this.exited = true
    const last = this.stderr.trim().split("\n").pop()
    const error = new Error(reason || last || `audio helper exited (${code})`)
    for (const pending of this.pending.splice(0)) pending.reject(error)
    this.finish()
    this.callbacks.onExit?.(code, reason ? `${this.stderr}\n${reason}` : this.stderr)
  }

  private expect(type: string) {
    return new Promise<HelperEvent>((resolve, reject) => {
      if (this.exited) reject(new Error("audio helper is not running"))
      else this.pending.push({ expect: type, resolve, reject })
    })
  }

  private dispatch(event: HelperEvent) {
    if (event.type === "ready") this.running = true
    if (event.type === "error" && this.pending.length > 0 && event.fatal !== true) {
      // Command failures reply with an error instead of the expected response.
      const index = this.pending.findIndex((pending) => pending.expect !== "ready")
      if (index >= 0) {
        const [pending] = this.pending.splice(index, 1)
        const error = new HelperError(String(event.message))
        if (typeof event.code === "string") error.code = event.code
        if (typeof event.app === "string") error.app = event.app
        pending.reject(error)
        this.callbacks.onEvent?.(event)
        return
      }
    }
    // `access` is both the answer to a question and, with "asking", news during `start`.
    const answers = event.type !== "access" || event.microphone !== "asking"
    const index = answers ? this.pending.findIndex((pending) => pending.expect === event.type) : -1
    if (index >= 0) {
      const [pending] = this.pending.splice(index, 1)
      pending.resolve(event)
    }
    this.callbacks.onEvent?.(event)
  }

  private send(command: Record<string, unknown>) {
    if (this.exited || !this.transport) throw new Error("audio helper is not running")
    this.transport.write(`${JSON.stringify(command)}\n`)
  }

  /** Sends a command and waits for the event that answers it. */
  private ask(answer: string, command: Record<string, unknown>) {
    if (this.exited || !this.transport) return Promise.reject(new Error("audio helper is not running"))
    const answered = this.expect(answer)
    try {
      this.send(command)
    } catch (error) {
      this.pending.pop()
      return Promise.reject(error)
    }
    return answered
  }

  /** Asks the system, without opening the microphone and without a prompt. */
  async access(): Promise<MicrophoneAccess> {
    await this.ready
    const event = await this.ask("access", { type: "access" })
    return {
      microphone: String(event.microphone) as MicrophoneAccess["microphone"],
      app: typeof event.app === "string" ? event.app : undefined,
    }
  }

  /**
   * Opens the audio devices, so a missing microphone fails before a call is paid for. Where
   * the system has yet to ask the user for the microphone, this waits for their answer.
   */
  async start(options: { input?: unknown; output?: unknown; duck?: boolean; autoGain?: boolean } = {}): Promise<void> {
    await this.ready
    // Ahead of the devices, so that a call that starts muted hears nothing first.
    if (this.muted) this.send({ type: "mute", muted: true })
    await this.ask("audio", {
      type: "start",
      ...(options.input ? { input: options.input } : {}),
      ...(options.output ? { output: options.output } : {}),
      ...(options.duck ? { duckOthers: true } : {}),
      ...(options.autoGain ? { autoGain: true } : {}),
    })
  }

  /** The token travels over stdin so it never appears in the process list. */
  async connect(url: string, token: string): Promise<void> {
    await this.ask("connected", { type: "connect", url, token })
  }

  mute(muted: boolean) {
    this.muted = muted
    if (this.running && !this.exited) this.send({ type: "mute", muted })
  }

  /** It can be asked to watch a key's release. */
  get watching() {
    return this.running && !this.exited
  }

  /** Closes the microphone for good and goes on playing. */
  deafen() {
    if (!this.exited) this.send({ type: "deafen" })
  }

  /** Watches the keys that are down now; `released` comes once they are let go. */
  hold() {
    if (!this.exited) this.send({ type: "hold" })
  }

  async close(timeoutMs = 3000): Promise<void> {
    if (this.exited) return
    try {
      this.send({ type: "close" })
    } catch {
      // Already gone.
    }
    const cancel = this.timers.after(timeoutMs, () => this.kill())
    await this.gone
    cancel()
  }

  kill() {
    if (!this.exited) this.transport?.kill()
  }
}

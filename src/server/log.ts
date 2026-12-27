import { appendFile, chmod, mkdir, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export function stateDirectory() {
  const base =
    process.env.XDG_STATE_HOME ??
    (process.platform === "win32"
      ? (process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"))
      : path.join(os.homedir(), ".local", "state"))
  return path.join(base, "opencode-sayso")
}

const only = (file: string, mode: number) => chmod(file, mode).catch(() => undefined)

/** The logs hold what was said: those written before are made the user's alone to read. */
export async function securePastLogs() {
  const root = stateDirectory()
  const calls = path.join(root, "calls")
  const files = await readdir(calls).catch(() => [])
  await Promise.all([
    only(root, 0o700),
    only(calls, 0o700),
    ...files.map((file) => only(path.join(calls, file), 0o600)),
  ])
}

/**
 * Local JSONL record of one call: what the voice model heard and said, which tools it
 * called, and what the coding session did. Used to tell transcription problems
 * apart from reasoning problems. Stored only on this machine; disable with `log: false`.
 */
export class CallLog {
  readonly file: string
  private queue: Promise<void> = Promise.resolve()

  constructor(callID: string) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    this.file = path.join(stateDirectory(), "calls", `${stamp}-${callID}.jsonl`)
  }

  write(entry: Record<string, unknown>) {
    const line = `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`
    // Writes are chained so lines stay in order; a failed write never breaks the call.
    this.queue = this.queue.then(() => this.append(line)).catch(() => undefined)
  }

  private async append(line: string) {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
    await appendFile(this.file, line, { mode: 0o600 })
  }
}

/**
 * What the plugin keeps on this machine to say afterwards what happened. A call's log holds the
 * words of both sides, so it and the folders around it are the user's alone to read.
 */
import { appendFile, chmod, mkdir, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const FOLDER = 0o700
const FILE = 0o600

/** Where programs keep state for a user here: the XDG folder where one is named, on any system. */
function userState() {
  const { XDG_STATE_HOME, LOCALAPPDATA } = process.env
  if (XDG_STATE_HOME !== undefined) return XDG_STATE_HOME
  if (process.platform !== "win32") return path.join(os.homedir(), ".local", "state")
  return LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local")
}

export const stateDirectory = () => path.join(userState(), "opencode-sayso")

const callsDirectory = () => path.join(stateDirectory(), "calls")

/** Closes to others what was written before the logs were written closed. */
export async function securePastLogs() {
  const calls = callsDirectory()
  const names = await readdir(calls).catch(() => [])
  const kept = [
    [stateDirectory(), FOLDER],
    [calls, FOLDER],
    ...names.map((name) => [path.join(calls, name), FILE] as const),
  ] as const
  // One that is not there, or is another's, is left as it is.
  await Promise.allSettled(kept.map(([file, mode]) => chmod(file, mode)))
}

/**
 * One call's log: a JSON object to a line, each with the time it was written. It is for telling
 * what was misheard from what was misunderstood. The `log: false` option keeps none.
 */
export class CallLog {
  readonly file: string
  /** Lines not yet in the file. */
  private waiting = ""
  private writing = false

  constructor(callID: string) {
    const started = new Date().toISOString().replace(/[:.]/g, "-")
    this.file = path.join(callsDirectory(), `${started}-${callID}.jsonl`)
  }

  /** Takes an entry without waiting for the disk; the file has them in the order they came. */
  write(entry: Record<string, unknown>) {
    this.waiting += `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`
    if (!this.writing) void this.drain()
  }

  /** Writes until nothing waits. What cannot be written is lost, and the call goes on. */
  private async drain() {
    this.writing = true
    while (this.waiting) {
      const lines = this.waiting
      this.waiting = ""
      try {
        // oxlint-disable-next-line no-await-in-loop -- one write after another keeps their order
        await mkdir(path.dirname(this.file), { recursive: true, mode: FOLDER })
        // oxlint-disable-next-line no-await-in-loop
        await appendFile(this.file, lines, { mode: FILE })
      } catch {}
    }
    this.writing = false
  }
}

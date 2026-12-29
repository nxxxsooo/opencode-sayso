import { appendFileSync } from "node:fs"

/** Appends one line about the terminal UI to the file OPENCODE_SAYSO_DEBUG names, when it names one. */
export function debug(event: string, detail: Record<string, unknown> = {}) {
  const file = process.env.OPENCODE_SAYSO_DEBUG
  if (!file) return
  try {
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), event, ...detail })}\n`)
  } catch {
    // A diagnostic that cannot be written is not worth a broken screen.
  }
}

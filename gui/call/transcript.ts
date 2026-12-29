/** The entries of a call: what was said and read, the messages made of it, and notices. */
import { OPEN_WITHIN } from "./stage"
import type { CallState, Entry, Task, TaskStatus, Turn } from "./types"

/** A call left running all day keeps the last of its entries. */
const KEPT = 200
/** New characters ripple in one after another, and all of them soon. */
const RIPPLE = { step: 6, most: 90 }

let made = 0
const newID = () => `e${++made}`

/** How many messages wait for the session to take them up. */
export const queuedTasks = (entries: readonly Entry[]) =>
  entries.filter((entry) => entry.kind === "task" && entry.status === "queued").length

/** When each character of `next` arrived: what it begins with like `previous` keeps its times. */
export function arrivalsFor(previous: string, previousArrivals: readonly number[], next: string, now: number) {
  const before = Array.from(previous)
  const after = Array.from(next)
  const differs = after.findIndex((character, index) => character !== before[index])
  const same = differs < 0 ? after.length : differs
  return [
    ...previousArrivals.slice(0, same),
    ...after.slice(same).map((_, index) => now + Math.min(RIPPLE.most, index * RIPPLE.step)),
  ]
}

/** Writes the entries of `state`, and says `changed` once for each thing written. */
export class Transcript {
  private readonly state: CallState
  private readonly now: () => number
  private readonly changed: () => void

  constructor(state: CallState, now: () => number, changed: () => void) {
    this.state = state
    this.now = now
    this.changed = changed
  }

  private append(entry: Entry) {
    this.state.entries = [...this.state.entries, entry].slice(-KEPT)
  }

  /** Returns the entry's ID, under which it can be taken back. */
  notice(text: string, tone: "info" | "error", keep?: { callID: string; id: string }) {
    const id = newID()
    this.append({ id, kind: "notice", text, tone, at: this.now(), ...(keep ? { keep } : {}) })
    this.changed()
    return id
  }

  /** Takes an entry out, with `changed` left to the caller. */
  remove(id: string) {
    this.state.entries = this.state.entries.filter((entry) => entry.id !== id)
  }

  /** Words left out on a call have been asked to be sent: their notice no longer offers it. */
  kept(callID: string, id: string) {
    for (const entry of this.state.entries)
      if (entry.kind === "notice" && entry.keep?.callID === callID && entry.keep.id === id) delete entry.keep
  }

  /**
   * A turn as far as it has got: the whole of it each time. A final one with no words takes
   * back what was shown of it.
   */
  turn(role: Turn["kind"], text: string, final: boolean) {
    // The newest one, where there are two.
    let open: Turn | undefined
    for (const entry of this.state.entries.slice(-OPEN_WITHIN)) if (entry.kind === role && !entry.final) open = entry
    const words = final ? text.trim() : text.trimStart()
    const now = this.now()
    if (!open) {
      if (!words) return
      const arrivals = arrivalsFor("", [], words, now)
      this.append({ id: newID(), kind: role, text: words, arrivals, final, at: now })
    } else if (final && !words) {
      this.remove(open.id)
    } else {
      open.arrivals = arrivalsFor(open.text, open.arrivals, words, now)
      open.text = words
      open.final = final
    }
    this.changed()
  }

  /** A message sent to the session, or what has become of one. */
  task(taskID: string, text: string, status: TaskStatus, detail?: string) {
    const known = this.state.entries.find((entry): entry is Task => entry.kind === "task" && entry.taskID === taskID)
    if (known) Object.assign(known, { status, detail })
    else this.append({ id: newID(), kind: "task", taskID, text, status, detail, at: this.now() })
    this.changed()
  }
}

/**
 * A stand-in for Hex's command line: a program that answers `status` and `meetings` from a file,
 * and the means to put words into that file as a meeting would. Nothing is recorded.
 *
 * Its replies are shaped as Hex 0.0.0-dev-2405's: after a stop it transcribes for a moment, and a
 * meeting in which nothing was said is then gone.
 */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

export interface FakeHex {
  enabled: boolean
  state: "idle" | "recording" | "transcribing"
  id?: string
  /** Of the meeting being recorded. */
  title?: string
  /** When the transcribing after a stop is over. */
  until?: number
  meetings: Record<
    string,
    { timestamp_ms: number; entries: { source: string; start_ms: number; end_ms: number; text: string }[] }
  >
  /** Every command that fails does so with this. */
  broken?: string
  /** Only `record` fails, with this. */
  refuses?: string
  /** What was asked of it, in order. */
  ran: string[]
}

const PROGRAM = `
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs"
const file = import.meta.dir + "/hex.json"
const hex = JSON.parse(readFileSync(file, "utf8"))
const args = process.argv.slice(2).filter((each) => each !== "--json")
const save = () => { writeFileSync(file + "." + process.pid, JSON.stringify(hex)); renameSync(file + "." + process.pid, file) }
const fail = (message) => { console.error(message); process.exit(1) }
if (hex.broken) fail(hex.broken)
if (hex.state === "transcribing" && hex.until && Date.now() >= hex.until) {
  hex.state = "idle"
  delete hex.until
  if (!hex.meetings[hex.id].entries.length) delete hex.meetings[hex.id]
  save()
}
const [first, second, third] = args
if (first === "status") {
  console.log(JSON.stringify({ meeting: { state: hex.state, id: hex.state === "recording" ? hex.id : null, title: hex.state === "recording" ? (hex.title ?? "") : null }, features: { meetings: hex.enabled } }))
} else if (second === "record") {
  if (hex.refuses) fail(hex.refuses)
  if (hex.state !== "idle") fail("busy")
  hex.id = Date.now() + "-" + Object.keys(hex.meetings).length
  hex.state = "recording"
  hex.meetings[hex.id] = { timestamp_ms: Date.now(), entries: [] }
  hex.ran.push("record")
  save()
  console.log(JSON.stringify({ status: "done", changed: true, id: hex.id }))
} else if (second === "stop") {
  if (third !== "--id" || args[3] !== hex.id) fail("meeting-mismatch")
  hex.state = "transcribing"
  hex.until = Date.now() + 900
  hex.ran.push("stop")
  save()
  console.log(JSON.stringify({ status: "done", changed: true }))
} else if (second === "show") {
  const meeting = hex.meetings[third]
  if (!meeting) fail('hex: No meeting with id "' + third + '". Use list_meetings to find meeting ids.')
  const live = hex.state === "recording" && third === hex.id
  console.log(JSON.stringify({
    version: 1,
    meeting: { id: third, timestamp_ms: meeting.timestamp_ms, status: live ? "recording" : "complete", in_progress: live },
    entries: meeting.entries,
  }))
  appendFileSync(import.meta.dir + "/shown", ".")
} else fail("unknown command")
`

export function fakeHex(directory: string) {
  const program = path.join(directory, "hex")
  const file = path.join(directory, "hex.json")
  const shown = path.join(directory, "shown")
  writeFileSync(program, `#!${process.execPath}\n${PROGRAM}`)
  chmodSync(program, 0o755)
  const read = () => JSON.parse(readFileSync(file, "utf8")) as FakeHex
  const write = (hex: FakeHex) => {
    writeFileSync(`${file}.test`, JSON.stringify(hex))
    renameSync(`${file}.test`, file)
  }
  const change = (edit: (hex: FakeHex) => void) => {
    const hex = read()
    edit(hex)
    write(hex)
  }
  write({ enabled: true, state: "idle", meetings: {}, ran: [] })
  return {
    program,
    read,
    change,
    /** How many times a transcript was asked for and given. */
    shown: () => (existsSync(shown) ? readFileSync(shown).length : 0),
    /** A line that has just ended, `lasted` long, as Hex adds it once it has cut and read it. */
    say(who: "me" | "them", text: string, lasted = 800) {
      change((hex) => {
        const meeting = hex.meetings[hex.id!]!
        const end = Date.now() - meeting.timestamp_ms
        meeting.entries.push({
          source: who === "me" ? "microphone" : "system",
          start_ms: Math.max(0, end - lasted),
          end_ms: end,
          text,
        })
      })
    },
  }
}

/**
 * A rehearsal of meeting mode: an invented two-sided meeting is played from a file in real time
 * into a stand-in for Hex, on a private server, and the time from the end of a line to the cue
 * that answers it is measured. Nothing is recorded or heard.
 *
 *   bun scripts/meeting-rehearsal.ts [--hex-delay 3.8] [--model-delay 2.2] [--meeting <file>]
 *   bun scripts/meeting-rehearsal.ts --model openai/<id> --provider-url <url> [--variant none]
 *   bun scripts/meeting-rehearsal.ts --probe --model anthropic/<id> --provider-url <url> --package <name>
 *
 * `--hex-delay` is how long after a line ends Hex is taken to have written it: the stand-in does
 * not transcribe, so this is put in, not measured. With `--model` a real model is asked, with the
 * provider's key copied from the caller's OpenCode into the test server's and removed with it.
 * `--package` is the adapter the caller's configuration names for that provider. `--probe` plays no
 * meeting: after a turn that ran a shell command, one cue comes by itself and one is asked for.
 */
/* oxlint-disable no-await-in-loop */
import { Database } from "bun:sqlite"
import { readdirSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"

import zh from "../gui/locales/zh.json"
import { eventually, meetingRig } from "./meeting-rig"

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "hex-delay": { type: "string", default: "3.8" },
    "model-delay": { type: "string", default: "2.2" },
    meeting: { type: "string", default: path.join(import.meta.dir, "meeting-rehearsal.json") },
    model: { type: "string" },
    "provider-url": { type: "string" },
    variant: { type: "string" },
    package: { type: "string" },
    probe: { type: "boolean", default: false },
  },
})

interface Line {
  who: "me" | "them"
  at: number
  for: number
  text: string
  cue?: "WARN" | "ASK"
}
const meeting = (await Bun.file(values.meeting).json()) as { brief: string; lines: Line[] }
const hexDelay = Number(values["hex-delay"])

const [providerID, ...rest] = (values.model ?? "stub/main").split("/")
const model = { providerID: providerID!, id: rest.join("/"), ...(values.variant ? { variant: values.variant } : {}) }
if (values.model && !values["provider-url"]) throw new Error("--model needs --provider-url")

const rig = await meetingRig(
  values.model
    ? {
        model: values.model,
        providers: {
          [model.providerID]: {
            ...(values.package ? { package: values.package, models: { [model.id]: {} } } : {}),
            settings: { baseURL: values["provider-url"], transport: "http" },
          },
        },
      }
    : {},
)
const { client, sayso, location, hex } = rig
rig.model.slowCue = Number(values["model-delay"]) * 1000

const databases = (directory: string) =>
  readdirSync(directory)
    .filter((name) => /^opencode.*\.db$/.test(name))
    .map((name) => path.join(directory, name))

/** The named provider's key, from the caller's database into the test server's. */
function copyKey() {
  const columns = "id, integration_id, label, value, connector_id, method_id, active, time_created, time_updated"
  const home = path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "opencode")
  for (const from of databases(home)) {
    const source = new Database(from, { readonly: true })
    try {
      // Only a plain key: copying a sign-in would let the test server renew it under the caller.
      const row = source
        .query(
          `select ${columns} from credential where integration_id = ? and json_extract(value, '$.type') = 'key' and active = 1`,
        )
        .get(model.providerID) as Record<string, string | number | null> | null
      if (!row) continue
      for (const to of databases(path.join(rig.data, "opencode"))) {
        const into = new Database(to)
        into
          .query(`insert or replace into credential (${columns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(...columns.split(", ").map((column) => row[column]!))
        into.close()
      }
      return
    } catch {
      // Not a database with connections in it.
    } finally {
      source.close()
    }
  }
  throw new Error(`No key is stored for ${model.providerID}`)
}

const word = (key: string) => zh[`meeting.${key}` as keyof typeof zh]
const results: { line: Line; cue?: { kind: string; text: string; seconds: number; late?: boolean } }[] = []
let failed: unknown

/** What the meeting log says of the start and of each cue. */
async function logged() {
  const folder = path.join(rig.scratch, "state", "opencode-sayso", "calls")
  for (const name of readdirSync(folder).filter((each) => each.includes("meeting")))
    for (const line of (await Bun.file(path.join(folder, name)).text()).trim().split("\n")) {
      const entry = JSON.parse(line) as { type: string }
      if (["start", "cue", "problem", "error"].includes(entry.type)) console.log(`  log ${line}`)
    }
}

const show = (by: string, ms: number, cue?: { kind: string; text: string }) =>
  console.log(`cue ${by}: ${cue ? `${cue.kind.toUpperCase()} ${cue.text}` : "none"} (${ms} ms)`)

/** Cues in a conversation whose history holds a tool call, and what they did to it. */
async function probe(sessionID: string) {
  type Part = { type: string; name?: string; state?: { status?: string } }
  const calls = async () =>
    ((await client.session.context({ sessionID })) as unknown as { content?: Part[] }[])
      .flatMap((each) => each.content ?? [])
      .filter((part) => part.type === "tool")
  const before = await calls()
  console.log(`before: ${before.map((part) => `${part.name} ${part.state?.status}`).join(", ") || "no tool call"}`)
  if (!before.length) throw new Error("The model ran no command: there is no tool call in the history")
  const state = async () =>
    (await sayso.meetings({}, { location })).meetings.find((each) => each.sessionID === sessionID)
  const [first, second] = meeting.lines.filter((line) => line.who === "them" && line.cue)
  // A line said the moment the listening begins is taken for one from before it.
  await Bun.sleep(2_000)
  let at = Date.now()
  hex.say("them", first!.text)
  const own = await eventually("a cue by itself", async () => (await state())?.cue)
  show("by itself", Date.now() - at, own)
  hex.say("them", second!.text)
  // Read by Hex's stand-in at the next look.
  await Bun.sleep(800)
  at = Date.now()
  await sayso.meetingCue({ sessionID }, { location })
  const cue = (await state())?.cue
  show("by hand", Date.now() - at, cue?.id === own.id ? undefined : cue)
  console.log(`tool calls after both: ${(await calls()).length}, before: ${before.length}`)
}

try {
  await rig.boot()
  if (values.model) {
    await rig.kill("SIGTERM")
    copyKey()
    await rig.boot()
  }
  const { id: sessionID } = await client.session.create({
    location,
    title: "图书馆预约",
    model,
    ...(values.probe ? { permissions: [{ action: "*", resource: "*", effect: "allow" }] as never } : {}),
  })
  const command = "\n\n先用 shell 工具运行 `echo sayso-probe`，然后只回一个字。"
  await client.session.prompt({ sessionID, text: values.probe ? meeting.brief + command : meeting.brief })
  await client.session.wait({ sessionID })
  // Loads the project's plugin, which its calls wait for.
  await eventually("the plugin", () => sayso.meetings({}, { location }).then(() => true))
  await sayso.meetingStart(
    {
      sessionID,
      words: {
        me: word("words.me"),
        them: word("words.them"),
        warn: word("kind.warn"),
        ask: word("kind.ask"),
        say: word("kind.say"),
        cue: word("words.cue"),
        minutes: word("words.minutes"),
      },
    },
    { location },
  )

  console.log("start: the model answered the trial")
  if (values.probe) await probe(sessionID)

  const recording = hex.read().id!
  const began = hex.read().meetings[recording]!.timestamp_ms
  const waiting = (values.probe ? [] : meeting.lines).map((line) => ({
    line,
    ends: began + (line.at + line.for) * 1000,
  }))
  const entry = (line: Line) => ({
    source: line.who === "me" ? "microphone" : "system",
    start_ms: line.at * 1000,
    end_ms: (line.at + line.for) * 1000,
    text: line.text,
  })
  let written = 0
  let seen: string | undefined
  /** The last line of theirs that has ended: a cue answers that one. */
  let answered: (typeof results)[number] | undefined
  const until = waiting.length ? waiting.at(-1)!.ends + (hexDelay + 15) * 1000 : 0
  while (Date.now() < until) {
    const next = waiting[written]
    if (next && Date.now() >= next.ends + hexDelay * 1000) {
      // The stand-in model answers as the file says it should; a real one decides for itself.
      rig.model.cue = next.line.cue ? `${next.line.cue}: 排练提示 ${written}` : "-"
      hex.change((each) => each.meetings[recording]!.entries.push(entry(next.line)))
      if (next.line.who === "them") {
        answered = { line: next.line }
        results.push(answered)
      }
      written++
    }
    const cue = (await sayso.meetings({}, { location })).meetings.find((each) => each.sessionID === sessionID)?.cue
    if (cue && cue.id !== seen && answered) {
      seen = cue.id
      const seconds = (Date.now() - (began + (answered.line.at + answered.line.for) * 1000)) / 1000
      answered.cue = { kind: cue.kind, text: cue.text, seconds, ...(cue.late ? { late: true } : {}) }
    }
    await Bun.sleep(100)
  }
  await sayso.meetingEnd({ sessionID, minutes: false }, { location })
} catch (cause) {
  failed = cause
  console.error(cause)
  console.error((await Bun.file(rig.log).text()).slice(-3_000))
} finally {
  if (values.probe) await logged().catch((cause: unknown) => console.error(cause))
  await rig.close()
}

if (values.probe) process.exit(failed ? 1 : 0)
console.log(
  `model ${values.model ?? `stand-in, ${values["model-delay"]} s`}; Hex taken to write a line ${hexDelay} s after it ends`,
)
for (const { line, cue } of results) {
  const wanted = line.cue ?? "-"
  const got = cue
    ? `${cue.kind.toUpperCase()} ${cue.seconds.toFixed(1)} s${cue.late ? " (late)" : ""}: ${cue.text}`
    : "-"
  console.log(`  [wanted ${wanted.padEnd(4)}] ${line.text}\n      -> ${got}`)
}
const times = results.flatMap((each) => (each.cue ? [each.cue.seconds] : [])).toSorted((a, b) => a - b)
const wanted = results.filter((each) => each.line.cue)
console.log(
  `cues where wanted ${wanted.filter((each) => each.cue).length}/${wanted.length}, ` +
    `where not wanted ${results.filter((each) => !each.line.cue && each.cue).length}`,
)
if (times.length)
  console.log(
    `end of speech to cue: median ${times[Math.floor((times.length - 1) / 2)]!.toFixed(1)} s, ` +
      `shortest ${times[0]!.toFixed(1)} s, longest ${times.at(-1)!.toFixed(1)} s (${times.length} cues)`,
  )
process.exit(failed ? 1 : 0)

/**
 * End-to-end check of a call: the user's words go to the session on screen as they were
 * said, and the session's answer is read back, against a real OpenCode server and a real
 * coding model.
 *
 *   bun scripts/e2e-direct.ts [--live --connection <label>] [--out <dir>] [--hold <ms>]
 *   bun scripts/e2e-direct.ts --local --local-model <dir> --ref-audio <wav> --ref-text <txt> [--connection <label>]
 *
 * It starts its own OpenCode server on a free port, with a scratch configuration, state and
 * data directory, and two throwaway projects. Without `--live`, Grok is a stand-in inside this
 * process that speaks the realtime protocol: the whole of a call runs, with the real
 * coding model answering, and no Grok quota is used. The stand-in run covers the message and
 * the passage, a typed message, a session in another directory, a withdrawn sentence, no
 * session on screen, a permission request that only the screen can decide, and hanging up by voice.
 *
 * With `--live` it makes one call to the real service through the audio helper, with a WAV
 * file of synthesized speech as the microphone and another as the speaker: a sentence with a
 * pause in it, a sentence that is withdrawn and said again, one sent with "发送", and "挂断".
 * It reports, side by side, what was said, the message in the session, the passage the
 * session wrote and the passage that was spoken, with the time from the end of the speech to
 * the message, and from the passage being written to its first sound.
 *
 * With `--local` the call is on the local voice (the local engine alone): the audio helper, the real
 * detector, Hex and the real text-to-speech service, with synthesized speech as the
 * microphone. Six sentences, a question, a sentence sent with "发送", an answer that is spoken
 * over, a permission request answered by voice, and "挂断". It reports what was taken down, the
 * time from the last word to the message and to the first sound of each reading, whether the
 * sound kept up, memory, and that nothing is left running. With `--connection` as well the
 * real gateway is asked first (Grok, then the local engine), is expected to refuse for want of a Grok
 * account, and the call has to change to the local voice.
 *
 * The keys are copied from the caller's OpenCode database into the test server's own, inside
 * this process; none is printed or logged. In the stand-in run no xAI key is copied at all.
 */
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"

import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"

import { SPOKEN, spokenPassage } from "../src/server/handoff"
import { DEFAULT_BASE_URL } from "../src/server/realtime"
import { SaySo } from "../src/shared/rpc"
import { HelperProcess, findHelper } from "../src/tui/helper"
import { mockGrok, type MockGrok } from "../test/support/grok"
import { fakeSay } from "../test/support/local"
import { ownDatabases } from "./desktop-app"

const ROOT = path.resolve(import.meta.dir, "..")
const RATE = 48_000

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    out: { type: "string", default: path.join(ROOT, "e2e-output") },
    /** The OpenCode binary. A wrapper that sets its own configuration directory will not do. */
    opencode: { type: "string", default: path.join(os.homedir(), ".opencode", "bin", "opencode") },
    /** Model for the coding session, and the endpoint its provider is served from. */
    model: { type: "string", default: "deepseek/deepseek-flash" },
    "provider-url": { type: "string", default: process.env.OPENCODE_SAYSO_BASE_URL },
    voice: { type: "string", default: "claudia" },
    /** Use the local voice, with these. */
    local: { type: "boolean", default: false },
    "local-model": { type: "string" },
    "ref-audio": { type: "string" },
    "ref-text": { type: "string" },
    /** Call the real service. Needs `--connection`. */
    live: { type: "boolean", default: false },
    /** Label of the xAI connection whose key to use. No other key is tried. */
    connection: { type: "string" },
    /** The OpenCode database to copy the keys from. By default the caller's own. */
    keys: { type: "string" },
    /** The hold after a stretch of speech, in milliseconds. The plugin's default when not given. */
    hold: { type: "string" },
    /** The endpoint of the voice service for a live call. */
    "grok-url": { type: "string", default: process.env.OPENCODE_SAYSO_BASE_URL ?? DEFAULT_BASE_URL },
    /** With `--local`: a whisper.cpp server to take speech down with when Hex cannot. */
    "whisper-url": { type: "string" },
    say: { type: "string", default: "Tingting" },
    /**
     * The live call's script and its report, with the stand-in for Grok hearing each stretch
     * where the recording has it. It costs no quota and shows that the script itself works.
     */
    rehearse: { type: "boolean", default: false },
    /**
     * With `--live` or `--rehearse`: a short call that only says sentences, each begun so long
     * after the last word of the one before, in seconds, and reports each as heard, doubled or
     * lost. It is the check of what Grok throws away as it starts its own answer.
     */
    lost: { type: "boolean", default: false },
    gaps: { type: "string", default: "1.6,1.9,2.2,2.6,3.0" },
    /**
     * With `--rehearse --lost`: the stand-in never reports speech it noticed as it took a stretch
     * in, and does not hear it when it is sent again. The user has to be told.
     */
    deaf: { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
  },
})
if (values.live && !values.connection) throw new Error("--live needs --connection <label>: the one key to call with")

if (values.local && !(values["local-model"] && values["ref-audio"] && values["ref-text"]))
  throw new Error("--local needs --local-model <dir>, --ref-audio <wav> and --ref-text <txt>")

const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const out = path.join(
  path.resolve(values.out),
  `direct-${values.lost ? "lost-" : ""}${values.local ? "local" : values.live ? "live" : values.rehearse ? "rehearsal" : "standin"}-${stamp}`,
)
mkdirSync(out, { recursive: true })
const scratch = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-e2e-"))
const servers: { kill(): void }[] = []
let grok: MockGrok | undefined
process.on("exit", () => {
  for (const server of servers) server.kill()
  grok?.stop()
  // It holds copied keys, so it goes however the script ends.
  if (!values.keep) rmSync(scratch, { recursive: true, force: true })
})
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(1))
const here = path.join(scratch, "project")
const there = path.join(scratch, "other-project")
const config = path.join(scratch, "config")
const state = path.join(scratch, "state")
const dataHome = path.join(scratch, "data")
for (const directory of [here, there, config, state, dataHome, path.join(scratch, "home")]) mkdirSync(directory)

const failures: string[] = []
function check(ok: boolean, what: string, detail = "") {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}${detail ? `: ${detail}` : ""}`)
  if (!ok) failures.push(what)
}
/** Something worth knowing that is not a pass or a failure. */
const note = (what: string, detail: string) => console.log(`  note ${what}: ${detail}`)

async function eventually<T>(what: string, look: () => T | undefined | Promise<T | undefined>, seconds = 60) {
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const found = await look()
    if (found !== undefined && found !== false) return found
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(100)
  }
}

async function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() =>
        typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port")),
      )
    })
  })
}

const listening = (port: number) =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => true,
    () => false,
  )

// Two throwaway projects, and a configuration that loads this checkout for every directory,
// the way a plugin in the user's own configuration is loaded.
for (const [directory, name] of [
  [here, "demo"],
  [there, "other"],
] as const) {
  writeFileSync(path.join(directory, "README.md"), `# ${name}\n\nA scratch project for a voice call test.\n`)
  // oxlint-disable-next-line no-await-in-loop
  await Bun.$`git init -q && git add -A && git -c user.name=e2e -c user.email=e2e@example.invalid commit -q -m init`
    .cwd(directory)
    .quiet()
}
/** `hex` as the caller has it set up: the test server's home is a scratch folder, where Hex has no model. */
let hexProgram: string | undefined
if (values.local && Bun.which("hex")) {
  hexProgram = path.join(scratch, "hex")
  writeFileSync(hexProgram, `#!/bin/sh\nHOME="${os.homedir()}" exec "${Bun.which("hex")}" "$@"\n`, { mode: 0o755 })
}
/** In a rehearsal of `--lost`, the stand-in listens to the microphone audio itself. */
let onAudio: ((pcm: Buffer) => void) | undefined
if (!values.live && !values.local) grok = mockGrok({ keys: ["stand-in-key"], audio: (pcm) => onAudio?.(pcm) })
const standingIn = !values.local && !values.live && !values.rehearse && !values.lost
/**
 * For the stand-in run, stand-ins for the two halves of the local engine too: a recognizer that
 * answers with what the script says was said, and two speech services, the first of which
 * sends a fragment of every text and then breaks off.
 */
const local = { heard: [] as string[], fragments: [] as string[], read: [] as string[], mute: false }
function fakeService(answer: (request: Request) => Response | Promise<Response>) {
  const service = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer })
  servers.push({ kill: () => void service.stop(true) })
  return `http://127.0.0.1:${service.port}`
}
function speechService(say: (text: string) => Response) {
  return fakeService(async (request) =>
    new URL(request.url).pathname === "/health"
      ? Response.json({ ready: true })
      : say(((await request.json()) as { text: string }).text),
  )
}
/** Speaks HTTP by hand, as only that can cut a response off after a part of its sound. */
function brokenService() {
  const service = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        const request = data.toString("utf8")
        const head = "HTTP/1.1 200 OK\r\nConnection: close\r\n"
        if (request.startsWith("GET /health")) return void socket.end(`${head}Content-Length: 14\r\n\r\n{"ready":true}`)
        local.fragments.push((JSON.parse(request.slice(request.indexOf("\r\n\r\n") + 4)) as { text: string }).text)
        if (local.mute) return void socket.end("HTTP/1.1 500 Failed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        socket.write(`${head}Transfer-Encoding: chunked\r\n\r\n${(4_800).toString(16)}\r\n`)
        socket.write(Buffer.alloc(4_800, 1))
        socket.write("\r\n")
        setTimeout(() => socket.end(), 100)
      },
    },
  })
  servers.push({ kill: () => service.stop(true) })
  return `http://127.0.0.1:${service.port}`
}
const standInLists = () => ({
  recognition: [
    {
      kind: "whisper",
      url: `${fakeService(() => Response.json({ text: local.heard.shift() ?? "" }))}/inference`,
    },
  ],
  speech: [
    { kind: "remote", name: "Breaks off", url: brokenService() },
    {
      kind: "remote",
      name: "Works",
      url: speechService((text) => {
        local.read.push(text)
        // As long as a voice takes for it, or a question would not count as heard.
        return new Response(new Uint8Array(Math.round(text.length * 0.12 * RATE) * 2))
      }),
    },
  ],
  detector: "loudness",
})

const [providerID, modelID] = [values.model.split("/")[0], values.model.split("/").slice(1).join("/")]
writeFileSync(
  path.join(config, "opencode.jsonc"),
  JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      model: values.model,
      // The provider's key is a gateway key: keep it pointed at the gateway.
      ...(values["provider-url"]
        ? { providers: { [providerID]: { settings: { baseURL: values["provider-url"] } } } }
        : {}),
      plugins: [
        {
          package: ROOT,
          options: {
            // With a connection named, Grok is asked first and the local engine takes over from it.
            engines: [
              ...(values.local && !values.connection
                ? []
                : [
                    {
                      kind: "grok",
                      voice: values.voice,
                      ...(values.connection ? { connection: values.connection } : {}),
                      // A live call's key goes to the gateway it belongs to, and nowhere else.
                      baseURL: grok ? grok.baseURL : values["grok-url"],
                    },
                  ]),
              ...(values.local || standingIn ? [{ kind: "local" }] : []),
            ],
            ...(standingIn ? standInLists() : {}),
            ...(values.local
              ? {
                  // Hex keeps its models and its choice of one under the caller's home, not the test server's.
                  recognition: [
                    { kind: "hex", ...(hexProgram ? { program: hexProgram } : {}) },
                    ...(values["whisper-url"] ? [{ kind: "whisper", url: values["whisper-url"] }] : []),
                  ],
                  speech: [
                    {
                      kind: "qwen",
                      model: path.resolve(values["local-model"]!),
                      refAudio: path.resolve(values["ref-audio"]!),
                      refText: path.resolve(values["ref-text"]!),
                    },
                  ],
                }
              : {}),
            ...(values.hold ? { hold: Number(values.hold) } : {}),
          },
        },
      ],
    },
    null,
    2,
  ),
)

const port = await freePort()
const password = crypto.randomUUID()
const serverLog = path.join(out, "server.log")
// The server gets a data directory of its own. `OPENCODE_DB` would name the caller's database.
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^OPENCODE_(DB|SESSION_ID|TERMINAL)$/.test(name)),
)
async function boot(log: string) {
  // The system's voice, standing in: it writes what would be said and makes no sound.
  servers.push({ kill: standingIn ? fakeSay(480_000) : () => {} })
  const started = Bun.spawn(
    [values.opencode, "serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs"],
    {
      cwd: here,
      env: {
        ...inherited,
        ...(standingIn ? { OPENCODE_SAYSO_SAY: process.env.OPENCODE_SAYSO_SAY } : {}),
        OPENCODE_CONFIG_DIR: config,
        OPENCODE_SERVER_PASSWORD: password,
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        HOME: path.join(scratch, "home"),
        XDG_CONFIG_HOME: path.join(scratch, "xdg-config"),
        XDG_STATE_HOME: state,
        XDG_DATA_HOME: dataHome,
        XDG_CACHE_HOME: path.join(scratch, "cache"),
        OPENCODE_SAYSO_TRACE: "1",
      },
      stdout: Bun.file(log),
      stderr: Bun.file(log),
    },
  )
  servers.push(started)
  for (let attempt = 0; attempt < 150; attempt++) {
    // oxlint-disable-next-line no-await-in-loop
    if (await listening(port)) break
    if (started.exitCode !== null) throw new Error(`The server stopped at once; see ${log}`)
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(200)
  }
  await ownDatabases(started.pid, scratch).catch(async (error) => {
    started.kill()
    await started.exited
    throw error
  })
  return started
}

/**
 * Copies the keys the run needs from the caller's database into the test server's: the coding
 * model's provider, and for a live call the one xAI connection named. The stand-in gets a key
 * of its own making under the xAI integration instead.
 */
function copyKeys(target: string) {
  const home = path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "opencode")
  const candidates = values.keys
    ? [values.keys]
    : readdirSync(home)
        .filter((name) => /^opencode.*\.db$/.test(name))
        .map((name) => path.join(home, name))
        .toSorted((a, b) => statSync(b).size - statSync(a).size)
  const columns = "id, integration_id, label, value, connector_id, method_id, active, time_created, time_updated"
  for (const candidate of candidates) {
    const source = new Database(candidate, { readonly: true })
    try {
      const rows = source
        .query(
          `select ${columns} from credential where integration_id = ?2 or (integration_id = 'xai' and (?1 is null or label = ?1))`,
        )
        .all(values.connection ?? null, providerID) as Record<string, string | number | null>[]
      const xai = rows.filter((row) => row.integration_id === "xai")
      if (!xai.length || !rows.some((row) => row.integration_id === providerID)) continue
      // One xAI connection: the one named, or for the stand-in any one, with the stand-in's key in it.
      const kept = [...rows.filter((row) => row.integration_id !== "xai"), { ...xai[0], active: 1 }]
      if (!values.live && !(values.local && values.connection))
        kept[kept.length - 1].value = JSON.stringify({
          ...(JSON.parse(String(xai[0].value)) as Record<string, unknown>),
          key: "stand-in-key",
        })
      const into = new Database(target)
      try {
        const insert = into.query(`insert or replace into credential (${columns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        for (const row of kept) insert.run(...columns.split(", ").map((column) => row[column]))
      } finally {
        into.close()
      }
      return kept.map(
        (row) =>
          `${String(row.integration_id)} "${String(row.label)}"${row.integration_id === "xai" && !values.live && !(values.local && values.connection) ? " (the stand-in's key)" : ""}`,
      )
    } catch {
      // Not a database with connections in it.
    } finally {
      source.close()
    }
  }
  return []
}

const setup = await boot(path.join(out, "server-setup.log"))
setup.kill()
await setup.exited
const database = readdirSync(path.join(dataHome, "opencode"))
  .filter((name) => name.endsWith(".db"))
  .map((name) => path.join(dataHome, "opencode", name))[0]
const copied = database ? copyKeys(database) : []
console.log(`keys    ${copied.length ? copied.join(", ") : "none found"}, in the test server's own database`)
const server = await boot(serverLog)
console.log(`server  pid ${server.pid} on 127.0.0.1:${port}, data ${dataHome}`)
console.log(
  `grok    ${values.local ? (values.connection ? `the real gateway is asked once, connection "${values.connection}", and the local voice takes over` : "not used: the local voice") : grok ? `stand-in at ${grok.baseURL}` : `the real service, connection "${values.connection}"`}`,
)

const baseUrl = `http://127.0.0.1:${port}`
const client = OpenCode.make({
  baseUrl,
  headers: Service.headers({ url: baseUrl, auth: { type: "basic", username: "opencode", password } }),
})
const voice = client.rpc(SaySo)
const location = { directory: here }
const sessions: string[] = []
const ALLOW_ALL = { action: "*", resource: "*", effect: "allow" } as const

interface Seen {
  at: number
  type: string
  data: Record<string, unknown>
}
const seen: Seen[] = []
const abort = new AbortController()
void (async () => {
  for await (const event of client.event.subscribe({ signal: abort.signal })) {
    const data = ((event as { data?: Record<string, unknown> }).data ?? {}) as Record<string, unknown>
    const type = event.type.startsWith("rpc.sayso.") ? event.type.slice("rpc.sayso.".length) : event.type
    if (type === event.type && !/^(session\.(inbox|execution|text\.ended)|permission\.)/.test(type)) continue
    seen.push({ at: Date.now(), type, data })
    if (type === "draft" && (data.state === "sent" || data.state === "dropped"))
      console.log(`  ${String(data.state)}${data.reason ? ` (${String(data.reason)})` : ""}: ${String(data.text)}`)
    if (type === "transcript" && data.final && data.text) console.log(`  read: ${String(data.text)}`)
    if (type === "task") console.log(`  task ${String(data.status)}: ${String(data.text)}`)
    if (type === "notice") console.log(`  notice: ${String(data.message)}`)
    if (type === "state") console.log(`  call ${String(data.state)}${data.message ? `: ${String(data.message)}` : ""}`)
  }
})().catch(() => undefined)

const drafts = (stateName: string) => seen.filter((event) => event.type === "draft" && event.data.state === stateName)
const read = () =>
  seen.filter((event) => event.type === "transcript" && event.data.final && event.data.text).map((event) => event)

async function session(title: string, directory = here, permissions: readonly unknown[] = [ALLOW_ALL]) {
  const created = await client.session.create({
    location: { directory },
    title,
    model: { providerID, id: modelID },
    permissions: permissions as never,
  })
  sessions.push(created.id)
  return created.id
}

interface Message {
  type: string
  text?: string
  metadata?: Record<string, unknown>
  content?: { type: string; text?: string }[]
}
const messages = async (sessionID: string) => (await client.session.context({ sessionID })) as unknown as Message[]
const answerOf = (message: Message | undefined) =>
  (message?.content ?? [])
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n")
/** The session's answer to its latest message from the user, once its run is over. */
async function answered(sessionID: string, said: string, seconds = 90) {
  return eventually(
    `the answer to "${said}"`,
    async () => {
      const all = await messages(sessionID)
      const index = all.findLastIndex((message) => message.type === "user" && message.text === said)
      if (index < 0) return undefined
      const over = seen.some(
        (event) =>
          event.type === "session.execution.succeeded" &&
          event.data.sessionID === sessionID &&
          event.at > (sent(said)?.at ?? 0),
      )
      const answer = answerOf(all.slice(index + 1).findLast((message) => message.type === "assistant"))
      return over && answer ? { user: all[index], answer } : undefined
    },
    seconds,
  )
}
const sent = (text: string) => drafts("sent").findLast((event) => event.data.text === text)
/** The messages that went into a session's queue, by the names the server gave them. */
const queuedOn = (sessionID: string) =>
  seen
    .filter((event) => event.type === "session.inbox.enqueued" && event.data.sessionID === sessionID)
    .filter((event) => (event.data.item as { delivery?: string }).delivery === "queue")
    .map((event) => String(event.data.inboxID))

// The stand-in

/** What the plugin asked the stand-in to say, word for word. */
const forced = () =>
  (grok?.received ?? [])
    .filter((message) => (message.item as { type?: string } | undefined)?.type === "force_message")
    .map((message) => (message.item as { content: { text: string }[] }).content[0].text)
const cancelled = () =>
  (grok?.received ?? []).filter((message) => message.type === "response.cancel").map((message) => message.response_id)
let handled = 0
let own = 0
/** The stand-in reads a text aloud, loud enough to be found in a recording. */
function aloud(text: string, seconds: number) {
  const id = `read_${++own}`
  grok!.emit({ type: "response.created", response: { id, status: "in_progress" } })
  grok!.emit({ type: "response.output_audio_transcript.delta", response_id: id, item_id: id, delta: text })
  grok!.emit({
    type: "response.output_audio.delta",
    response_id: id,
    item_id: id,
    delta: Buffer.alloc(Math.round(seconds * RATE), Buffer.from([0x10, 0x20])).toString("base64"),
  })
  grok!.emit({ type: "response.output_audio_transcript.done", response_id: id, item_id: id, transcript: text })
  grok!.emit({ type: "response.done", response: { id, status: "completed" } })
}
/** Does what the service does with what the plugin sends: reads a text it is given, and ends an answer it is told to stop. */
function serve() {
  if (!grok) return
  for (const message of grok.received.slice(handled)) {
    handled++
    if ((message.item as { type?: string } | undefined)?.type === "force_message") {
      const text = (message.item as { content: { text: string }[] }).content[0].text
      // A fifth of a second for every ten characters is enough to tell reading from not.
      aloud(text, Math.max(0.5, text.length * 0.12))
    }
    if (message.type === "response.cancel")
      grok.emit({ type: "response.done", response: { id: message.response_id, status: "cancelled" } })
  }
}
/** The user says something to the stand-in, and its model starts to answer, as it always does. */
function says(text: string) {
  if (!grok) throw new Error("only the stand-in can be told what was said")
  console.log(`  said: ${text}`)
  grok.said(text)
  const id = `own_${++own}`
  grok.emit({ type: "response.created", response: { id, status: "in_progress" } })
  grok.emit({ type: "response.output_audio_transcript.delta", response_id: id, item_id: id, delta: "好的，我来看看。" })
  grok.emit({
    type: "response.output_audio.delta",
    response_id: id,
    item_id: id,
    delta: Buffer.alloc(RATE, 1).toString("base64"),
  })
  return id
}

/** The audio helper's place taken by a socket that counts what it is sent. */
function listener(call: { url: string; token: string }, quiet = true) {
  const socket = new WebSocket(call.url, { headers: { Authorization: `Bearer ${call.token}` } } as never)
  socket.binaryType = "nodebuffer"
  const heard = { bytes: 0, closed: false, socket }
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") heard.bytes += (event.data as Buffer).length
  })
  // A microphone in a quiet room, so that what the stand-in says it heard has a time it was at.
  let microphone: ReturnType<typeof setInterval> | undefined
  socket.addEventListener("open", () => {
    // Not where the script feeds the microphone itself.
    if (quiet) microphone = setInterval(() => socket.send(Buffer.alloc(1_920)), 20)
  })
  socket.addEventListener("close", () => {
    clearInterval(microphone)
    heard.closed = true
  })
  return new Promise<typeof heard>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(heard))
    socket.addEventListener("error", () => reject(new Error("the relay refused the connection")))
  })
}

async function standIn() {
  const main = await session("Voice e2e main (safe to delete)")
  const other = await session("Voice e2e other project (safe to delete)", there)
  const asking = await session("Voice e2e permission (safe to delete)", here, [
    ALLOW_ALL,
    { action: "edit", resource: "*", effect: "ask" },
  ])
  const call = await voice.start({ sessionID: main }, { location })
  const update = grok!.received[0].session as { tools: unknown[]; turn_detection: Record<string, unknown> }
  check(update.tools.length === 0, "Grok is given no tools")
  console.log(`  turn detection ${JSON.stringify(update.turn_detection)}`)
  const heard = await listener(call)
  const serving = setInterval(serve, 20)
  const heartbeat = setInterval(
    () => void voice.alive({ callID: call.callID }, { location }).catch(() => undefined),
    5_000,
  )
  try {
    console.log("\n== a sentence with a pause, and its answer ==")
    const first = says("二加三等于几？")
    await Bun.sleep(700)
    says("再告诉我七乘以八等于几。")
    const said = "二加三等于几？再告诉我七乘以八等于几。"
    await eventually("the message", () => sent(said), 15)
    check(cancelled().includes(first), "Grok's own answer was stopped as it started")
    const one = await answered(main, said)
    check(one.user.text === said, "the session holds the words alone, as one message", one.user.text)
    const meta = one.user.metadata?.saySo as { call?: { direct?: boolean } } | undefined
    check(meta?.call?.direct === true, "the message carries that it was spoken, beside its text")
    const passage = spokenPassage(one.answer)
    check(
      passage !== undefined,
      `the model was told to mark a passage with ${SPOKEN}, and did`,
      one.answer.slice(0, 120),
    )
    await eventually("the passage to be read", () => read().length >= 1, 20)
    check(
      forced()[0] === (passage ?? forced()[0]),
      "the passage was given to Grok to say as it is written",
      forced()[0],
    )
    check(read()[0]?.data.text === forced()[0], "and was heard to its end", String(read()[0]?.data.text))
    // The stand-in's own answers are a second of sound each: none of it may be among what was played.
    const passageBytes = Math.round(Math.max(0.5, forced()[0].length * 0.12) * RATE)
    check(heard.bytes === passageBytes, "its sound reached the helper, and nothing else did", `${heard.bytes} bytes`)
    const wrote = seen.find((event) => event.type === "session.text.ended" && event.data.sessionID === main)
    check(
      seen.some((event) => event.type === "session.inbox.delivered" && event.data.sessionID === main),
      "the session reported reading the message (session.inbox.delivered)",
    )
    note("events of the session reach the plugin", wrote ? "yes" : "no session.text.ended was seen")

    console.log("\n== a typed message is sent as it is, and its answer is read ==")
    const before = forced().length
    await client.session.prompt({ sessionID: main, text: "Reply with the single word pong." })
    const typed = await eventually(
      "the answer to the typed message",
      async () => {
        const all = await messages(main)
        const index = all.findLastIndex((message) => message.type === "user" && message.text?.includes("pong"))
        const answer = answerOf(all.slice(index + 1).findLast((message) => message.type === "assistant"))
        return index >= 0 && answer ? { user: all[index], answer } : undefined
      },
      60,
    )
    await eventually("the answer to be read", () => forced().length > before, 20).catch(() => undefined)
    // Long enough for a second reading of it to show.
    await Bun.sleep(1_500)
    check(typed.user.metadata?.saySo === undefined, "a typed message carries nothing of the call")
    check(!typed.answer.includes(SPOKEN), "its answer marks no passage", typed.answer.slice(0, 80))
    const readAloud = forced().slice(before)
    check(
      readAloud.length === 1 && readAloud[0].includes("pong"),
      "and its answer is read aloud, once",
      readAloud.join(" | "),
    )

    console.log("\n== a session in another directory ==")
    await voice.screen({ callID: call.callID, sessionID: other }, { location })
    // What is said next began after the switch, by more than the microphone's time is kept to.
    await Bun.sleep(300)
    const elsewhere = "用一句话告诉我一年有几个月。"
    says(elsewhere)
    const reached = await eventually(
      "the message to be sent or dropped",
      () => sent(elsewhere) ?? drafts("dropped").findLast((event) => event.data.text === elsewhere),
      20,
    )
    check(
      reached.data.state === "sent",
      "a message reaches a session in another directory",
      String(reached.data.detail ?? ""),
    )
    if (reached.data.state === "sent") {
      // Back to the first session, so that the answer comes from one that is not on screen.
      await voice.screen({ callID: call.callID, sessionID: main }, { location })
      // What is said next began after the switch, by more than the microphone's time is kept to.
      await Bun.sleep(300)
      const two = await answered(other, elsewhere).catch((error: Error) => error)
      if (two instanceof Error) check(false, "the other directory's session answered", two.message)
      else {
        check(two.user.text === elsewhere, "that session holds the words", two.user.text)
        const count = read().length
        const spoken = await eventually(
          "its answer to be read",
          () => (read().length > count ? read().at(-1) : undefined),
          20,
        ).catch(() => undefined)
        check(spoken !== undefined, "its answer is read aloud, so its events reach the call's plugin")
        check(
          String(spoken?.data.text ?? "").startsWith("Voice e2e other project"),
          "named by its session's title, since that session is not on screen",
          String(spoken?.data.text ?? "").slice(0, 80),
        )
      }
    }

    console.log("\n== a sentence that is withdrawn ==")
    says("给我讲一个很长的笑话。")
    await Bun.sleep(300)
    says("撤回。")
    await eventually(
      "the sentence to be dropped",
      () => drafts("dropped").find((event) => event.data.reason === "withdrawn"),
      10,
    )
    await Bun.sleep(2_500)
    check(!sent("给我讲一个很长的笑话。"), "a withdrawn sentence is not sent")
    check(!(await messages(main)).some((message) => message.text?.includes("笑话")), "and is not in the session")

    console.log("\n== no session on screen ==")
    await voice.screen({ callID: call.callID }, { location })
    // What is said next began after the switch, by more than the microphone's time is kept to.
    await Bun.sleep(300)
    const parked = "用一句话告诉我一周有几天。"
    says(parked)
    await eventually("the words to wait", () => drafts("parked").find((event) => event.data.text === parked), 10)
    await eventually(
      "being told that no session is open",
      () => forced().includes("没有打开的会话。打开一个，我再发。"),
      10,
    )
    check(!sent(parked), "words wait while no session is on screen, and the call says so")
    await voice.screen({ callID: call.callID, sessionID: main }, { location })
    // What is said next began after the switch, by more than the microphone's time is kept to.
    await Bun.sleep(300)
    await eventually("the words to go to the session that was opened", () => sent(parked), 10)
    check(sent(parked)?.data.sessionID === main, "they go to the session that is opened")
    await answered(main, parked)
    await Bun.sleep(1_500)

    console.log("\n== follow-up behaviour set to queue, on an idle session ==")
    await voice.screen({ callID: call.callID, sessionID: main, followUp: "queue" }, { location })
    await Bun.sleep(300)
    const idle = "用一句话告诉我一天有几个小时。"
    const readBefore = read().length
    says(idle)
    const went = await eventually("the message", () => sent(idle), 15)
    check(queuedOn(main).length === 1, "it was sent to be queued")
    const taken = await eventually(
      "the session to take it up",
      () => seen.find((event) => event.type === "session.inbox.delivered" && event.data.inboxID === queuedOn(main)[0]),
      5,
    )
    check(taken.at - went.at < 1_000, "an idle session takes it up at once", `${taken.at - went.at} ms after it went`)
    await answered(main, idle)
    await eventually("its answer to be read", () => read().length > readBefore, 20)
    check(true, "and its answer is read")
    await voice.screen({ callID: call.callID, sessionID: main, followUp: "steer" }, { location })
    await Bun.sleep(1_500)

    console.log("\n== a permission request, left to the screen with Grok ==")
    await voice.screen({ callID: call.callID, sessionID: asking }, { location })
    // What is said next began after the switch, by more than the microphone's time is kept to.
    await Bun.sleep(300)
    const wants = "在项目里创建一个文件，名字叫 hello.txt，内容写 hello。"
    says(wants)
    await eventually("the message", () => sent(wants), 15)
    const notice = await eventually("the notice", () => forced().find((text) => text.includes("请在屏幕上决定")), 90)
    console.log(`  told: ${notice}`)
    await eventually("the notice to be heard", () => read().some((event) => event.data.text === notice), 45)
    await Bun.sleep(200)
    says("允许一次。")
    await eventually(
      "the words to be left to the screen",
      () => drafts("dropped").find((event) => event.data.reason === "screen"),
      15,
    )
    await Bun.sleep(2_000)
    check(!sent("允许一次。"), "a bare answer is not sent to the session")
    const replied = () => seen.some((event) => event.type === "permission.replied" && event.data.sessionID === asking)
    check(!replied(), "nothing said allowed it")

    console.log("\n== a message queued behind the work that waits for that permission ==")
    await voice.screen({ callID: call.callID, sessionID: asking, followUp: "queue" }, { location })
    await Bun.sleep(300)
    const behind = "然后用一句话告诉我一个星期有几天。"
    says(behind)
    await eventually("the message", () => sent(behind), 15)
    await Bun.sleep(1_000)
    const waiting = queuedOn(asking)[0]
    const takenUp = () =>
      seen.find((event) => event.type === "session.inbox.delivered" && event.data.inboxID === waiting)
    const statuses = () => seen.filter((event) => event.type === "task" && event.data.text === behind)
    check(waiting !== undefined && !takenUp(), "it waits in the session's queue")
    check(statuses().at(-1)?.data.status === "queued", "and is shown as queued")
    const readQueued = read().length
    const request = seen.find((event) => event.type === "permission.asked" && event.data.sessionID === asking)!
    await client.permission.reply({ sessionID: asking, requestID: String(request.data.id), decision: "once" })
    await eventually(
      "the file",
      () => (readdirSync(here).some((name) => name.toLowerCase() === "hello.txt") ? true : undefined),
      60,
    )
      .then(() => check(true, "the session went on and wrote the file"))
      .catch(() => check(false, "the session went on and wrote the file"))
    await eventually("the queued message's turn", takenUp, 60)
    const turn = await answered(asking, behind)
    const meant = turn.user.metadata?.saySo as { call?: { joined?: boolean } } | undefined
    check(meant?.call?.joined === false, "it says it joined nothing")
    await eventually("it to be done", () => statuses().at(-1)?.data.status === "done" || undefined, 15)
    const marked = spokenPassage(turn.answer)
    await eventually(
      "its answer to be read",
      () =>
        read()
          .slice(readQueued)
          .find((event) => !marked || String(event.data.text).includes(marked)),
      30,
    )
    check(true, "its answer is read once its turn has come")
    await Bun.sleep(1_500)

    console.log("\n== hanging up ==")
    says("挂断。")
    const ended = await eventually("the call to end", () => seen.find((event) => event.type === "state"), 10)
    check(
      ended.data.state === "closed" && ended.data.code === "voice",
      "the call ended by voice",
      String(ended.data.message),
    )
    await eventually("the audio link to close", () => heard.closed || undefined, 5)
    check(!(await listening(Number(new URL(call.url).port))), "the audio relay port is closed")
  } finally {
    clearInterval(serving)
    clearInterval(heartbeat)
    await voice.stop({ callID: call.callID }, { location }).catch(() => undefined)
    heard.socket.close()
  }
  const strays = (grok!.received as { type?: string }[]).filter((message) => message.type === "response.create")
  check(strays.length === 0, "Grok was never asked for an answer of its own")
}

// A speech output that breaks off, on the local engine

/** Quiet, a tone as loud as speech and enough quiet to end the stretch, at the pace the helper sends. */
async function utter(socket: WebSocket, words: string) {
  console.log(`  said: ${words}`)
  local.heard.push(words)
  const pcm = Buffer.alloc((500 + 400 + 1_500) * 48)
  for (let index = 500 * 24; index < 900 * 24; index++)
    pcm.writeInt16LE(Math.round(Math.sin(index / 8) * 6_000), index * 2)
  for (let at = 0; at < pcm.length; at += 960) {
    socket.send(pcm.subarray(at, at + 960))
    // oxlint-disable-next-line no-await-in-loop -- one piece after another, as they would come
    await Bun.sleep(20)
  }
}

async function onLocal(
  title: string,
  permissions: readonly unknown[],
  run: (socket: WebSocket, id: string) => Promise<void>,
) {
  const id = await session(title, here, permissions)
  seen.length = 0
  local.fragments.length = 0
  local.read.length = 0
  const call = await voice.start({ sessionID: id, engine: "local" }, { location })
  const heard = await listener(call, false)
  const heartbeat = setInterval(
    () => void voice.alive({ callID: call.callID }, { location }).catch(() => undefined),
    5_000,
  )
  try {
    await run(heard.socket, id)
  } finally {
    clearInterval(heartbeat)
    await voice.stop({ callID: call.callID }, { location }).catch(() => undefined)
    heard.socket.close()
  }
}

async function breaksOff() {
  console.log("\n== a speech output that breaks off in an answer ==")
  await onLocal("Voice e2e broken answer (safe to delete)", [ALLOW_ALL], async (socket, id) => {
    const wants = "二加三等于几？"
    await utter(socket, wants)
    await eventually("the message", () => sent(wants), 15)
    await answered(id, wants)
    await eventually("the reading to break off", () => read().length >= 1 || undefined, 20)
    await Bun.sleep(1_500)
    check(local.fragments.length === 1, "the first output was asked for the passage", local.fragments.join(" | "))
    check(local.read.length === 0, "and no other voice of the list stepped in", local.read.join(" | "))
  })

  console.log("\n== a voice that gives no sound for a permission question ==")
  local.mute = true
  const ask = [ALLOW_ALL, { action: "edit", resource: "*", effect: "ask" }]
  await onLocal("Voice e2e broken question (safe to delete)", ask, async (socket, id) => {
    const wants = "在项目里创建一个文件，名字叫 again.txt，内容写 again。"
    await utter(socket, wants)
    await eventually("the question from the system's voice", () => local.fragments.length || undefined, 90)
    const question = local.fragments[0]
    await eventually("the question to be heard", () => read().some((event) => event.data.text === question), 45)
    check(
      seen.some((event) => event.data.code === "readInstead"),
      "the call says that the system's voice reads",
    )
    check(local.read.length === 0, "and no other voice of the list was asked", local.read.join(" | "))
    await Bun.sleep(300)
    check(
      !seen.some((event) => event.type === "permission.replied" && event.data.sessionID === id),
      "nothing was allowed before the question was heard and answered",
    )
    await utter(socket, "允许一次。")
    await eventually(
      "the answer to the request",
      () => seen.some((event) => event.type === "permission.replied" && event.data.sessionID === id) || undefined,
      15,
    )
    check(true, "the request was answered once the whole question had been heard")
  })
}

// The live call

function loudness(samples: Int16Array) {
  const window = RATE / 100
  const levels: number[] = []
  for (let start = 0; start + window <= samples.length; start += window) {
    let energy = 0
    for (let index = start; index < start + window; index++) energy += samples[index] * samples[index]
    levels.push(Math.sqrt(energy / window))
  }
  return levels
}

function readWav(file: string) {
  const bytes = readFileSync(file)
  const data = bytes.indexOf("data", 12, "latin1")
  const pcm = bytes.subarray(data + 8)
  return new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2))
}

function writeWav(file: string, samples: Int16Array) {
  const header = Buffer.alloc(44)
  header.write("RIFF", 0, "latin1")
  header.writeUInt32LE(36 + samples.byteLength, 4)
  header.write("WAVEfmt ", 8, "latin1")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(RATE, 24)
  header.writeUInt32LE(RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36, "latin1")
  header.writeUInt32LE(samples.byteLength, 40)
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]))
}

/** One stretch of speech as PCM, cut to its words. */
async function synthesize(text: string, name: string) {
  const aiff = path.join(scratch, `${name}.aiff`)
  const raw = path.join(scratch, `${name}.pcm`)
  await Bun.$`say -v ${values.say} -o ${aiff} ${text}`.quiet()
  await Bun.$`ffmpeg -y -loglevel error -i ${aiff} -ar ${RATE} -ac 1 -f s16le ${raw}`.quiet()
  const bytes = readFileSync(raw)
  const clip = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2))
  const levels = loudness(clip)
  const first = levels.findIndex((level) => level > 300)
  const last = levels.findLastIndex((level) => level > 300)
  return clip.slice(Math.max(0, Math.round((first / 100 - 0.03) * RATE)), Math.round(((last + 1) / 100 + 0.06) * RATE))
}

/**
 * What is said on the live call: stretches of speech, and the quiet before each, in seconds.
 * The service ends a stretch after a second of quiet, so the first sentence has one pause that
 * ends just as it does, where words have been seen to go missing, and two that are clear of it.
 */
const USUAL: { at: number; parts: { text: string; after: number }[]; what: string }[] = [
  {
    at: 3,
    what: "a sentence with pauses in it",
    parts: [
      { text: "二加三等于几？", after: 0 },
      { text: "七乘以八等于几？", after: 1.1 },
      { text: "十减四等于几？", after: 1.4 },
      { text: "三个都用一句话告诉我。", after: 1.8 },
    ],
  },
  {
    at: 48,
    what: "a sentence that is withdrawn",
    parts: [
      { text: "给我讲一个很长的笑话。", after: 0 },
      { text: "撤回。", after: 1.9 },
    ],
  },
  { at: 60, what: "said again, differently", parts: [{ text: "用一句话告诉我一年有几个月。", after: 0 }] },
  {
    at: 92,
    what: "a sentence sent with the fixed phrase",
    parts: [
      { text: "用一句话告诉我一周有几天。", after: 0 },
      { text: "发送。", after: 1.9 },
    ],
  },
  { at: 124, what: "hanging up", parts: [{ text: "挂断。", after: 0 }] },
]
/** Sentences that have nothing to do with each other, so that each can be found in what arrives. */
const SENTENCES = [
  "今天天气很好。",
  "我想喝一杯咖啡。",
  "小猫在沙发上睡觉。",
  "火车马上就要出发。",
  "他喜欢打篮球。",
  "苹果是红色的。",
]
const GAPS = values.gaps.split(",").map(Number)
const SAID = values.lost
  ? [
      {
        at: 2,
        what: "sentences, each begun a while after the last",
        parts: SENTENCES.slice(0, GAPS.length + 1).map((text, index) => ({ text, after: index ? GAPS[index - 1] : 0 })),
      },
    ]
  : USUAL
/** The call is ended after this many seconds. The short one leaves ten seconds for what is sent again to arrive. */
const LIMIT = values.lost ? Math.ceil(2 + SENTENCES.length * 1.9 + GAPS.reduce((sum, gap) => sum + gap, 0) + 10) : 138

/**
 * Grok's hearing, for a rehearsal: it listens to the audio it is sent, the way the service did
 * on the call of 25 December, 05:31 UTC (`direct-lost-live-2026-12-25T05-31-07-174Z`), with
 * that call's delays, so that its events come in that call's order. Speech is reported 200 ms
 * after it begins, and over 1.6 s after it ends. The stretch is taken in a third of a second
 * later or more, unless speech has gone on; its words follow, and with them Grok's own answer
 * starts. Speech that Grok notices
 * between taking a stretch in and starting its answer is not reported as it begins: its
 * beginning is reported together with its end. Speech noticed during the answer is reported
 * when the answer ends. No audio is thrown away: the words of a stretch are those of the
 * sentences its audio covers, and audio that is sent a second time, which is told by its
 * bytes, is in it a second time. The lone word of the earlier call that was never reported
 * at all is modelled only as the worst case, with `--deaf`: such speech is in no transcript,
 * whatever is done.
 */
function hearingOf(mock: MockGrok, spoken: { text: string; start: number; end: number }[]) {
  const COMMIT = [330, 330, 1_010, 340, 680]
  // The first is 230 ms on the call; longer here, so that a slow machine still lands inside it.
  const WORDS = [400, 0, 0, 20, 0]
  const ANSWER = [780, 570, 80, 270, 360]
  type Span = [from: number, to: number]
  let position = 0
  let stops = 0
  let round = 0
  let items = 0
  /** File time less stream position, from the first sound. */
  let offset: number | undefined
  const first = new Map<string, number>()
  let run: { loud: number; fresh: Span[]; again: Span[]; from: number } | undefined
  let quiet = 0
  let speaking = false
  /** Between taking a stretch in and starting the answer to it. */
  let busy = false
  /** With `--deaf`: the speech under way is not heard. */
  let lost = false
  let still = 0
  let began: number | undefined
  let ahead = 0
  let level: number | undefined
  let answering = false
  /** Reports held back until the answer ends. */
  let held: Record<string, unknown>[] = []
  let item: { id: string; fresh: Span[]; again: Span[]; start: number; unsaid: boolean } | undefined
  let taking: Timer | undefined
  const wordsOf = (spans: Span[]) =>
    spoken
      .map((part) => {
        const [from, to] = [part.start * 1000 - (offset ?? 0), part.end * 1000 - (offset ?? 0)]
        const covered = spans.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0)
        const share = covered / (to - from)
        if (share >= 0.85) return part.text
        return share >= 0.2 ? part.text.slice(Math.floor(part.text.length * (1 - share))) : ""
      })
      .join("")
  const report = (event: Record<string, unknown>) => (answering ? held.push(event) : mock.emit(event))
  const take = (taken: NonNullable<typeof item>) => {
    taking = undefined
    item = undefined
    busy = true
    const turn = round++
    mock.emit({ type: "input_audio_buffer.committed", item_id: taken.id })
    setTimeout(
      () => {
        mock.emit({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: taken.id,
          transcript: wordsOf(taken.fresh) + wordsOf(taken.again),
        })
        busy = false
        answering = true
        const id = `own_${++own}`
        mock.emit({ type: "response.created", response: { id, status: "in_progress" } })
        mock.emit({ type: "response.output_audio_transcript.delta", response_id: id, item_id: id, delta: "好的。" })
        mock.emit({
          type: "response.output_audio.delta",
          response_id: id,
          item_id: id,
          delta: Buffer.alloc(RATE, 1).toString("base64"),
        })
        setTimeout(
          () => {
            mock.emit({ type: "response.done", response: { id, status: "completed" } })
            answering = false
            for (const event of held) mock.emit(event)
            held = []
          },
          ANSWER[turn % ANSWER.length],
        )
      },
      WORDS[turn % WORDS.length],
    )
  }
  return (pcm: Buffer) => {
    const ms = pcm.length / 48
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2))
    let energy = 0
    for (const sample of samples) energy += (sample / 32_768) ** 2
    const key = String(Bun.hash(pcm))
    const origin = first.get(key)
    const sound = Math.sqrt(energy / Math.max(1, samples.length)) >= 0.01
    const at = position
    position += ms
    still = sound ? 0 : still + ms
    if (still >= 1_000) lost = false
    // What is sent again comes all at once and moves everything after it in the stream: by how
    // much is how far the stream has got ahead of the time that has passed.
    began ??= performance.now() - at
    ahead = Math.max(ahead, position - (performance.now() - began))
    if (sound) level ??= ahead
    const came = at - Math.round((ahead - (level ?? ahead)) / 20) * 20
    if (sound && origin === undefined) first.set(key, came)
    const loud = sound && !(values.deaf && (lost || origin !== undefined))
    if (!loud) {
      quiet += ms
      if (!speaking && quiet > 300) run = undefined
      if (!speaking || quiet < 1_600 || !item) return
      speaking = false
      run = undefined
      if (item.unsaid)
        report({ type: "input_audio_buffer.speech_started", item_id: item.id, audio_start_ms: Math.round(item.start) })
      item.unsaid = false
      report({ type: "input_audio_buffer.speech_stopped", item_id: item.id, audio_end_ms: Math.round(position - 300) })
      const taken = item
      taking = setTimeout(() => take(taken), COMMIT[stops++ % COMMIT.length])
      return
    }
    quiet = 0
    offset ??= spoken[0].start * 1000 - came
    // The same bytes a second time are the same speech, wherever they now lie in the stream.
    const span: Span = [origin ?? came, (origin ?? came) + ms]
    if (speaking && item) return void (origin === undefined ? item.fresh : item.again).push(span)
    run ??= { loud: 0, fresh: [], again: [], from: at }
    run.loud += ms
    ;(origin === undefined ? run.fresh : run.again).push(span)
    if (run.loud < 200) return
    if (values.deaf && busy && !item) {
      lost = true
      run = undefined
      return
    }
    speaking = true
    // Speech that goes on before the stretch was taken in is the same stretch.
    if (taking) clearTimeout(taking)
    taking = undefined
    const begun = !item
    item ??= { id: `heard_${++items}`, fresh: [], again: [], start: position, unsaid: false }
    item.fresh.push(...run.fresh)
    item.again.push(...run.again)
    // What Grok notices as it takes a stretch in, it keeps to itself until the speech is over.
    if (busy && begun) item.unsaid = true
    else report({ type: "input_audio_buffer.speech_started", item_id: item.id, audio_start_ms: Math.round(position) })
  }
}

type Logged = Record<string, unknown> & { at: string; type: string }
/** The words alone: no punctuation and no spacing. */
const bare = (text: string) => text.replace(/[\s\p{P}\p{S}]+/gu, "")

async function live() {
  const input = path.join(out, "microphone.wav")
  const output = path.join(out, "reply.wav")
  const track = new Int16Array(LIMIT * RATE)
  /** Where each stretch of speech lies in the recording, in seconds. */
  const spoken: { text: string; start: number; end: number; group: number }[] = []
  for (const [group, utterance] of SAID.entries()) {
    let at = utterance.at
    for (const [index, part] of utterance.parts.entries()) {
      // One clip at a time: each uses the speech synthesizer.
      // oxlint-disable-next-line no-await-in-loop
      const clip = await synthesize(part.text, `said-${group}-${index}`)
      at += part.after
      track.set(clip.subarray(0, Math.max(0, track.length - Math.round(at * RATE))), Math.round(at * RATE))
      spoken.push({ text: part.text, start: at, end: at + clip.length / RATE, group })
      at += clip.length / RATE
    }
  }
  writeWav(input, track)
  for (const part of spoken) console.log(`  ${part.start.toFixed(2)}–${part.end.toFixed(2)} s  ${part.text}`)

  const main = await session("Voice e2e live (safe to delete)")
  const helper = new HelperProcess(findHelper(), {})
  const opened = Date.now()
  const call = await voice.start({ sessionID: main }, { location })
  await helper.start({ input: { file: input }, output: { file: output } })
  const zero = Date.now()
  await helper.connect(call.url, call.token)
  console.log(`call    ${call.callID}, voice ${call.voice}, connected in ${Date.now() - opened} ms`)
  for (const notice of call.notices ?? []) console.log(`  notice: ${notice}`)
  const heartbeat = setInterval(
    () => void voice.alive({ callID: call.callID }, { location }).catch(() => undefined),
    5_000,
  )
  // In a rehearsal the stand-in hears each stretch where the recording has it: its start a
  // third of a second late, and its end and its words after a second of quiet, as the service does.
  const serving = grok ? setInterval(serve, 20) : undefined
  if (grok && values.lost) onAudio = hearingOf(grok, spoken)
  const hearing =
    grok && !values.lost
      ? spoken.flatMap((part, index) => [
          setTimeout(
            // Under the name the stand-in gives the stretch when it ends.
            () => grok!.emit({ type: "input_audio_buffer.speech_started", item_id: `turn_${index + 1}` }),
            zero + (part.start + 0.3) * 1000 - Date.now(),
          ),
          setTimeout(() => says(part.text), zero + (part.end + 1.35) * 1000 - Date.now()),
        ])
      : []
  const ended = Promise.withResolvers<void>()
  const watching = setInterval(() => {
    if (seen.some((event) => event.type === "state")) ended.resolve()
  }, 100)
  await Promise.race([ended.promise, Bun.sleep(LIMIT * 1000)])
  clearInterval(watching)
  clearInterval(heartbeat)
  clearInterval(serving)
  for (const timer of hearing) clearTimeout(timer)
  const closed = seen.find((event) => event.type === "state")
  if (!closed) await voice.stop({ callID: call.callID }, { location }).catch(() => undefined)
  const lasted = (Date.now() - opened) / 1000
  await helper.close()
  await Bun.sleep(1_000)

  const seconds = (at: number) => (at - zero) / 1000
  const when = (entry: Logged) => seconds(Date.parse(entry.at))
  const logs = path.join(state, "opencode-sayso", "calls")
  const log = readdirSync(logs)
    .filter((name) => name.includes(call.callID))
    .flatMap((name) => readFileSync(path.join(logs, name), "utf8").split("\n"))
    .filter(Boolean)
    .map((entry) => JSON.parse(entry) as Logged)
  writeFileSync(path.join(out, "call.jsonl"), log.map((entry) => JSON.stringify(entry)).join("\n"))
  const stretches: { start: number; end: number }[] = []
  for (const [index, level] of loudness(readWav(output)).entries()) {
    if (level <= 200) continue
    const last = stretches.at(-1)
    if (last && index / 100 - last.end < 0.6) last.end = (index + 1) / 100
    else stretches.push({ start: index / 100, end: (index + 1) / 100 })
  }
  const users = (await messages(main)).filter((message) => message.type === "user")
  if (values.lost) {
    const rewinds = log.filter((entry) => entry.type === "rewind")
    console.log("\n== what Grok reported, in order ==")
    for (const entry of log) {
      if (entry.type === "event" && ["speech-started", "speech-stopped", "committed"].includes(String(entry.kind)))
        console.log(
          `  ${when(entry).toFixed(2)} s  ${String(entry.kind)}${entry.audioStartMs === undefined ? "" : ` at ${String(entry.audioStartMs)} ms`}`,
        )
      if (entry.type === "event" && entry.kind === "user-transcript")
        console.log(`  ${when(entry).toFixed(2)} s  words: ${String(entry.text)}`)
      if (entry.type === "event" && entry.kind === "response-created")
        console.log(`  ${when(entry).toFixed(2)} s  a response starts`)
      if (entry.type === "rewind") {
        const { at: _at, type: _type, what, ...rest } = entry
        console.log(`  ${when(entry).toFixed(2)} s  REWIND ${String(what)} ${JSON.stringify(rest)}`)
      }
      if (entry.type === "message") console.log(`  ${when(entry).toFixed(2)} s  MESSAGE ${String(entry.text)}`)
      if (entry.type === "unsent")
        console.log(`  ${when(entry).toFixed(2)} s  UNSENT (${String(entry.reason)}) ${String(entry.text)}`)
    }
    console.log("\n== sentence by sentence ==")
    const arrived = bare(users.map((user) => user.text ?? "").join(""))
    const verdicts: Record<string, unknown>[] = []
    for (const [index, part] of spoken.entries()) {
      const wanted = bare(part.text)
      const times = arrived.split(wanted).length - 1
      // Without its first words, the rest of it may still be there: the longest end of it that arrived.
      const letters = [...wanted]
      const from = letters.findIndex((_, start) => arrived.includes(letters.slice(start).join("")))
      const rest = from < 0 ? "" : letters.slice(from).join("")
      const verdict =
        times === 1
          ? "heard"
          : times > 1
            ? `DOUBLED (${times} times)`
            : rest.length >= 2
              ? `LOST ITS START (“${letters.slice(0, from).join("")}” is missing${arrived.split(rest).length > 2 ? ", the rest is there twice" : ""})`
              : "LOST"
      const gap = index ? `${(part.start - spoken[index - 1].end).toFixed(2)} s after the last word` : "first"
      verdicts.push({ sentence: part.text, begun: gap, verdict })
      console.log(`  ${verdict.padEnd(8)} ${part.text}  (${gap}, ${part.start.toFixed(2)}–${part.end.toFixed(2)} s)`)
    }
    console.log(`\n  messages in the session: ${users.map((user) => `“${user.text ?? ""}”`).join("  ")}`)
    const told = log.filter((entry) => entry.type === "unsent" && entry.reason === "unheard").length
    note("speech sent to Grok a second time", `${rewinds.filter((entry) => entry.what === "sent").length} times`)
    note("stretches reported to the user as not heard", String(told))
    writeFileSync(
      path.join(out, "sentences.json"),
      JSON.stringify({ verdicts, messages: users.map((user) => user.text) }, null, 2),
    )
    check(
      verdicts.every((entry) => entry.verdict === "heard") || told > 0,
      "every sentence arrived once, or the user was told that something was not heard",
      verdicts.map((entry) => String(entry.verdict)).join(", "),
    )
    check(!verdicts.some((entry) => String(entry.verdict).startsWith("DOUBLED")), "no sentence arrived twice")
    if (told > 0)
      check(
        log.some(
          (entry) => entry.type === "read" && entry.kind === "line" && /没听清|missed a bit/.test(String(entry.text)),
        ),
        "they were told aloud that a bit was not heard",
      )
    note("connected", `${lasted.toFixed(0)} s`)
    console.log(`log     ${path.join(out, "call.jsonl")}`)
    return
  }

  console.log("\n== what was said, and what was heard, stretch by stretch ==")
  const heardWords = log.filter((entry) => entry.type === "event" && entry.kind === "user-transcript")
  for (const part of spoken) console.log(`  said  ${part.start.toFixed(2)}–${part.end.toFixed(2)} s  ${part.text}`)
  for (const entry of heardWords) console.log(`  heard ${when(entry).toFixed(2)} s  ${String(entry.text)}`)
  const edges = log.filter(
    (entry) => entry.type === "event" && ["speech-started", "speech-stopped", "committed"].includes(String(entry.kind)),
  )
  console.log(
    `  ${edges.map((entry) => `${String(entry.kind).replace("speech-", "")} ${when(entry).toFixed(2)}`).join(", ")}`,
  )

  console.log("\n== side by side ==")
  const outcomes = seen.filter(
    (event) =>
      event.type === "draft" &&
      (event.data.state === "sent" || (event.data.state === "dropped" && event.data.reason !== "nothing")),
  )
  const reads = log.filter((entry) => entry.type === "read")
  const firstSounds = log.filter((entry) => entry.type === "event" && String(entry.name ?? "").startsWith("audio:"))
  const finals = seen.filter((event) => event.type === "transcript" && event.data.final && event.data.text)
  const rows: Record<string, unknown>[] = []
  for (const [group, utterance] of SAID.entries()) {
    const parts = spoken.filter((part) => part.group === group)
    const end = parts.at(-1)!.end
    const next = spoken.find((part) => part.group === group + 1)?.start ?? LIMIT
    const draft = outcomes.find((event) => seconds(event.at) > parts[0].start && seconds(event.at) < next)
    const wasSent = draft?.data.state === "sent"
    const message = wasSent ? users.find((user) => user.text === draft.data.text) : undefined
    // Its answer is what is read between this message and the next thing said.
    const given = wasSent
      ? reads.find((entry) => entry.kind === "answer" && when(entry) > seconds(draft.at) && when(entry) < next + 1)
      : undefined
    const readAt = given ? when(given) : undefined
    const wrote =
      readAt === undefined
        ? undefined
        : seen.findLast(
            (event) =>
              event.type === "session.text.ended" && event.at > draft!.at && seconds(event.at) <= readAt + 0.05,
          )
    const answer = wrote ? String(wrote.data.text) : undefined
    const passage = answer === undefined ? undefined : spokenPassage(answer)
    const heardToEnd = readAt === undefined ? undefined : finals.find((event) => seconds(event.at) > readAt)
    const firstSound = readAt === undefined ? undefined : firstSounds.find((entry) => when(entry) >= readAt)
    const played = readAt === undefined ? undefined : stretches.find((stretch) => stretch.start >= readAt - 0.05)
    const row = {
      what: utterance.what,
      said: parts.map((part) => part.text).join(" ⏸ "),
      outcome: draft
        ? `${String(draft.data.state)}${draft.data.reason ? ` (${String(draft.data.reason)})` : ""}`
        : "nothing",
      message: wasSent ? String(draft.data.text) : "—",
      inSession: message !== undefined,
      speechEndToSent: wasSent ? Math.round((seconds(draft.at) - end) * 1000) : undefined,
      answer: answer ?? "—",
      passageWritten: answer === undefined ? "—" : (passage ?? "(none marked: the opening of the answer is read)"),
      passageGiven: given ? String(given.text) : "—",
      passageSpoken: heardToEnd ? String(heardToEnd.data.text) : "—",
      writtenToFirstSound: wrote && firstSound ? Math.round((when(firstSound) - seconds(wrote.at)) * 1000) : undefined,
      writtenToPlayed: wrote && played ? Math.round((played.start - seconds(wrote.at)) * 1000) : undefined,
    }
    rows.push(row)
    console.log(`\n${utterance.what}`)
    console.log(`  said             ${row.said}`)
    console.log(`  outcome          ${row.outcome}`)
    console.log(`  message          ${row.message}${row.inSession ? "  (in the session)" : ""}`)
    if (row.speechEndToSent !== undefined) console.log(`  end of speech → sent        ${row.speechEndToSent} ms`)
    console.log(`  passage written  ${row.passageWritten}`)
    console.log(`  passage spoken   ${row.passageSpoken}`)
    if (row.writtenToFirstSound !== undefined)
      console.log(
        `  written → first sound       ${row.writtenToFirstSound} ms at the plugin, ${String(row.writtenToPlayed)} ms in the recording`,
      )
  }
  writeFileSync(path.join(out, "side-by-side.json"), JSON.stringify(rows, null, 2))

  console.log("\n== checks ==")
  const sentTo = (type: string) =>
    log.filter(
      (entry) =>
        entry.type === "send" &&
        ((entry.message as { type?: string } | undefined)?.type === type ||
          (entry.message as { item?: { type?: string } } | undefined)?.item?.type === type),
    )
  const created = log.filter((entry) => entry.type === "event" && entry.kind === "response-created")
  const cancels = sentTo("response.cancel")
  note(
    "responses Grok started",
    `${created.length}: ${sentTo("force_message").length} texts were given to it to say, ${cancels.length} were stopped`,
  )
  const errors = log.filter((entry) => entry.type === "error" || (entry.type === "event" && entry.kind === "error"))
  check(
    errors.length === 0,
    "the service reported no error, so it takes response.cancel as it is sent",
    JSON.stringify(errors).slice(0, 300),
  )
  console.log(`  response.cancel as sent: ${JSON.stringify(cancels[0]?.message ?? null)}`)
  check(
    rows[0].outcome === "sent" && rows[0].inSession === true,
    "the sentence with pauses is one message in the session",
    String(rows[0].message),
  )
  check(rows[1].outcome === "dropped (withdrawn)", "the withdrawn sentence was not sent", String(rows[1].outcome))
  check(rows[2].outcome === "sent", "the sentence said again was sent", String(rows[2].message))
  check(rows[3].outcome === "sent", "the sentence followed by 发送 was sent", String(rows[3].message))
  // A message goes after the hold whether or not the phrase was heard, so the phrase is looked for by itself.
  const phrases = log.filter((entry) => entry.type === "phrase")
  const obeyed = (order: string, group: number) => {
    const from = spoken.find((part) => part.group === group)!.start
    const found = phrases.find((entry) => entry.order === order && when(entry) > from && when(entry) < from + 15)
    const word = spoken.findLast((part) => part.group === group)!
    return found ? `${Math.round((when(found) - word.end) * 1000)} ms after the word` : undefined
  }
  for (const [order, group, word] of [
    ["withdraw", 1, "撤回"],
    ["send", 3, "发送"],
    ["hangup", 4, "挂断"],
  ] as const)
    check(obeyed(order, group) !== undefined, `the phrase ${word} was heard and acted on`, obeyed(order, group))
  const lastWord = (group: number) =>
    spoken.findLast((part) => part.group === group && !["发送。", "撤回。"].includes(part.text))!.end
  const sentAfter = (group: number) => {
    const went = outcomes.find(
      (event) => event.data.state === "sent" && seconds(event.at) > spoken.find((part) => part.group === group)!.start,
    )
    return went ? `${Math.round((seconds(went.at) - lastWord(group)) * 1000)} ms` : "not sent"
  }
  note("from the last word of the sentence to the message", `${sentAfter(0)}, ${sentAfter(2)} and ${sentAfter(3)}`)
  const ownDone = log.flatMap((entry) => {
    const event =
      entry.type === "grok" ? (entry.event as { type?: string; response?: { id: string; status: string } }) : {}
    return event.type === "response.done" &&
      event.response &&
      cancels.some((cancel) => (cancel.message as { response_id?: string }).response_id === event.response!.id)
      ? [event.response.status]
      : []
  })
  note(
    "responses told to stop",
    `${ownDone.filter((status) => status === "cancelled").length} stopped, ${ownDone.filter((status) => status === "completed").length} ran to their end unheard`,
  )
  check(
    users.length === rows.filter((row) => row.outcome === "sent").length,
    "the session holds those messages and no other",
    users.map((user) => user.text).join(" | "),
  )
  check(
    closed?.data.code === "voice",
    "the call ended by voice",
    String(closed?.data.message ?? "it had to be hung up"),
  )
  const readRows = rows.filter((row) => row.passageGiven !== "—")
  check(
    readRows.length === rows.filter((row) => row.outcome === "sent").length,
    "every message that was sent had an answer read aloud",
    `${readRows.length}`,
  )
  check(
    readRows.length > 0 && readRows.every((row) => row.passageSpoken === row.passageGiven),
    "every passage was spoken as it was given, to its end",
  )
  note(
    "answers that marked their passage",
    `${readRows.filter((row) => !String(row.passageWritten).startsWith("(")).length} of ${readRows.length}`,
  )
  // Sound outside a reading would be an answer of Grok's own getting through.
  const ends = log.filter((entry) => entry.type === "read-end")
  const over = (entry: Logged) => ends.find((end) => when(end) >= when(entry))
  const windows = reads.map((entry) => ({
    start: when(entry) - 0.3,
    end: (over(entry) ? when(over(entry)!) : LIMIT) + 1,
    text: String(entry.text),
  }))
  const stray = stretches.filter(
    (stretch) => !windows.some((window) => stretch.start >= window.start && stretch.end <= window.end),
  )
  for (const stretch of stretches)
    console.log(
      `    sound ${stretch.start.toFixed(2)}–${stretch.end.toFixed(2)} s${stray.includes(stretch) ? "  NOT A READING" : ""}`,
    )
  for (const window of windows)
    console.log(
      `    read  ${(window.start + 0.3).toFixed(2)}–${(window.end - 1).toFixed(2)} s  ${window.text.slice(0, 60)}`,
    )
  check(
    stray.length === 0,
    "no sound reached the speaker but what was read",
    `${stretches.length} stretches of sound, ${reads.length} texts read`,
  )
  check(!(await listening(Number(new URL(call.url).port))), "the audio relay port is closed")
  note("connected", `${lasted.toFixed(0)} s`)
  console.log(`reply   ${output}`)
  console.log(`log     ${path.join(out, "call.jsonl")}`)
}

// The local voice

/** The processes of the text-to-speech service this run started, told by its reference file. */
const speechProcesses = async () =>
  (await Bun.$`pgrep -f ${path.resolve(values["ref-text"]!)}`.nothrow().quiet().text()).trim()

/** What a process holds in memory, in megabytes, as Activity Monitor counts it. */
async function footprint(pid: string | number) {
  const text = await Bun.$`/usr/bin/footprint -p ${String(pid)}`.nothrow().quiet().text()
  const found = /phys_footprint: ([\d.]+) (KB|MB|GB)/.exec(text)
  if (!found) return undefined
  return Number(found[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[found[2] as "KB" | "MB" | "GB"]
}

/** What is said on the local call, and when, in seconds. A part with `after` follows the one before it by that much quiet. */
const LOCAL_SAID: { at?: number; after?: number; text: string; what: string }[] = [
  ...SENTENCES.map((text, index) =>
    index ? { after: [1.6, 1.9, 2.2, 2.6, 3.0][index - 1], text, what: "sentence" } : { at: 3, text, what: "sentence" },
  ),
  { at: 60, text: "用一句话告诉我，一年有几个月。", what: "question" },
  { at: 85, text: "用一句话告诉我一周有几天。", what: "to send" },
  { after: 1.9, text: "发送。", what: "send" },
  { at: 110, text: "用八句话介绍一下北京。", what: "long" },
  { at: 133, text: "等一下，先用一句话告诉我一年有几个季节。", what: "interruption" },
  { at: 165, text: "在项目里创建一个文件，名字叫 hello.txt，内容写 hello。", what: "permission" },
  { at: 200, text: "允许。", what: "allow" },
  { at: 230, text: "挂断。", what: "hang up" },
]
const LOCAL_LIMIT = 245

async function localCall() {
  const spoken: { text: string; what: string; start: number; end: number }[] = []
  const track = new Int16Array(LOCAL_LIMIT * RATE)
  for (const [index, part] of LOCAL_SAID.entries()) {
    // One clip at a time: each uses the speech synthesizer.
    // oxlint-disable-next-line no-await-in-loop
    const clip = await synthesize(part.text, `local-${index}`)
    const start = part.at ?? spoken[index - 1].end + (part.after ?? 0)
    track.set(clip, Math.round(start * RATE))
    spoken.push({ text: part.text, what: part.what, start, end: start + clip.length / RATE })
  }
  const input = path.join(out, "microphone.wav")
  const output = path.join(out, "speaker.wav")
  writeWav(input, track)
  for (const part of spoken) console.log(`  ${part.start.toFixed(2)}–${part.end.toFixed(2)} s  ${part.text}`)
  const the = (what: string) => spoken.find((part) => part.what === what)!

  const main = await session("本地通话", here, [ALLOW_ALL, { action: "edit", resource: "*", effect: "ask" }])
  check(!(await speechProcesses()), "no text-to-speech process before the call")
  const hexBefore = (await Bun.$`pgrep -x hex`.nothrow().quiet().text()).trim()
  const helper = new HelperProcess(findHelper(), {})
  const opened = Date.now()
  const call = await voice.start({ sessionID: main }, { location })
  const setUp = Date.now() - opened
  console.log(`call    ${call.callID}, voice ${call.voice}, engine ${call.engine}, set up in ${setUp} ms`)
  for (const notice of call.notices ?? []) console.log(`  notice: ${notice}`)
  if (call.engine !== "local") {
    // Grok took the call after all: it is ended before a word is said.
    await voice.stop({ callID: call.callID }, { location }).catch(() => undefined)
    return check(false, "the call is on the local voice", `engine ${call.engine}`)
  }
  check(call.voice === "Qwen3-TTS", "the call is on the local voice")
  if (values.connection) {
    check(call.switched === true, "it went to the local voice because Grok could not take it")
    check(
      (call.notices ?? []).some((notice) => notice.includes("uses the local voice")),
      "and the user is told so",
      (call.notices ?? []).join(" | "),
    )
  }
  const speechPid = await speechProcesses()
  check(Boolean(speechPid), "the text-to-speech process runs during the call", speechPid.replaceAll("\n", " "))
  await helper.start({ input: { file: input }, output: { file: output } })
  const zero = Date.now()
  await helper.connect(call.url, call.token)
  const heartbeat = setInterval(
    () => void voice.alive({ callID: call.callID }, { location }).catch(() => undefined),
    5_000,
  )
  /** Memory of the text-to-speech service, the audio helper and the server, as the call goes on. */
  const memory: { at: number; speech?: number; helper?: number; server?: number }[] = []
  const helperPid = (await Bun.$`pgrep -f ${findHelper()}`.nothrow().quiet().text()).trim().split("\n")[0]
  const measuring = setInterval(() => {
    void Promise.all([footprint(speechPid.split("\n")[0]), footprint(helperPid), footprint(server.pid)]).then(
      ([speech, helping, serving]) =>
        memory.push({ at: (Date.now() - zero) / 1000, speech, helper: helping, server: serving }),
    )
  }, 5_000)
  const ended = Promise.withResolvers<void>()
  const watching = setInterval(() => {
    if (seen.some((event) => event.type === "state")) ended.resolve()
  }, 100)
  await Promise.race([ended.promise, Bun.sleep(LOCAL_LIMIT * 1000)])
  clearInterval(watching)
  clearInterval(heartbeat)
  clearInterval(measuring)
  const closed = seen.find((event) => event.type === "state")
  check(closed?.data.code === "voice", "the call ended by voice", String(closed?.data.message ?? "it did not end"))
  await eventually("the process to end", async () => ((await speechProcesses()) ? undefined : true), 10).catch(
    () => undefined,
  )
  check(!(await speechProcesses()), "the text-to-speech process has exited")
  await voice.stop({ callID: call.callID }, { location }).catch(() => undefined)
  await helper.close()
  await Bun.sleep(1_000)

  const seconds = (at: number) => (at - zero) / 1000
  const when = (entry: Logged) => seconds(Date.parse(entry.at))
  const logs = path.join(state, "opencode-sayso", "calls")
  const log = readdirSync(logs)
    .filter((name) => name.includes(call.callID))
    .flatMap((name) => readFileSync(path.join(logs, name), "utf8").split("\n"))
    .filter(Boolean)
    .map((entry) => JSON.parse(entry) as Logged)
  writeFileSync(path.join(out, "call.jsonl"), log.map((entry) => JSON.stringify(entry)).join("\n"))
  /** Where the speaker sounded, in seconds: a quiet of 0.6 s or more parts two stretches. */
  const levels = loudness(readWav(output))
  const sounds: { start: number; end: number }[] = []
  for (const [index, level] of levels.entries()) {
    if (level <= 200) continue
    const last = sounds.at(-1)
    if (last && index / 100 - last.end < 0.6) last.end = (index + 1) / 100
    else sounds.push({ start: index / 100, end: (index + 1) / 100 })
  }
  const users = (await messages(main)).filter((message) => message.type === "user")
  const sentEvents = drafts("sent")

  console.log("\n== taken down, stretch by stretch ==")
  const recognised = log.filter((entry) => entry.type === "asr")
  for (const entry of recognised)
    console.log(
      `  ${when(entry).toFixed(2)} s  ${String(entry.by)} in ${String(entry.milliseconds)} ms: ${String(entry.text).trim()}`,
    )
  for (const entry of log.filter((each) => each.type === "asr-failed"))
    console.log(`  ${when(entry).toFixed(2)} s  FAILED ${String(entry.detail)}`)
  note("recognizers", JSON.stringify(log.find((entry) => entry.type === "local" && entry.recognizers) ?? {}))
  note("detector", String(log.find((entry) => entry.type === "local" && entry.detector)?.detector))
  check(
    log.some((entry) => entry.type === "local" && entry.detector === "silero"),
    "speech is told from noise by the detector, inside the server",
  )
  check(recognised.length > 0 && recognised.every((entry) => entry.by === "Hex"), "every stretch was taken down by Hex")

  console.log("\n== the six sentences ==")
  const arrived = bare(users.map((user) => user.text ?? "").join(""))
  const verdicts = spoken
    .filter((part) => part.what === "sentence")
    .map((part, index, all) => {
      const times = arrived.split(bare(part.text)).length - 1
      const verdict = times === 1 ? "heard" : times > 1 ? `DOUBLED (${times} times)` : "LOST"
      const gap = index ? `${(part.start - all[index - 1].end).toFixed(2)} s after the last word` : "first"
      console.log(`  ${verdict.padEnd(8)} ${part.text}  (${gap})`)
      return verdict
    })
  check(
    verdicts.every((verdict) => verdict === "heard"),
    "each of the six sentences arrived once",
    verdicts.join(", "),
  )
  console.log(`  messages in the session: ${users.map((user) => `“${user.text ?? ""}”`).join("  ")}`)

  console.log("\n== last word to message ==")
  const delays: number[] = []
  for (const event of sentEvents) {
    const text = bare(String(event.data.text))
    const last = spoken.findLast((part) => text.includes(bare(part.text)) && part.end < seconds(event.at))
    if (!last) continue
    const sentBy = spoken.find((part) => part.what === "send" && part.start > last.end && part.end < seconds(event.at))
    delays.push(seconds(event.at) - last.end)
    console.log(
      `  ${(seconds(event.at) - last.end).toFixed(2)} s  ${String(event.data.text)}${sentBy ? `  (${(seconds(event.at) - sentBy.end).toFixed(2)} s after “发送”)` : ""}`,
    )
  }

  console.log("\n== a lone 发送 ==")
  const toSend = sentEvents.find((event) => bare(String(event.data.text)) === bare(the("to send").text))
  check(Boolean(toSend), "the sentence went as it was said, without the word that sent it")
  check(!arrived.includes("发送"), "and 发送 is in no message")
  if (toSend)
    check(
      seconds(toSend.at) < the("send").end + 2.2,
      "it went when 发送 was heard, not when the hold ran out",
      `${(seconds(toSend.at) - the("send").end).toFixed(2)} s after the word`,
    )

  console.log("\n== readings ==")
  const readings = log.filter((entry) => entry.type === "read")
  const ends = log.filter((entry) => entry.type === "read-end")
  const made = log.filter((entry) => entry.type === "tts")
  const loud = (from: number, to: number) => {
    const found: number[] = []
    for (
      let index = Math.max(0, Math.round(from * 100));
      index < Math.min(levels.length, Math.round(to * 100));
      index++
    )
      if (levels[index] > 200) found.push(index / 100)
    return found
  }
  const firsts: number[] = []
  let behind = 0
  for (const [index, reading] of readings.entries()) {
    const end = ends[index]
    const tts = made[index]
    // Its own sound: from when it was asked for to when it was over, and the helper's delay after that.
    const sounded = loud(when(reading) + 0.1, (end ? when(end) : when(reading) + 60) + 0.25)
    const passage = (event: Seen) => spokenPassage(String(event.data.text))
    const wrote = seen.findLast(
      (event) =>
        event.type === "session.text.ended" &&
        event.at <= Date.parse(reading.at) + 50 &&
        passage(event) !== undefined &&
        String(reading.text).includes(passage(event) ?? "\u0000"),
    )
    // An answer that had to wait for another to be read out is not a measure of the voice.
    const waited = wrote ? when(reading) - seconds(wrote.at) : 0
    const from = wrote && waited < 0.5 ? seconds(wrote.at) : when(reading)
    const first = sounded.length ? sounded[0] - from : undefined
    if (first !== undefined && reading.kind === "answer") firsts.push(first)
    const whole = end?.how === "heard" && tts && sounded.length > 0
    const span = sounded.length ? sounded.at(-1)! + 0.01 - sounded[0] : 0
    let quiet = 0
    for (const [at, moment] of sounded.entries()) if (at) quiet = Math.max(quiet, moment - sounded[at - 1] - 0.01)
    // A reading that was heard to its end sounded for as long as its sound is; longer, and it had gaps.
    const over = whole ? span - Number(tts.audio) / 1000 : 0
    if (over > 0.3 || (whole && quiet > 0.7)) behind++
    console.log(
      `  ${when(reading).toFixed(2)} s  ${String(reading.kind).padEnd(8)} ${String(end?.how ?? "?").padEnd(5)} first sound ${
        first === undefined
          ? "none"
          : `${first.toFixed(2)} s after ${wrote && waited < 0.5 ? "the passage was written" : "it was asked for"}`
      }${waited >= 0.5 ? ` (it waited ${waited.toFixed(1)} s for the reading before it)` : ""}; ${
        tts
          ? `${(Number(tts.audio) / 1000).toFixed(1)} s of sound made in ${(Number(tts.took) / 1000).toFixed(1)} s, the first after ${String(tts.first)} ms`
          : "no sound made"
      }${whole ? `; sounded for ${span.toFixed(1)} s, longest quiet in it ${quiet.toFixed(2)} s` : ""}  ${String(reading.text).slice(0, 36)}`,
    )
  }
  check(
    firsts.length > 0 && Math.max(...firsts) < 2,
    "every answer began to sound within 2 s",
    firsts.map((each) => each.toFixed(2)).join(", "),
  )
  check(
    made.every((entry) => entry.stopped || Number(entry.took) < Number(entry.audio)),
    "every text was made into sound faster than it plays",
  )
  check(behind === 0, "no reading that was heard to its end had a gap in it")

  console.log("\n== an interruption ==")
  const interruption = the("interruption")
  const cut = ends.find((entry) => entry.how === "cut" && Math.abs(when(entry) - interruption.start) < 2)
  check(Boolean(cut), "the reading stopped when the user spoke over it")
  const stopped = sounds.findLast((each) => each.start < interruption.start && each.end > interruption.start - 0.5)
  if (stopped)
    check(
      stopped.end - interruption.start < 0.8,
      "its sound ended within 0.8 s of their first word",
      `${(stopped.end - interruption.start).toFixed(2)} s`,
    )
  else check(false, "a reading was sounding when they spoke")
  check(
    sentEvents.some((event) => bare(String(event.data.text)) === bare(interruption.text)),
    "what they said over it went to the session whole",
  )
  check(!log.some((entry) => entry.type === "local" && entry.echo), "nothing was left out as the call's own voice")

  console.log("\n== a permission question ==")
  const question = readings.find((entry) => entry.kind === "question")
  const questionEnd = question ? ends[readings.indexOf(question)] : undefined
  check(Boolean(question), "the request was put as a question", String(question?.text ?? ""))
  check(questionEnd?.how === "heard", "it was heard to its end before the answer", String(questionEnd?.how))
  if (questionEnd)
    check(when(questionEnd) < the("allow").start, "the answer was said after it", `${when(questionEnd).toFixed(2)} s`)
  check(
    log.some((entry) => entry.type === "permission" && entry.decision === "once"),
    "允许 allowed it once",
  )
  check(!arrived.includes("允许"), "and was not sent as a message")
  check(
    readdirSync(here).some((name) => name.toLowerCase() === "hello.txt"),
    "the session went on and wrote the file",
  )

  console.log("\n== memory ==")
  const peak = (key: "speech" | "helper" | "server") => Math.max(0, ...memory.map((sample) => sample[key] ?? 0))
  console.log(
    `  text-to-speech ${peak("speech").toFixed(0)} MB at most, audio helper ${peak("helper").toFixed(0)} MB, server ${peak("server").toFixed(0)} MB (${memory.length} samples)`,
  )
  writeFileSync(path.join(out, "memory.json"), JSON.stringify(memory, null, 1))

  console.log("\n== nothing left behind ==")
  const hexAfter = (await Bun.$`pgrep -x hex`.nothrow().quiet().text()).trim()
  check(
    hexAfter === hexBefore,
    "no Hex process more than before the call",
    `${hexBefore.replaceAll("\n", " ")} → ${hexAfter.replaceAll("\n", " ")}`,
  )
  const scraps = readdirSync(os.tmpdir()).filter((name) => name.startsWith("opencode-sayso-hex-"))
  check(scraps.length === 0, "no recording of what was said is left in the temporary folder", scraps.join(" "))
  writeFileSync(
    path.join(out, "summary.json"),
    JSON.stringify(
      {
        setUp,
        sentences: verdicts,
        lastWordToMessage: delays,
        writtenToFirstSound: firsts,
        made: made.map(({ first, audio, took, stopped: cutShort }) => ({ first, audio, took, stopped: cutShort })),
        memory: { speech: peak("speech"), helper: peak("helper"), server: peak("server") },
      },
      null,
      2,
    ),
  )
  console.log(`\nreply   ${output}`)
  console.log(`log     ${path.join(out, "call.jsonl")}`)
}

try {
  // The server loads the plugin when the project is first used.
  const status = await eventually("the plugin", () => voice.status({}, { location }).catch(() => undefined), 30).catch(
    () => undefined,
  )
  if (!status) throw new Error(`The server did not load the plugin; see ${serverLog}`)
  check(status.signedIn, "the plugin is loaded and has an xAI key")
  if (status.signedIn) await (values.local ? localCall() : values.live || values.rehearse ? live() : standIn())
  if (status.signedIn && standingIn) await breaksOff()
} catch (error) {
  check(false, "the run completed", error instanceof Error ? error.message : JSON.stringify(error))
} finally {
  abort.abort()
  const status = await voice.status({}, { location }).catch(() => undefined)
  check(status?.callID === undefined, "the server has no active call")
  await Promise.all(sessions.map((sessionID) => client.session.remove({ sessionID }).catch(() => undefined)))
  server.kill()
  await server.exited
  grok?.stop()
  console.log("\n== cleanup ==")
  const helpers = (await Bun.$`pgrep -f ${findHelper()}`.nothrow().quiet().text()).trim()
  check(!helpers, "no audio helper process is left", helpers.replaceAll("\n", " "))
  check(!(await listening(port)), "the test server is stopped")
  writeFileSync(path.join(out, "events.json"), JSON.stringify(seen, null, 1))
  if (!values.keep) rmSync(scratch, { recursive: true, force: true })
}

console.log(`\nout     ${out}`)
console.log(failures.length ? `FAILED: ${failures.join("; ")}` : "all checks passed")
process.exit(failures.length ? 1 : 0)

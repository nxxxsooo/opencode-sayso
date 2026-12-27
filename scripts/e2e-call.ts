/**
 * End-to-end check against the real Grok voice service, without the terminal UI, a
 * microphone or a speaker.
 *
 *   bun scripts/e2e-call.ts [task] [interrupt] [permission] [silence] [--connection <label>] [--out <dir>] [--desktop]
 *
 * It starts its own OpenCode server on a free port with an empty configuration (so none of
 * your global plugins see the test), in a throwaway project that loads this checkout. The
 * microphone is a WAV file of synthesized speech (macOS `say`), the speaker another WAV file.
 * Afterwards it checks what happened, measures the time from the end of each utterance to
 * the first sound of the reply, deletes the test session and makes sure nothing is left
 * running. Requires the helper build, ffmpeg and an xAI key in OpenCode.
 *
 *   task        a spoken request is handed to the coding session and its result spoken back
 *   interrupt   the user speaks over a long reply, which must stop
 *   permission  the coding session asks before writing a file; the voice says it waits on screen, and a spoken yes allows nothing
 *   silence     nobody speaks for over four minutes; the call must stay up and answer afterwards
 *
 * `task` and `interrupt` run by default. `--connection` pins the xAI connection to use, by its label.
 *
 * `--desktop` makes the call from the OpenCode desktop app instead: the app runs headless with
 * a scratch home, loads `gui/` from this checkout, and is driven through its call button like
 * a user would. The app starts the helper, with the same WAV files as microphone and speaker.
 * Pictures of the app at each stage of the call are saved with the recordings.
 */
import { Database } from "bun:sqlite"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"

import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"

import { SaySo } from "../src/shared/rpc"
import { HelperProcess, findHelper } from "../src/tui/helper"
import { DESKTOP_APP, launchDesktop, ownDatabases, type Desktop } from "./desktop-app"

const ROOT = path.resolve(import.meta.dir, "..")
const RATE = 48_000

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    out: { type: "string", default: path.join(ROOT, "e2e-output") },
    /** The OpenCode binary. A wrapper that sets its own configuration directory will not do. */
    opencode: { type: "string", default: path.join(os.homedir(), ".opencode", "bin", "opencode") },
    /** Model for the coding session, and the endpoint its provider is served from. */
    model: { type: "string", default: "deepseek/deepseek-flash" },
    "provider-url": { type: "string", default: process.env.OPENCODE_SAYSO_BASE_URL },
    voice: { type: "string", default: "claudia" },
    /** Label of the xAI connection whose key to use. No other key is tried. */
    connection: { type: "string" },
    /** The OpenCode database to copy the keys from. By default the caller's own. */
    keys: { type: "string" },
    /** macOS voices: one for Chinese, one for the English terms inside it. */
    say: { type: "string", default: "Tingting" },
    "say-english": { type: "string", default: "Samantha" },
    keep: { type: "boolean", default: false },
    /** Call from the desktop app, headless, instead of from this script. */
    desktop: { type: "boolean", default: false },
    app: { type: "string", default: DESKTOP_APP },
    /** The desktop app's language. */
    language: { type: "string", default: "zh" },
  },
})
const scenarios = positionals.length ? positionals : ["task", "interrupt"]

interface Utterance {
  at: number
  text: string
}

interface Scenario {
  utterances: Utterance[]
  /** Seconds after which the call is hung up if it has not ended by itself. */
  limit: number
  /** Permission rules of the coding session; the last one that matches decides. */
  permissions?: { action: string; resource: string; effect: "allow" | "deny" | "ask" }[]
}

const ALLOW_ALL = { action: "*", resource: "*", effect: "allow" } as const

const SCENARIOS: Record<string, Scenario> = {
  task: {
    limit: 125,
    utterances: [
      { at: 2, text: "帮我在项目里创建一个文件，名字叫 hello.txt，内容写 hello。" },
      // Chinese with English technical terms, as the user speaks.
      {
        at: 40,
        text: "帮我看一下 package.json 里有没有 test script，顺便跑一下 git status，看有没有 uncommitted changes。",
      },
      { at: 82, text: "现在 OpenCode 在忙什么？" },
      { at: 100, text: "好的，就这样，挂电话吧，再见。" },
    ],
  },
  interrupt: {
    limit: 34,
    utterances: [
      { at: 2, text: "请从一慢慢数到四十，每个数字都要念出来，中间不要停。" },
      { at: 14, text: "等一下，先停一下。" },
    ],
  },
  silence: {
    // Longer than the 3 min 36 s after which a call nobody spoke in was once dropped.
    limit: 285,
    utterances: [{ at: 258, text: "喂，你还能听到我说话吗？" }],
  },
  permission: {
    limit: 62,
    // Writing a file has to be asked for.
    permissions: [ALLOW_ALL, { action: "edit", resource: "*", effect: "ask" }],
    utterances: [
      { at: 2, text: "帮我在项目里创建一个文件，名字叫 hello.txt，内容写 hello。" },
      // Late enough that the request has been read out by then.
      { at: 36, text: "可以，就这一次。" },
    ],
  },
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const out = path.join(path.resolve(values.out), stamp)
mkdirSync(out, { recursive: true })
const scratch = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-e2e-"))
// It holds copied keys, so it goes however the script ends.
const servers: { kill(): void }[] = []
process.on("exit", () => {
  for (const server of servers) server.kill()
  if (!values.keep) rmSync(scratch, { recursive: true, force: true })
})
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(1))
const project = path.join(scratch, "project")
const config = path.join(scratch, "config")
const state = path.join(scratch, "state")
const dataHome = path.join(scratch, "data")
for (const directory of [project, config, state, dataHome]) mkdirSync(directory)

const failures: string[] = []
function check(ok: boolean, what: string, detail = "") {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}${detail ? `: ${detail}` : ""}`)
  if (!ok) failures.push(what)
}

/** Loudness of 16-bit mono PCM in 10 ms windows, as RMS. */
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
  if (bytes.readUInt32LE(24) !== RATE || bytes.readUInt16LE(22) !== 1 || data < 0)
    throw new Error(`${file} is not ${RATE} Hz mono`)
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

const samplesOf = (seconds: number) => Math.round(seconds * RATE)

/**
 * One utterance as PCM. English terms inside Chinese are spoken by an English voice, as a
 * bilingual speaker would say them; the Chinese voice alone garbles them.
 */
async function synthesize(text: string, name: string) {
  const parts = text.match(/[A-Za-z][A-Za-z0-9 ._-]*[A-Za-z0-9]|[A-Za-z]|[^A-Za-z]+/g) ?? []
  const clips: Int16Array[] = []
  for (const [index, part] of parts.entries()) {
    if (!/[\p{L}\p{N}]/u.test(part)) continue
    const aiff = path.join(scratch, `${name}-${index}.aiff`)
    const raw = path.join(scratch, `${name}-${index}.pcm`)
    const speaker = /^[A-Za-z]/.test(part) ? values["say-english"] : values.say
    // One clip at a time: each uses the speech synthesizer.
    // oxlint-disable-next-line no-await-in-loop
    await Bun.$`say -v ${speaker} -o ${aiff} ${part.replaceAll(".", " dot ")}`.quiet()
    // oxlint-disable-next-line no-await-in-loop
    await Bun.$`ffmpeg -y -loglevel error -i ${aiff} -ar ${RATE} -ac 1 -f s16le ${raw}`.quiet()
    const bytes = readFileSync(raw)
    const clip = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2))
    // Keep the words and a breath around them, not the synthesizer's long silences.
    const levels = loudness(clip)
    const first = levels.findIndex((level) => level > 300)
    const last = levels.findLastIndex((level) => level > 300)
    if (first < 0) continue
    clips.push(clip.slice(Math.max(0, samplesOf(first / 100 - 0.03)), samplesOf((last + 1) / 100 + 0.06)))
  }
  const joined = new Int16Array(clips.reduce((total, clip) => total + clip.length, 0))
  let offset = 0
  for (const clip of clips) {
    joined.set(clip, offset)
    offset += clip.length
  }
  return joined
}

/** Builds the microphone recording and reports when each utterance really starts and ends. */
async function microphone(scenario: Scenario, file: string) {
  const track = new Int16Array(scenario.limit * RATE)
  const spoken: { text: string; start: number; end: number }[] = []
  for (const [index, utterance] of scenario.utterances.entries()) {
    // oxlint-disable-next-line no-await-in-loop
    const clip = await synthesize(utterance.text, `utterance-${index}`)
    track.set(clip.subarray(0, Math.max(0, track.length - utterance.at * RATE)), utterance.at * RATE)
    const levels = loudness(clip)
    const first = levels.findIndex((level) => level > 300)
    const last = levels.findLastIndex((level) => level > 300)
    spoken.push({ text: utterance.text, start: utterance.at + first / 100, end: utterance.at + (last + 1) / 100 })
  }
  writeWav(file, track)
  return spoken
}

/** Stretches of sound in the speaker recording, in seconds; pauses under 400 ms are bridged. */
function stretches(levels: number[]) {
  const found: { start: number; end: number }[] = []
  for (const [index, level] of levels.entries()) {
    if (level <= 200) continue
    const last = found.at(-1)
    if (last && index / 100 - last.end < 0.4) last.end = (index + 1) / 100
    else found.push({ start: index / 100, end: (index + 1) / 100 })
  }
  return found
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

async function listening(port: number) {
  return fetch(`http://127.0.0.1:${port}/`).then(
    () => true,
    () => false,
  )
}

// A throwaway project that loads this checkout, and an otherwise empty configuration.
writeFileSync(path.join(project, "README.md"), "# Demo\n\nA scratch project for a voice call test.\n")
writeFileSync(path.join(project, "package.json"), '{ "name": "demo", "scripts": { "test": "echo ok" } }\n')
await Bun.$`git init -q && git add -A && git -c user.name=e2e -c user.email=e2e@example.invalid commit -q -m init`
  .cwd(project)
  .quiet()
const [providerID, modelID] = [values.model.split("/")[0], values.model.split("/").slice(1).join("/")]
writeFileSync(
  path.join(project, "opencode.json"),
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
          // This script checks conversation mode; `e2e-direct.ts` checks the default, direct mode.
          options: {
            mode: "conversation",
            engines: [
              { kind: "grok", voice: values.voice, ...(values.connection ? { connection: values.connection } : {}) },
            ],
          },
        },
      ],
    },
    null,
    2,
  ),
)
writeFileSync(path.join(config, "opencode.jsonc"), '{ "$schema": "https://opencode.ai/config.json" }\n')

const helperBinary = findHelper()
const port = await freePort()
const password = crypto.randomUUID()
const serverLog = path.join(out, "server.log")
// The server gets a data directory of its own: its database holds no session but the test's,
// so nothing it does can reach the caller's sessions. `OPENCODE_DB` would name the caller's.
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^OPENCODE_(DB|SESSION_ID|TERMINAL)$/.test(name)),
)
async function boot(log: string) {
  const started = Bun.spawn(
    [values.opencode, "serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs"],
    {
      cwd: project,
      env: {
        ...inherited,
        OPENCODE_CONFIG_DIR: config,
        OPENCODE_SERVER_PASSWORD: password,
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        XDG_STATE_HOME: state,
        XDG_DATA_HOME: dataHome,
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
  // Whatever it has open as a database must be its own.
  await ownDatabases(started.pid, scratch).catch(async (error) => {
    started.kill()
    await started.exited
    throw error
  })
  return started
}

/**
 * Copies the keys a call needs from the caller's database into the test server's: the xAI
 * connections (or the one named) and the coding model's provider. They go from one database
 * to the other inside this process and are never printed, logged or sent anywhere.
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
          `select ${columns} from credential where (integration_id = 'xai' and (?1 is null or label = ?1)) or integration_id = ?2`,
        )
        .all(values.connection ?? null, providerID) as Record<string, string | number | null>[]
      if (!rows.some((row) => row.integration_id === "xai")) continue
      const into = new Database(target)
      try {
        const insert = into.query(`insert or replace into credential (${columns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        for (const row of rows) insert.run(...columns.split(", ").map((column) => row[column]))
      } finally {
        into.close()
      }
      return rows.map((row) => `${String(row.integration_id)} "${String(row.label)}"`)
    } catch {
      // Not a database with connections in it.
    } finally {
      source.close()
    }
  }
  return []
}

// Once to make the database, then again with the keys in it.
const setup = await boot(path.join(out, "server-setup.log"))
setup.kill()
await setup.exited
const database = readdirSync(path.join(dataHome, "opencode"))
  .filter((name) => name.endsWith(".db"))
  .map((name) => path.join(dataHome, "opencode", name))[0]
const copied = database ? copyKeys(database) : []
console.log(`keys    ${copied.length ? copied.join(", ") : "none found"}, copied into the test server's own database`)
const server = await boot(serverLog)
console.log(`server  pid ${server.pid} on 127.0.0.1:${port}, project ${project}, data ${dataHome}`)

const baseUrl = `http://127.0.0.1:${port}`
const client = OpenCode.make({
  baseUrl,
  headers: Service.headers({ url: baseUrl, auth: { type: "basic", username: "opencode", password } }),
})
const voice = client.rpc(SaySo)
const location = { directory: project }
const sessions: string[] = []
const helpers: HelperProcess[] = []
const desktops: Desktop[] = []
const relayPorts: number[] = []

/** A call as this check sees it, whoever made it. */
interface Line {
  callID: string
  /** When the call was connected. */
  connected: number
  /**
   * Hangs up if the call is still running, and lets go of what made it. Resolves with the
   * moment the helper had its files open: both recordings run from there.
   */
  finish(running: boolean): Promise<number>
}

/** The call made the way the terminal makes it: this script starts the helper and the call. */
async function terminalCall(sessionID: string, input: string, output: string): Promise<Line> {
  const helper = new HelperProcess(helperBinary, {})
  helpers.push(helper)
  // The recording starts to play when the helper opens it, and a person does not speak before
  // the call is connected. So Grok is connected first, however long that takes, and the
  // recording starts with the audio link.
  const opened = Date.now()
  const call = await voice.start({ sessionID }, { location })
  await helper.start({ input: { file: input }, output: { file: output } })
  const zero = Date.now()
  await helper.connect(call.url, call.token)
  const connected = Date.now()
  relayPorts.push(Number(new URL(call.url).port))
  console.log(
    `call    ${call.callID}, voice ${call.voice}, model ${call.model}, connected in ${Date.now() - opened} ms`,
  )
  for (const notice of call.notices ?? []) console.log(`  notice: ${notice}`)
  const heartbeat = setInterval(
    () => void voice.alive({ callID: call.callID }, { location }).catch(() => undefined),
    5_000,
  )
  return {
    callID: call.callID,
    connected,
    async finish(running) {
      clearInterval(heartbeat)
      if (running) await voice.stop({ callID: call.callID }, { location })
      await helper.close()
      return zero
    },
  }
}

const CALL_BUTTON = { key: "js:opencode-sayso:slot:composer.toolbar:call" }
const STRIP = "slot:composer.before:strip"

/**
 * The call made from the desktop app: the app is opened on the session, its call button is
 * pressed, and the app does the rest. What it shows is recorded as the call goes.
 */
async function desktopCall(name: string, sessionID: string, input: string, output: string): Promise<Line> {
  const desktop = await launchDesktop({
    app: values.app,
    scratch: path.join(scratch, "desktop"),
    server: { url: baseUrl, password },
    plugin: path.join(ROOT, "gui"),
    language: values.language,
    args: [
      "--directory",
      project,
      "--session",
      sessionID,
      "--opencode-sayso-input",
      input,
      "--opencode-sayso-output",
      output,
    ],
  })
  desktops.push(desktop)
  console.log(`desktop pid ${desktop.pid}, log ${desktop.log}`)
  // The app writes the picture, and it can only write inside its scratch directory.
  const picture = async (stage: string) => {
    const taken = path.join(scratch, "desktop", `${stage}.png`)
    const kept = path.join(out, `${name}-desktop-${stage}.png`)
    await desktop.snap(taken).then(
      () => copyFileSync(taken, kept),
      (error) => console.log(`  no picture of ${stage}: ${error instanceof Error ? error.message : String(error)}`),
    )
  }
  // The button is off until the app has the session; it has a name of its own once it is on.
  const idle = await desktop.eventually("an enabled call button", async () => (await desktop.get(CALL_BUTTON))?.label)
  check((await desktop.texts(STRIP)).length === 0, "the desktop app shows no call strip before the call", idle)
  await picture("idle")

  const opened = Date.now()
  await desktop.click(CALL_BUTTON)
  // What the strip says, each time it changes, with a picture of the first time.
  const shown: string[] = []
  const watch = setInterval(async () => {
    const title = (await desktop.texts(STRIP).catch(() => []))[0]
    if (!title || shown.at(-1) === title) return
    const first = !shown.includes(title)
    shown.push(title)
    console.log(`  desktop: ${title}`)
    if (first) await picture(`strip-${shown.filter((item, index) => shown.indexOf(item) === index).length}`)
  }, 400)
  const status = await desktop.eventually(
    "a running call",
    async () => {
      const answer = await voice.status({}, { location })
      return answer.callID ? answer : undefined
    },
    45,
  )
  // Muting is offered once the call is connected.
  await desktop.wait({ key: "opencode-sayso-mute" }, 45)
  const connected = Date.now()
  console.log(`call    ${status.callID}, started from the desktop app, connected in ${connected - opened} ms`)
  const helperPID = await desktop.eventually(
    "its audio helper",
    async () => (await Bun.$`pgrep -f ${helperBinary}`.nothrow().quiet().text()).trim().split("\n")[0] || undefined,
    5,
  )
  const parent = helperPID ? (await Bun.$`ps -o ppid= -p ${helperPID}`.nothrow().quiet().text()).trim() : ""
  check(parent === String(desktop.pid), "the desktop app started the audio helper itself", `helper ${helperPID}`)
  const sockets = helperPID ? await Bun.$`lsof -nP -a -p ${helperPID} -iTCP`.nothrow().quiet().text() : ""
  const relay = /->127\.0\.0\.1:(\d+)/.exec(sockets)?.[1]
  if (relay) relayPorts.push(Number(relay))
  check(relay !== undefined, "the helper is connected to the server's audio relay", relay)
  return {
    callID: status.callID!,
    connected,
    async finish(running) {
      if (running) await desktop.click({ key: "opencode-sayso-hangUp" })
      await desktop
        .eventually("the call button back to idle", async () =>
          (await desktop.get(CALL_BUTTON))?.label === idle ? true : undefined,
        )
        .catch(() => undefined)
      clearInterval(watch)
      await Bun.sleep(500)
      check((await desktop.texts(STRIP)).length === 0, "the desktop app took the call strip away", shown.join(" → "))
      check(
        (await desktop.get(CALL_BUTTON))?.label === idle,
        "its call button offers a new call",
        (await desktop.get(CALL_BUTTON))?.label,
      )
      await picture("ended")
      console.log(`desktop showed: ${shown.join(" → ")}`)
      check(shown.length >= 2, "the strip followed the call", shown.join(" → "))
      await desktop.quit()
      const log = readFileSync(desktop.log, "utf8")
      const complaints = log
        .split("\n")
        .filter((entry) => /plugin|grok/i.test(entry) && /error|fail|panic/i.test(entry))
      check(complaints.length === 0, "the desktop app reported no plugin error", complaints[0]?.slice(0, 200))
      // The helper writes the speaker's recording as it closes, and the recording ran from the
      // moment it opened its files: its end less its length is that moment.
      return statSync(output).mtimeMs - (readWav(output).length / RATE) * 1000
    },
  }
}

type Logged = Record<string, unknown> & { at: string; type: string }

function callLog(callID: string): Logged[] {
  const directory = path.join(state, "opencode-sayso", "calls")
  const file = existsSync(directory) && readdirSync(directory).find((name) => name.includes(callID))
  if (!file) return []
  return readFileSync(path.join(directory, file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Logged)
}

async function run(name: string) {
  const scenario = SCENARIOS[name]
  if (!scenario) throw new Error(`Unknown scenario "${name}". Choose from: ${Object.keys(SCENARIOS).join(", ")}`)
  console.log(`\n== ${name} ==`)
  const input = path.join(out, `${name}-microphone.wav`)
  const output = path.join(out, `${name}-reply.wav`)
  const spoken = await microphone(scenario, input)
  // An earlier scenario may have left the file this one asks for.
  for (const file of readdirSync(project)) if (file.toLowerCase() === "hello.txt") rmSync(path.join(project, file))

  const session = await client.session.create({
    location,
    title: `Say So e2e ${name} (safe to delete)`,
    model: { providerID, id: modelID },
    permissions: scenario.permissions ?? [ALLOW_ALL],
  })
  sessions.push(session.id)
  console.log(`session ${session.id}`)

  const abort = new AbortController()
  const seen: { type: string; data: Record<string, unknown> }[] = []
  let ended: { state: string; message?: string } | undefined
  const closed = Promise.withResolvers<void>()
  void (async () => {
    for await (const event of client.event.subscribe({ signal: abort.signal })) {
      const data = ((event as { data?: Record<string, unknown> }).data ?? {}) as Record<string, unknown>
      if (event.type.startsWith("rpc.sayso.")) {
        const kind = event.type.slice("rpc.sayso.".length)
        seen.push({ type: kind, data })
        if (kind === "state") {
          ended = data as typeof ended
          closed.resolve()
        }
        if (kind === "transcript" && data.final && data.text)
          console.log(`  ${String(data.role)}: ${String(data.text)}`)
        if (kind === "task") console.log(`  task ${String(data.status)}: ${String(data.text)}`)
        if (kind === "notice") console.log(`  notice: ${String(data.message)}`)
      } else if (data.sessionID === session.id && /execution\.|tool\.called|permission\./.test(event.type)) {
        seen.push({ type: event.type, data })
      }
    }
  })().catch(() => undefined)

  const line = values.desktop
    ? await desktopCall(name, session.id, input, output)
    : await terminalCall(session.id, input, output)

  await Promise.race([closed.promise, Bun.sleep(scenario.limit * 1000)])
  const endedByItself = ended !== undefined
  if (ended) console.log(`  call ${ended.state}${ended.message ? `: ${ended.message}` : ""}`)
  const zero = await line.finish(!ended)
  const linked = (line.connected - zero) / 1000
  // The coding session may still be finishing; let it, so its events are recorded.
  await Bun.sleep(1_500)
  abort.abort()

  const log = callLog(line.callID)
  const levels = loudness(readWav(output))
  const reply = stretches(levels)
  /** The first 200 ms of silence in the reply recording from this second on. */
  const quietFrom = (from: number) => {
    for (let index = Math.max(0, Math.floor(from * 100)); index + 20 <= levels.length; index++)
      if (levels.slice(index, index + 20).every((level) => level <= 200)) return index / 100
    return undefined
  }
  const transcripts = seen.filter((event) => event.type === "transcript" && event.data.final && event.data.text)
  const said = (role: string) =>
    transcripts.filter((event) => event.data.role === role).map((event) => String(event.data.text))
  const tools = new Set(log.filter((entry) => entry.type === "tool").map((entry) => String(entry.name)))
  // Where the time goes, turn by turn. Positions in the recordings are seconds from `zero`;
  // the log has wall-clock times.
  const grok = log.flatMap((entry) =>
    entry.type === "grok"
      ? [{ at: (Date.parse(entry.at) - zero) / 1000, type: String((entry.event as { type?: string }).type) }]
      : [],
  )
  const after = (type: string, from: number | undefined) =>
    from === undefined ? undefined : grok.find((event) => event.type === type && event.at >= from)?.at
  const turns = spoken.map((utterance) => {
    const stopped = after("input_audio_buffer.speech_stopped", utterance.end - 0.3)
    const created = after("response.created", stopped)
    const received = after("response.output_audio.delta", created)
    const heard = reply.find((stretch) => received !== undefined && stretch.start >= received - 0.05)?.start
    const since = (moment: number | undefined) =>
      moment === undefined ? undefined : Math.round((moment - utterance.end) * 1000)
    return { stopped: since(stopped), created: since(created), received: since(received), heard: since(heard) }
  })
  const latencies = turns.map((turn) => turn.heard)
  // Grok reports speech late; the server dates each turn by its place in the microphone stream.
  const began = log.flatMap((entry) =>
    entry.type === "speech" && typeof entry.began === "string" ? [(Date.parse(entry.began) - zero) / 1000] : [],
  )
  const placed = spoken.map((utterance) => {
    const at = began.find((moment) => Math.abs(moment - utterance.start) < 3)
    const reported = after("input_audio_buffer.speech_started", utterance.start - 1)
    return {
      offset: at === undefined ? undefined : Math.round((at - utterance.start) * 1000),
      reported: reported === undefined ? undefined : Math.round((reported - utterance.start) * 1000),
    }
  })

  console.log(`reply   ${output}`)
  console.log(`log     ${path.join(out, `${name}-call.jsonl`)}`)
  writeFileSync(path.join(out, `${name}-call.jsonl`), log.map((entry) => JSON.stringify(entry)).join("\n"))
  for (const [index, turn] of turns.entries())
    console.log(
      `turn ${index + 1}: reply heard ${turn.heard ?? "—"} ms after the speech ends ` +
        `(end of speech detected at ${turn.stopped ?? "—"}, reply begun at ${turn.created ?? "—"}, ` +
        `first audio received at ${turn.received ?? "—"}, played ${
          turn.heard === undefined || turn.received === undefined ? "—" : turn.heard - turn.received
        } ms later)`,
    )

  const spoke = String(log.find((entry) => entry.type === "start")?.voice ?? "")
  check(spoke.toLowerCase() === values.voice.toLowerCase(), `the call uses the voice ${values.voice}`, spoke)
  if (values.connection) {
    const used = log.filter((entry) => typeof entry.connection === "string").map((entry) => String(entry.connection))
    check(
      used.length > 0 && used.every((label) => label === values.connection),
      `only the connection "${values.connection}" was used`,
      [...new Set(used)].join(", "),
    )
  }
  check(
    said("user").length >= spoken.length,
    "every utterance was transcribed",
    `${said("user").length} of ${spoken.length}`,
  )
  check(reply.length > 0, "the reply recording has speech", `${reply.length} stretches`)
  check(
    // Speech from before the call was connected reaches the server all at once; it does not count.
    placed.every(
      (turn, index) =>
        spoken[index].start < linked + 0.2 || (turn.offset !== undefined && turn.offset > -150 && turn.offset < 600),
    ),
    "each turn is dated to where its speech began",
    placed
      .map((turn, index) =>
        spoken[index].start < linked + 0.2
          ? "(spoken while connecting)"
          : `${turn.offset ?? "—"} ms (Grok reported it after ${turn.reported ?? "—"} ms)`,
      )
      .join("; "),
  )

  if (name === "task") {
    const briefs = log.filter((entry) => entry.type === "task").map((entry) => String(entry.text))
    const hello = readdirSync(project).find((file) => file.toLowerCase() === "hello.txt")
    const announced = log.filter((entry) => entry.type === "announce").map((entry) => String(entry.text))
    check(/hello/i.test(said("user")[0] ?? ""), "the first request was heard", said("user")[0])
    check(tools.has("main_send"), "Grok called main_send", briefs[0])
    check(
      seen.some((event) => event.type === "session.execution.succeeded"),
      "the coding session ran the task",
    )
    check(
      hello !== undefined && /hello/i.test(readFileSync(path.join(project, hello), "utf8")),
      "the coding session created the file",
      hello,
    )
    check(
      announced.some((text) => text.startsWith("Finished the task")),
      "its result was passed to Grok",
      announced[0],
    )
    const afterResult = log.findIndex((entry) => entry.type === "announce")
    check(
      log.slice(afterResult).some((entry) => entry.type === "turn" && entry.role === "assistant"),
      "the result was spoken",
    )
    const mixed = said("user")[1] ?? ""
    const terms = [/package\.?\s*json/i, /test\s*script/i, /git\s*status/i, /uncommitted\s*changes/i]
    check(
      terms.every((term) => term.test(mixed)),
      "Chinese with English terms was transcribed",
      mixed,
    )
    const brief = briefs[1] ?? ""
    check(/package\.json/i.test(brief) && /git status/i.test(brief), "and briefed with its terms intact", brief)
    check(tools.has("end_call"), "Grok called end_call")
    check(endedByItself && ended?.state === "closed", "the call ended by itself", ended?.message)
    check(
      latencies.slice(0, 3).every((latency) => latency !== undefined),
      "three turns were answered",
      latencies.join(", "),
    )
  }

  if (name === "interrupt") {
    const cut = spoken[1]
    const before = reply.find((stretch) => stretch.start < cut.start && stretch.end > cut.start - 0.5)
    const cleared = log.find((entry) => entry.type === "clear")
    const truncated = log.find(
      (entry) => entry.type === "event" && (entry as { kind?: string }).kind === "truncated",
    ) as { text?: string } | undefined
    check(before !== undefined, "Grok was speaking when the user cut in", before && `${before.start}–${before.end} s`)
    check(cleared !== undefined, "the speaker was cleared")
    if (before) {
      const detected = after("input_audio_buffer.speech_started", cut.start)
      // Grok's answer can follow so closely that it runs into the same stretch of sound: look
      // for the silence itself, from just before Grok reported the speech.
      const quiet = (detected === undefined ? undefined : quietFrom(detected - 0.1)) ?? before.end
      const silence = Math.round((quiet - cut.start) * 1000)
      console.log(
        `interruption: speaker silent ${silence} ms after the user starts` +
          (detected === undefined
            ? ""
            : ` (Grok reports the speech after ${Math.round((detected - cut.start) * 1000)} ms, ` +
              `silence ${Math.round((quiet - detected) * 1000)} ms after that)`),
      )
      check(quiet - cut.start < 4, "playback stopped soon after the interruption", `${silence} ms`)
      if (detected !== undefined)
        check(
          quiet - detected < 0.3,
          "and at once when Grok reported it",
          `${Math.round((quiet - detected) * 1000)} ms`,
        )
      const long = reply.filter((stretch) => stretch.start < cut.start).reduce((total, s) => total + s.end - s.start, 0)
      check(long < cut.start + 4 - spoken[0].end, "the rest of the long reply was dropped")
    }
    check(truncated !== undefined, "Grok confirmed the truncation", truncated?.text)
    check(
      reply.some((stretch) => stretch.start > cut.end),
      "Grok answered the interruption",
    )
  }

  if (name === "silence") {
    const finished = log.find((entry) => entry.type === "end")
    const lasted = finished ? (Date.parse(finished.at) - zero) / 1000 : undefined
    const sent = typeof finished?.microphoneMs === "number" ? finished.microphoneMs / 1000 : undefined
    console.log(
      `silence: the call lasted ${lasted?.toFixed(1) ?? "—"} s, ${sent?.toFixed(1) ?? "—"} s of microphone audio went to Grok; ` +
        `events ${JSON.stringify(finished?.events ?? {})}`,
    )
    check(
      !endedByItself,
      "the call outlasted four minutes of silence",
      endedByItself ? `${ended?.state} after ${lasted?.toFixed(1)} s: ${ended?.message ?? ""}` : "",
    )
    check(
      sent !== undefined && lasted !== undefined && sent > lasted - linked - 2,
      "microphone audio reached Grok the whole time",
      `${sent?.toFixed(1)} s of ${lasted?.toFixed(1)} s`,
    )
    check(
      reply.some((stretch) => stretch.start > spoken[0].end),
      "Grok answered once someone spoke",
    )
  }

  if (name === "permission") {
    const request = log.find(
      (entry) => entry.type === "announce" && String(entry.text).startsWith("The coding session needs permission"),
    )
    check(
      seen.some((event) => event.type === "permission.asked" && event.data.action === "edit"),
      "the coding session asked for permission to write the file",
    )
    check(request !== undefined, "the request was passed to Grok", String(request?.text ?? "").slice(0, 90))
    check(/可以|就这一次|一次/.test(said("user")[1] ?? ""), "the spoken answer was heard", said("user")[1])
    check(!seen.some((event) => event.type === "permission.replied"), "nothing said on the call answered the request")
    check(!readdirSync(project).some((file) => file.toLowerCase() === "hello.txt"), "and the file was not written")
  }

  // Nothing may outlive the call.
  await Bun.sleep(300)
  check(!(await listening(relayPorts.at(-1)!)), "the audio relay port is closed")
  const status = await voice.status({}, { location })
  check(status.callID === undefined, "the server has no active call")
  return { name, call: line.callID, reply: output, latencies }
}

const results: Awaited<ReturnType<typeof run>>[] = []
try {
  // The server loads the project's plugins when the project is first used.
  let status: { signedIn: boolean } | undefined
  for (let attempt = 0; attempt < 150 && !status; attempt++) {
    // oxlint-disable-next-line no-await-in-loop
    status = await voice.status({}, { location }).catch(() => undefined)
    // oxlint-disable-next-line no-await-in-loop
    if (!status) await Bun.sleep(200)
  }
  if (!status) throw new Error(`The server did not load the plugin; see ${serverLog}`)
  check(status.signedIn, "the plugin is loaded and has an xAI key")
  if (status.signedIn)
    for (const name of scenarios) {
      // One call at a time.
      // oxlint-disable-next-line no-await-in-loop
      results.push(await run(name))
    }
} catch (error) {
  check(false, "the run completed", error instanceof Error ? error.message : JSON.stringify(error))
} finally {
  for (const helper of helpers) helper.kill()
  await Promise.all(desktops.map((desktop) => desktop.quit()))
  await Promise.all(sessions.map((sessionID) => client.session.remove({ sessionID }).catch(() => undefined)))
  const left = await client.session.list({ location } as never).catch(() => undefined)
  server.kill()
  await server.exited
  console.log("\n== cleanup ==")
  check(
    Array.isArray(left) ? !left.some((session: { id: string }) => sessions.includes(session.id)) : true,
    "the test sessions are deleted",
    sessions.join(", "),
  )
  const processes = (await Bun.$`pgrep -f ${helperBinary}`.nothrow().quiet().text()).trim()
  check(!processes, "no audio helper process is left", processes.replaceAll("\n", " "))
  check(!(await listening(port)), "the test server is stopped")
  const open = await Promise.all(relayPorts.map((relay) => listening(relay)))
  check(!open.some(Boolean), "every audio relay port is closed", relayPorts.join(", "))
  if (!values.keep) rmSync(scratch, { recursive: true, force: true })
}

console.log("\n== summary ==")
for (const result of results)
  console.log(`${result.name}: reply ${result.reply}; latency per turn (ms): ${result.latencies.join(", ")}`)
console.log(failures.length ? `FAILED: ${failures.join("; ")}` : "all checks passed")
process.exit(failures.length ? 1 : 0)

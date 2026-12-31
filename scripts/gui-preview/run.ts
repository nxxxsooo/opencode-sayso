/**
 * Loads the preview plugin into the installed desktop app, headless and with a throwaway
 * profile on the app's own demo data, and writes one screenshot per state to `.screenshots/`.
 * Nothing it starts opens a window, reaches a server or touches the real profile.
 *
 *   bun scripts/gui-preview/run.ts
 */
/* oxlint-disable no-await-in-loop -- every step waits for the one before */
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const APP = process.env.OPENCODE_APP ?? "/Applications/OpenCode.app/Contents/MacOS/OpenCode"
const repo = join(import.meta.dir, "../..")
const shots = join(repo, ".screenshots")
const work = await mkdtemp(join(tmpdir(), "gv-"))
const plugin = join(work, "plugin")
const socket = join(work, "s")

await mkdir(plugin, { recursive: true })
await mkdir(shots, { recursive: true })
for (const folder of ["call", "ui", "locales", "icons"])
  await cp(join(repo, "gui", folder), join(plugin, folder), { recursive: true })
for (const file of ["replay.ts", "settings.ts", "voices.ts"]) await cp(join(repo, "gui", file), join(plugin, file))
for (const file of ["plugin.toml", "init.js"]) await cp(join(import.meta.dir, file), join(plugin, file))

const app = Bun.spawn(
  [APP, "--plugin-dir", plugin, "--plugin-index", "--realtime", "--inspect-socket", socket, "--size", "1200x800"],
  {
    env: {
      HOME: join(work, "home"),
      PATH: "/usr/bin:/bin",
      TMPDIR: tmpdir(),
      RUNE_DIRS_ROOT: join(work, "root"),
      OPENCODE_CONFIG_DIR: join(work, "home/config"),
      OPENCODE_NO_LOCAL_SERVER: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  },
)
const output = Promise.all([new Response(app.stdout).text(), new Response(app.stderr).text()])

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>): Promise<T> {
  for (let tries = 0; tries < 100; tries++) {
    const found = await probe()
    if (found !== undefined) return found
    await Bun.sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}

let buffer = ""
let answer: ((line: string) => void) | undefined
let seq = 0
let id = 0

try {
  await waitFor("the inspect socket", async () => ((await readdir(work)).includes("s") ? true : undefined))
  const connection = await Bun.connect({
    unix: socket,
    socket: {
      data(_socket, data) {
        buffer += data.toString()
        const end = buffer.indexOf("\n")
        if (end < 0) return
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        answer?.(line)
      },
    },
  })
  let pending = ""
  const flush = () => {
    pending = pending.slice(connection.write(pending))
  }
  async function rpc(method: string, params: object = {}) {
    const reply = new Promise<string>((resolve) => (answer = resolve))
    pending += `${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`
    flush()
    const parsed = JSON.parse(await reply)
    if (parsed.error) throw new Error(`${method}: ${parsed.error.message}`)
    return parsed.result
  }

  const ready = await waitFor("the preview plugin", async () => {
    const files = await readdir(join(work, "root"), { recursive: true }).catch(() => [])
    return files.find((file) => file.endsWith("opencode-sayso-preview/ready") || file.endsWith("/ready"))
  })
  const data = join(work, "root", ready, "..")

  async function send(command: { scenario?: string; open?: string }, settle = 700) {
    await Bun.write(join(data, "scenario.json"), JSON.stringify({ seq: ++seq, ...command }))
    await Bun.sleep(settle)
  }
  async function shot(name: string) {
    const path = join(shots, `${name}.png`)
    await rm(path, { force: true })
    await rpc("snap", { path })
    console.log(path)
  }
  async function act(key: string, action: string) {
    // A tree that changed between the two calls refuses the action: it is looked up again.
    const once = async () => rpc("action", { revision: (await rpc("find", { key })).revision, key, action })
    await once().catch(once)
    await Bun.sleep(500)
  }
  const key = async (name: string) => {
    await rpc("input", { event: { type: "key", name } })
    await Bun.sleep(150)
  }

  await send({ open: "session" }, 1500)
  // The app keeps its language in Settings; this profile starts in English.
  await send({ open: "settings" }, 1000)
  await act("settings-language-select-trigger", "expand")
  await key("ArrowDown")
  await key("Enter")
  await Bun.sleep(800)
  await key("Escape")
  await send({ open: "session" }, 1200)

  const states = [
    "idle",
    "unavailable",
    "connecting",
    "asking",
    "listening",
    "speaking",
    "muted",
    "noinput",
    "reconnecting",
    "error",
  ]
  for (const scheme of ["light", "dark"]) {
    await rpc("window.appearance", { scheme })
    for (const scenario of states) {
      await send({ scenario })
      await shot(`${scenario}-${scheme}`)
    }
    await send({ scenario: "speaking", open: "panel" }, 1200)
    await shot(`transcript-${scheme}`)
    await send({ scenario: "empty" })
    await shot(`transcript-empty-${scheme}`)
    await send({ open: "close-panel" })
  }

  // A reading that can be controlled: by the strip in a call, and under its answer with none on.
  const readings = ["reading-aloud", "reading-paused", "play-reading", "play-paused"]
  for (const scheme of ["light", "dark"]) {
    await rpc("window.appearance", { scheme })
    for (const scenario of readings) {
      await send({ scenario })
      await shot(`${scenario}-${scheme}`)
    }
  }

  await rpc("window.resize", { width: 420, height: 760 })
  for (const scenario of ["listening", "noinput", "error", ...readings]) {
    await send({ scenario })
    await shot(`narrow-${scenario}-dark`)
  }
  await send({ scenario: "listening" })
  await send({ open: "panel" }, 1200)
  await shot("narrow-transcript-dark")

  const audit = await rpc("a11y.audit")
  console.log("a11y", JSON.stringify(audit).slice(0, 1500))
  await rpc("quit").catch(() => undefined)
  connection.end()
} finally {
  const timer = setTimeout(() => app.kill(), 3000)
  await app.exited
  clearTimeout(timer)
  const [stdout, stderr] = await output
  const lines = `${stdout}\n${stderr}`.split("\n")
  const start = lines.findIndex((line) => line.includes("plugin: opencode-sayso-preview"))
  if (start >= 0) {
    const end = lines.findIndex((line, at) => at > start && line.includes("plugin index: plugin:"))
    console.log(lines.slice(start, end < 0 ? start + 20 : end).join("\n"))
  }
  console.log(lines.filter((line) => /error|warn|panic|grok/i.test(line)).join("\n"))
  await rm(work, { recursive: true, force: true })
}

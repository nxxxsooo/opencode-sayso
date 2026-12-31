/**
 * Pictures of the desktop app's call views, without a call: the installed app, headless, on a
 * server and a profile of its own, showing each canned state (`--opencode-sayso-demo`) in the dark
 * and the light theme.
 *
 *   bun scripts/desktop-shots.ts [--out <dir>] [--language zh] [--font <family>] [state ...]
 */
/* oxlint-disable no-await-in-loop -- one app at a time, one picture after the other */
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"

import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"

import { DEMOS, PAGE_DEMOS } from "../gui/demo"
import { DESKTOP_APP, launchDesktop, ownDatabases, type Desktop } from "./desktop-app"

const ROOT = path.resolve(import.meta.dir, "..")
const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    out: { type: "string", default: path.join(ROOT, "e2e-output", "desktop-shots") },
    opencode: { type: "string", default: path.join(os.homedir(), ".opencode", "bin", "opencode") },
    app: { type: "string", default: DESKTOP_APP },
    language: { type: "string", default: "zh" },
    /** An interface font, as the app's appearance setting names it. */
    font: { type: "string" },
  },
})

/** A picture: a canned state (none for no call), the window, and whether the transcript is opened. */
interface Shot {
  name: string
  demo?: string
  size?: string
  transcript?: boolean
  /** The strip's "More" menu is open. */
  menu?: boolean
  /** The voice whose card's menu is open. */
  more?: string
  /** What is pressed before the picture is taken. */
  press?: string
  /** A new session's page is on screen. */
  newPage?: boolean
}
const SHOTS: Shot[] = [
  { name: "idle" },
  { name: "new-page", demo: "direct", newPage: true },
  ...DEMOS.map((demo) => ({ name: demo, demo })),
  ...PAGE_DEMOS.map((demo) => ({
    name: demo,
    demo,
    ...(/^page-(mine|general|unreachable|edit-engine)/.test(demo) ? { size: "1100x1300" } : {}),
  })),
  { name: "page-menu", demo: "page-unreachable", size: "1100x1300", press: "opencode-sayso-engines-grok-more" },
  { name: "mine-menu", demo: "page-mine-on", size: "1100x1300", press: "opencode-sayso-mine-more" },
  { name: "narrow-mine-reading", demo: "page-mine-reading", size: "560x1800" },
  { name: "model-none", demo: "page-model-none", size: "1100x1300" },
  { name: "model-downloading", demo: "page-model-downloading", size: "1100x1300" },
  { name: "model-failed", demo: "page-model-failed", size: "1100x1300" },
  { name: "model-ready", demo: "page-model-ready", size: "1100x1300" },
  { name: "model-own", demo: "page-model-own", size: "1100x1300" },
  { name: "model-unsuitable", demo: "page-model-unsuitable", size: "1100x1300" },
  { name: "model-unsupported", demo: "page-model-unsupported", size: "1100x1300" },
  { name: "narrow-model-own", demo: "page-model-own", size: "560x1800" },
  { name: "narrow-general", demo: "page-unreachable", size: "560x1300" },
  { name: "narrow-page", demo: "page-speech", size: "700x800" },
  { name: "voices-menu", demo: "page-voices", more: "Aria" },
  { name: "narrow-voices", demo: "page-voices", size: "560x900" },
  { name: "narrow-voices-nomodel", demo: "page-voices-nomodel", size: "560x900" },
  { name: "transcript", demo: "listening", transcript: true },
  // Narrower than 768 points the side region is gone and the transcript is a view of its own.
  { name: "narrow", demo: "listening", size: "700x800" },
  { name: "more", demo: "direct", menu: true },
  { name: "narrow-direct", demo: "direct", size: "420x800" },
  { name: "narrow-reading", demo: "reading", size: "420x800" },
  { name: "narrow-direct-muted", demo: "direct-muted", size: "420x800" },
  { name: "narrow-more", demo: "direct", size: "420x800", menu: true },
  { name: "narrow-muted", demo: "muted", size: "420x800" },
  { name: "narrow-asking", demo: "asking", size: "420x800" },
  { name: "narrow-transcript", demo: "listening", size: "700x800", transcript: true },
  { name: "direct-transcript", demo: "direct", transcript: true },
  { name: "narrow-holding", demo: "holding", size: "700x800" },
  { name: "narrow-words", demo: "hearing", size: "420x800" },
  { name: "narrow-sending", demo: "holding", size: "420x800" },
  { name: "words", demo: "hearing" },
  { name: "narrow-local-note", demo: "local-note", size: "700x800" },
  { name: "narrow-voices-panel", demo: "voices", size: "420x800" },
  { name: "narrow-voices-grok", demo: "voices-grok", size: "420x800" },
  { name: "voices-own", demo: "voices-own" },
]
const wanted = positionals.length ? SHOTS.filter((shot) => positionals.includes(shot.name)) : SHOTS

const scratch = mkdtempSync(path.join(os.tmpdir(), "gv-shots-"))
const directory = (name: string) => {
  const made = path.join(scratch, name)
  mkdirSync(made, { recursive: true })
  return made
}
const project = directory("project")
writeFileSync(path.join(project, "README.md"), "# Demo\n")
mkdirSync(values.out, { recursive: true })

/**
 * A copy of the plugin that also has what a canned call cannot give: an interface that can stop a
 * reading and read again, and an answer to read. The plugin's own actions, where it has them, win.
 */
const plugin = directory("plugin")
cpSync(path.join(ROOT, "gui"), plugin, { recursive: true })
renameSync(path.join(plugin, "ui", "index.ts"), path.join(plugin, "ui", "views.ts"))
writeFileSync(
  path.join(plugin, "ui", "index.ts"),
  `import { createViews as views } from "./views"

const NEW_PAGE = ""
const Timeline = { Turns: () => [{ role: "assistant", messageId: "demo", text: "🔊 demo" }] }

let opened = false
export const createViews = (ctx, source, actions) => {
  if (NEW_PAGE && !opened) {
    opened = true
    setTimeout(() => ctx.GetService("Tabs").Open({ server: "local", directory: NEW_PAGE }), 1500)
  }
  // A real call is told what it is on; the canned one is not.
  const using = { engine: ctx.GetService("I18n").T("page.name.local"), voice: "Aria" }
  const state = () => {
    const call = source.state()
    return call.using ? call : { ...call, using }
  }
  return views(
    {
      GetService: (name) => (name === "Timeline" ? Timeline : ctx.GetService(name)),
      CreateSignal: () => ctx.CreateSignal(),
      AddPopover: (spec) => ctx.AddPopover(spec),
    },
    { ...source, state },
    { stopReading() {}, readAgain() {}, ...actions },
  )
}
`,
)

const port = await new Promise<number>((resolve, reject) => {
  const probe = createServer()
  probe.once("error", reject)
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address()
    probe.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))))
  })
})
const password = crypto.randomUUID()
// The whole environment: nothing of the caller's is passed on, least of all its database.
const server = Bun.spawn([values.opencode, "serve", "--hostname", "127.0.0.1", "--port", String(port)], {
  cwd: project,
  env: {
    HOME: directory("home"),
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    OPENCODE_CONFIG_DIR: directory("config"),
    XDG_CONFIG_HOME: directory("xdg"),
    XDG_STATE_HOME: directory("state"),
    XDG_DATA_HOME: directory("data"),
    XDG_CACHE_HOME: directory("cache"),
    OPENCODE_SERVER_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  },
  stdout: Bun.file(path.join(scratch, "server.log")),
  stderr: Bun.file(path.join(scratch, "server.log")),
})

/** Typed into the app's own appearance setting, as a user would: it keeps it nowhere a test can write. */
async function setFont(desktop: Desktop, font: string) {
  await desktop.click({ key: "settings-nav-appearance" })
  await desktop.eventually("the font field", () => desktop.wait({ key: "settings-ui-font-input" }, 1))
  await desktop.type({ key: "settings-ui-font-input" }, font)
  await Bun.sleep(500)
}

let failed = false
try {
  const url = `http://127.0.0.1:${port}`
  const client = OpenCode.make({
    baseUrl: url,
    headers: Service.headers({ url, auth: { type: "basic", username: "opencode", password } }),
  })
  const location = { directory: project }
  let session: { id: string } | undefined
  for (let attempt = 0; attempt < 150 && !session; attempt++) {
    session = await client.session
      .create({ location, title: values.language.startsWith("zh") ? "修复事件流重连" : "Fix event stream reconnect" })
      .catch(() => undefined)
    if (!session) await Bun.sleep(200)
  }
  if (!session) throw new Error(`The test server did not come up; see ${scratch}/server.log`)
  await ownDatabases(server.pid, scratch)

  const views = path.join(plugin, "ui", "index.ts")
  const wrapper = readFileSync(views, "utf8")
  for (const [index, shot] of wanted.entries()) {
    writeFileSync(views, wrapper.replace('NEW_PAGE = ""', `NEW_PAGE = ${JSON.stringify(shot.newPage ? project : "")}`))
    const home = directory(`app-${index}`)
    const launch = () =>
      launchDesktop({
        app: values.app,
        scratch: home,
        server: { url, password },
        plugin,
        language: values.language,
        // A narrow window has no settings navigation: the font is set in a wide one, resized after.
        size: values.font ? "1100x1300" : shot.size,
        args: [
          "--directory",
          project,
          "--session",
          session.id,
          ...(shot.demo ? ["--opencode-sayso-demo", shot.demo] : []),
        ],
      })
    const desktop = await launch()
    try {
      await desktop.eventually(
        "the call button, or the strip in its place",
        async () =>
          (await desktop.get({ key: "js:opencode-sayso:slot:composer.toolbar:call" }))?.label ||
          (await desktop.texts("slot:composer.before:strip")).length ||
          undefined,
      )
      if (shot.newPage) await Bun.sleep(3_000)
      const page = (PAGE_DEMOS as readonly string[]).includes(shot.demo ?? "")
      if (page)
        await desktop.eventually("the settings page", () => desktop.wait({ key: "opencode-sayso-page-tabs" }, 1))
      if (shot.demo && !page)
        await desktop.eventually("the call strip", async () =>
          (await desktop.texts("slot:composer.before:strip")).length ? true : undefined,
        )
      if (shot.menu || shot.transcript) await desktop.click({ key: "opencode-sayso-more" })
      if (shot.transcript) {
        const title = JSON.parse(readFileSync(path.join(plugin, "locales", `${values.language}.json`), "utf8"))
        await desktop.eventually("the menu", () => desktop.wait({ label: title["ui.menuTranscript"] }, 1))
        await desktop.click({ label: title["ui.menuTranscript"] })
      }
      if (shot.demo?.startsWith("voices") && !page)
        await desktop.eventually("the voice panel", () => desktop.wait({ key: "opencode-sayso-voice-speed" }, 1))
      // The page is filled a moment after it opens, and a form a moment after that.
      if (page) await Bun.sleep(2_000)
      if (values.font && page) {
        const { name } = JSON.parse(readFileSync(path.join(plugin, "locales", `${values.language}.json`), "utf8"))
        await setFont(desktop, values.font)
        await desktop.click({ label: name })
        await Bun.sleep(1_000)
      }
      if (values.font) {
        const [width, height] = (shot.size ?? "1100x800").split("x").map(Number)
        await desktop.resize(width, height)
        await Bun.sleep(700)
      }
      if (shot.press) await desktop.click({ key: shot.press })
      if (shot.more) {
        const title = JSON.parse(readFileSync(path.join(plugin, "locales", `${values.language}.json`), "utf8"))
        await desktop.click({ label: title["page.moreFor"].replace("{{name}}", shot.more) })
      }
      for (const scheme of ["dark", "light"] as const) {
        await desktop.appearance(scheme)
        await Bun.sleep(700)
        // The app writes the picture, and it can only write inside its own directories.
        const taken = path.join(home, `${scheme}.png`)
        await desktop.snap(taken)
        const kept = path.join(values.out, `${scheme}-${shot.name}.png`)
        copyFileSync(taken, kept)
        console.log(kept)
      }
    } finally {
      await desktop.quit()
    }
  }
} catch (error) {
  failed = true
  console.error(error instanceof Error ? error.message : error)
} finally {
  server.kill()
  await server.exited
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)

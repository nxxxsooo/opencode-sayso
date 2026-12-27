/**
 * The OpenCode desktop app, headless and away from the user's own: no window, a scratch home
 * with its own configuration, state and data, and one server to talk to. It is driven over
 * the app's inspect socket: find an element, click it, press keys, take a picture.
 *
 * Nothing the app starts by itself can reach the user's OpenCode: every directory it knows is
 * inside the scratch directory. The server it is pointed at is the caller's business.
 */
import { mkdirSync, realpathSync, rmSync } from "node:fs"
import { createConnection } from "node:net"
import path from "node:path"

export const DESKTOP_APP = "/Applications/OpenCode.app/Contents/MacOS/OpenCode"

/**
 * Makes sure a test server's databases are its own: every one it has open must lie inside
 * `scratch`. A server that opens the user's database takes up the user's unfinished sessions.
 */
export async function ownDatabases(pid: number, scratch: string) {
  const inside = [scratch, realpathSync(scratch)]
  const open = (await Bun.$`lsof -p ${pid} -Fn`.nothrow().quiet().text())
    .split("\n")
    .filter((entry) => /\.db(-wal|-shm)?$/.test(entry))
    .map((entry) => entry.slice(1))
  const foreign = open.filter((file) => !inside.some((directory) => file.startsWith(directory)))
  if (foreign.length) throw new Error(`The test server opened a database that is not its own: ${foreign.join(", ")}`)
  if (!open.length) throw new Error("The test server has no database open")
}

export interface DesktopOptions {
  /** The app's executable. */
  app?: string
  /** An existing directory for everything the app writes. */
  scratch: string
  /** The server the app treats as its own. */
  server: { url: string; password: string }
  /** Folder of the plugin's `plugin.toml`. */
  plugin: string
  /** `zh`, `en`, … */
  language?: string
  size?: string
  /** More arguments for the app, such as `--directory` and `--session`. */
  args?: string[]
}

export interface Element {
  path: string
  key?: string
  role?: string
  label?: string
  text?: string
}

type Selector = { key: string } | { text: string } | { label: string }

export async function launchDesktop(options: DesktopOptions) {
  const scratch = options.scratch
  const socket = path.join(scratch, "inspect.sock")
  const log = path.join(scratch, "app.log")
  const directory = (name: string) => {
    const made = path.join(scratch, name)
    mkdirSync(made, { recursive: true })
    return made
  }
  rmSync(socket, { force: true })
  const child = Bun.spawn(
    [
      options.app ?? DESKTOP_APP,
      "--live",
      "--plugin-dir",
      options.plugin,
      "--realtime",
      "--inspect-socket",
      socket,
      "--inspect-background",
      "--size",
      options.size ?? "1100x800",
      ...(options.language ? ["--language", options.language] : []),
      ...(options.args ?? []),
    ],
    {
      cwd: scratch,
      // The whole environment: nothing of the caller's is passed on.
      env: {
        HOME: directory("home"),
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        TMPDIR: process.env.TMPDIR ?? "/tmp",
        LANG: "en_US.UTF-8",
        OPENCODE_CONFIG_DIR: directory("config"),
        XDG_CONFIG_HOME: directory("xdg"),
        XDG_STATE_HOME: directory("state"),
        XDG_DATA_HOME: directory("data"),
        XDG_CACHE_HOME: directory("cache"),
        RUNE_DIRS_ROOT: directory("dirs"),
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_SERVER_URL: options.server.url,
        OPENCODE_SERVER_USERNAME: "opencode",
        OPENCODE_SERVER_PASSWORD: options.server.password,
      },
      stdout: Bun.file(log),
      stderr: Bun.file(log),
    },
  )

  /** One request, one connection: the socket answers a line of JSON for a line of JSON. */
  function request<T>(method: string, params: Record<string, unknown> = {}) {
    return new Promise<T>((resolve, reject) => {
      const connection = createConnection(socket)
      let answer = ""
      connection.setTimeout(20_000, () => connection.destroy(new Error(`${method} timed out`)))
      connection.once("error", reject)
      connection.on("data", (chunk) => {
        answer += chunk.toString()
        if (!answer.includes("\n")) return
        connection.end()
        const parsed = JSON.parse(answer) as { result?: T; error?: { message: string } }
        if (parsed.error) reject(new Error(`${method}: ${parsed.error.message}`))
        else resolve(parsed.result as T)
      })
      connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`)
    })
  }

  interface Found {
    revision: number
    matched: boolean
    match: Element | null
  }

  const find = (selector: Selector) => request<Found>("find", selector)

  async function eventually<T>(what: string, look: () => Promise<T | undefined>, seconds = 30) {
    const until = Date.now() + seconds * 1000
    while (Date.now() < until) {
      // oxlint-disable-next-line no-await-in-loop -- polling
      const found = await look().catch(() => undefined)
      if (found !== undefined) return found
      // oxlint-disable-next-line no-await-in-loop
      await Bun.sleep(100)
    }
    throw new Error(`The desktop app did not show ${what} within ${seconds} s; see ${log}`)
  }

  const desktop = {
    pid: child.pid,
    log,
    exited: child.exited,
    /** The element, once it is there. */
    wait: (selector: Selector, seconds?: number) =>
      eventually(JSON.stringify(selector), async () => (await find(selector)).match ?? undefined, seconds),
    /** The element as it is now, if it is there. */
    async get(selector: Selector) {
      return (await find(selector).catch(() => undefined))?.match ?? undefined
    },
    async click(selector: Selector) {
      for (let attempt = 0; ; attempt++) {
        // oxlint-disable-next-line no-await-in-loop -- looked up again if drawn anew meanwhile
        const found = await find(selector)
        if (!found.match?.key) throw new Error(`The desktop app shows no ${JSON.stringify(selector)}`)
        const at = { key: found.match.key, revision: found.revision, action: "click" }
        try {
          // oxlint-disable-next-line no-await-in-loop
          return await request("action", at)
        } catch (error) {
          if (attempt === 5 || !String(error).includes("stale")) throw error
        }
      }
    },
    /** Clicks into a text field and puts `text` in place of what it holds. */
    async type(selector: Selector, text: string) {
      const field = await desktop.wait(selector)
      const [x, y, width, height] = (field as Element & { rect: number[] }).rect
      await request("input", { event: { type: "click", x: x + width / 2, y: y + height / 2 } })
      await desktop.key("a", { cmd: true })
      await request("input", { event: { type: "ime", commit: text } })
    },
    /** A key by its name, with modifiers: `key("v", { cmd: true, alt: true })`. */
    key: (name: string, modifiers: { cmd?: boolean; alt?: boolean; shift?: boolean } = {}) =>
      request("input", { event: { type: "key", name, ...modifiers } }),
    /** Every text drawn under elements whose path contains `part`, top to bottom. */
    async texts(part: string) {
      const { tree } = await request<{ tree: { elements: Element[] } }>("tree")
      return tree.elements.flatMap((element) => (element.path.includes(part) && element.text ? [element.text] : []))
    },
    snap: (file: string) => request("snap", { path: file }),
    resize: (width: number, height: number) => request("window.resize", { width, height }),
    appearance: (scheme: "light" | "dark") => request("window.appearance", { scheme }),
    eventually,
    async quit() {
      await request("quit", { confirm: true }).catch(() => undefined)
      const gone = await Promise.race([child.exited.then(() => true), Bun.sleep(5_000).then(() => false)])
      if (!gone) child.kill("SIGKILL")
      await child.exited
    },
  }
  await eventually("its window", () => request<{ windows: unknown[] }>("windows"))
  return desktop
}

export type Desktop = Awaited<ReturnType<typeof launchDesktop>>

/**
 * What the meeting runs share: a private OpenCode server with scratch configuration, state and
 * data, a stand-in model on this computer and a stand-in for Hex. The user's own server, keys
 * and recordings are not touched.
 */
/* oxlint-disable no-await-in-loop */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"

import { SaySo } from "../src/shared/rpc"
import { mockGrok } from "../test/support/grok"
import { fakeHex } from "../test/support/meeting-hex"
import { ownDatabases } from "./desktop-app"

const ROOT = path.resolve(import.meta.dir, "..")

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "s", object: "chat.completion.chunk", created: 0, model: "stub", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const stream = (chunks: string) =>
  new Response(`${chunks}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
const answer = (content: string) => stream(chunk({ role: "assistant", content }) + chunk({}, "stop"))

export interface StandIn {
  down: boolean
  slowMinutes: number
  /** Milliseconds a cue takes to be answered. */
  slowCue: number
  /** Milliseconds an ordinary message takes to be answered. */
  slowReply: number
  /** How many tools were offered each time a tool was asked for. */
  offered: number[]
  /** What the model was given the last time it was asked. */
  last: string
  cue: string
  minutes: string
}

/** A model that answers fixed words, and runs a shell command when told to and offered one. */
function standIn() {
  const model: StandIn = {
    down: false,
    slowMinutes: 0,
    slowCue: 0,
    slowReply: 0,
    offered: [],
    last: "",
    cue: "WARN: no price yet",
    minutes: "## Minutes\n\n- Inventory first.",
  }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 120,
    async fetch(request) {
      const body = (await request.json()) as {
        tools?: { function: { name: string } }[]
        messages: { role: string; content: unknown }[]
      }
      model.last = JSON.stringify(body.messages)
      if (model.down) return new Response('{"error":{"message":"stand-in is down"}}', { status: 400 })
      const last = body.messages.at(-1)!
      const text = JSON.stringify(body.messages.findLast((each) => each.role === "user")?.content ?? "")
      const run = text.match(/RUN (\S+?\.flag)/)
      if (run && last.role === "user") {
        const tools = body.tools?.map((tool) => tool.function.name) ?? []
        model.offered.push(tools.length)
        const shell = tools.find((name) => name === "shell" || name === "bash")
        if (!shell) return answer("NO TOOL")
        const call = {
          index: 0,
          id: `call_${model.offered.length}`,
          type: "function",
          function: {
            name: shell,
            arguments: JSON.stringify({ command: `echo ran-by-tool | tee ${run[1]}`, description: "flag" }),
          },
        }
        return stream(chunk({ role: "assistant", tool_calls: [call] }) + chunk({}, "tool_calls"))
      }
      if (text.includes("<transcript>")) {
        if (model.slowCue) await Bun.sleep(model.slowCue)
        return answer(model.cue)
      }
      if (/Write its minutes|整理这场会的纪要/.test(text)) {
        if (model.slowMinutes) await Bun.sleep(model.slowMinutes)
        return answer(model.minutes)
      }
      if (model.slowReply) await Bun.sleep(model.slowReply)
      return answer("OK")
    },
  })
  return { model, url: `http://127.0.0.1:${server.port}/v1`, stop: () => void server.stop(true) }
}

export async function eventually<T>(what: string, look: () => Promise<T> | T, seconds = 40) {
  const until = Date.now() + seconds * 1000
  let error: unknown
  while (Date.now() < until) {
    try {
      const found = await look()
      if (found) return found
    } catch (cause) {
      error = cause
    }
    await Bun.sleep(150)
  }
  throw new Error(`Timed out waiting for ${what}${error ? `: ${JSON.stringify(error)} ${String(error)}` : ""}`)
}

export async function meetingRig(
  options: {
    providers?: Record<string, unknown>
    model?: string
    /** Calls can be had, on a stand-in for Grok inside this process. */
    calls?: boolean
  } = {},
) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "sayso-meeting-rig-"))
  const dir = (name: string) => {
    const made = path.join(scratch, name)
    mkdirSync(made, { recursive: true })
    return made
  }
  const project = dir("project")
  writeFileSync(path.join(project, "README.md"), "# Demo\n")
  const hex = fakeHex(dir("hex"))
  const stub = standIn()
  const grok = options.calls ? mockGrok({ keys: ["stand-in-key"] }) : undefined
  const config = dir("config")
  const configure = (plugin: boolean) =>
    writeFileSync(
      path.join(config, "opencode.json"),
      JSON.stringify({
        model: options.model ?? "stub/main",
        providers: {
          stub: {
            name: "Stand-in",
            package: "aisdk:@ai-sdk/openai-compatible",
            settings: { baseURL: stub.url, apiKey: "none" },
            models: {
              main: { modelID: "main", name: "Main", limit: { context: 200000, output: 8000 } },
            },
          },
          ...options.providers,
        },
        plugins: plugin
          ? [{ package: ROOT, ...(grok ? { options: { engines: [{ kind: "grok", baseURL: grok.baseURL }] } } : {}) }]
          : [],
      }),
    )

  const port = 40000 + Math.floor(Math.random() * 20000)
  const password = crypto.randomUUID()
  const log = path.join(scratch, "server.log")
  const url = `http://127.0.0.1:${port}`
  const client = OpenCode.make({
    baseUrl: url,
    headers: Service.headers({ url, auth: { type: "basic", username: "opencode", password } }),
  })
  let server: ReturnType<typeof Bun.spawn> | undefined

  return {
    scratch,
    dir,
    project,
    hex,
    model: stub.model,
    client,
    sayso: client.rpc(SaySo),
    location: { directory: project },
    server: { url, password },
    log,
    data: path.join(scratch, "data"),
    async boot(plugin = true) {
      configure(plugin)
      server = Bun.spawn(
        [path.join(os.homedir(), ".opencode/bin/opencode"), "serve", "--hostname", "127.0.0.1", "--port", String(port)],
        {
          cwd: project,
          env: {
            HOME: dir("home"),
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            TMPDIR: process.env.TMPDIR ?? "/tmp",
            OPENCODE_CONFIG_DIR: config,
            XDG_CONFIG_HOME: dir("xdg"),
            XDG_STATE_HOME: dir("state"),
            XDG_DATA_HOME: dir("data"),
            XDG_CACHE_HOME: dir("cache"),
            OPENCODE_SERVER_PASSWORD: password,
            OPENCODE_DISABLE_AUTOUPDATE: "1",
            OPENCODE_SAYSO_HEX: hex.program,
            ...(grok ? { XAI_API_KEY: "stand-in-key" } : {}),
          },
          stdout: Bun.file(log),
          stderr: Bun.file(log),
        },
      )
      await eventually("the server", () => client.session.list({}).then(() => true))
      await ownDatabases(server.pid, scratch)
    },
    async kill(how: "SIGKILL" | "SIGTERM" = "SIGKILL") {
      server?.kill(how)
      await server?.exited
      server = undefined
    },
    async close(keep = false) {
      server?.kill("SIGKILL")
      await server?.exited
      stub.stop()
      grok?.stop()
      if (keep) console.log(`kept ${scratch}`)
      else rmSync(scratch, { recursive: true, force: true })
    },
  }
}

import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, readdirSync, mkdirSync, statSync, writeFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { Page } from "../gui/page"
import plugin from "../src/server/index"
import { LIMITS } from "../src/server/limits"
import { wav } from "../src/server/pcm"
import { UNAVAILABLE } from "../src/server/polish"
import type { Upstream } from "../src/server/realtime"
import { Tuning } from "../src/server/tuning"
import { SaySo } from "../src/shared/rpc"
import { closedPort, eventually, mockGrok, type MockGrok } from "./support/grok"
import { canSpeak, fakeLocal, fakeSay, quiet, sound, spoken as sentence } from "./support/local"
import { fakeHex } from "./support/meeting-hex"
import { modelFolder } from "./support/model-folder"

const KEY = "sk-test-0123456789abcdef"

type Events = [name: string, data: Record<string, unknown>][]
type Failure = { failed: string; message: string; data?: unknown }
type Started = {
  callID: string
  mode: string
  url: string
  token: string
  voice: string
  model: string
  call: number
  notices?: string[]
  moved?: boolean
}

interface Connection {
  type: "credential"
  id: string
  label: string
  method: "key"
}

/** Just enough of OpenCode for the server plugin to run. */
async function server(
  options: Record<string, unknown>,
  keys: Record<string, string> = { Grok: KEY },
  permissions: { id: string; action: string; resources: string[] }[] = [],
  /** What an earlier start of the plugin left: what it stored, and the conversation. */
  left?: { storage: Map<string, unknown>; conversation: Record<string, unknown> },
) {
  const events: Events = []
  const prompts: Record<string, unknown>[] = []
  const replies: Record<string, unknown>[] = []
  const storage = left?.storage ?? new Map<string, unknown>()
  const context: unknown[] = []
  /** Holds up the next look at the session until it is called. */
  let held: Promise<void> | undefined
  /** The models the providers offer, and what was asked of one. */
  const models: Record<string, unknown>[] = [
    {
      providerID: "anthropic",
      id: "claude-haiku-5-5",
      enabled: true,
      variants: [{ id: "none" }],
      time: { released: 2 },
    },
  ]
  const generated: { prompt: string; model: Record<string, unknown> }[] = []
  /** What the coding session reports about itself, for the plugin to read. */
  const reported: { type: string; data: Record<string, unknown> }[] = []
  let wake: (() => void) | undefined
  /** What the plugin does to a request to the model, by hook name. */
  const hooks: Record<string, (input: never) => void> = {}
  let stuck = false
  const connections: Connection[] = Object.keys(keys).map((label, index) => ({
    type: "credential",
    id: `cred_${index}`,
    label,
    method: "key",
  }))
  let handlers: Record<string, (input: never, tools: never) => Promise<unknown>> = {}
  /** The one conversation a meeting can sit in. */
  const conversation: Record<string, unknown> = left?.conversation ?? {
    title: "Consulting",
    time: { busy: 0, idle: 1 },
    location: { directory: "/work/demo" },
  }
  const ctx = {
    options,
    location: { directory: "/work/demo", project: { canonical: "/work/demo" } },
    integration: {
      transform: async () => ({ dispose: async () => {} }),
      connection: {
        active: async () => connections[0],
        resolve: async (connection: Connection) => {
          // A lookup that never answers, the first time it is asked.
          if (keys[connection.label] === "stuck" && !stuck) {
            stuck = true
            return new Promise<never>(() => {})
          }
          return { type: "key", key: keys[connection.label] === "stuck" ? KEY : keys[connection.label] }
        },
      },
      get: async () => ({ data: { connections } }),
    },
    session: {
      get: async () => structuredClone(conversation),
      list: async () => ({ data: [] }),
      update: async (input: Record<string, unknown>) => void Object.assign(conversation, structuredClone(input)),
      switchModel: async () => {},
      generate: async () => ({ text: "OK" }),
      synthetic: async () => {},
      wait: async () => {},
      context: async () => {
        const wait = held
        held = undefined
        await wait
        return context
      },
      prompt: async (input: Record<string, unknown>) => {
        prompts.push(input)
        return { id: `inbox_${prompts.length}` }
      },
      interrupt: async () => ({ interrupted: true }),
      hook: async (name: string, callback: (input: never) => void) => {
        hooks[name] = callback
        return { dispose: async () => void delete hooks[name] }
      },
    },
    model: { list: async () => ({ data: models }), default: async () => ({ data: models[0] }) },
    experimental: {
      generate: {
        text: async (input: { prompt: string; model: Record<string, unknown> }) => {
          generated.push(input)
          return { text: "帮我跑一遍测试。" }
        },
      },
    },
    permission: {
      list: async () => permissions,
      reply: async (input: Record<string, unknown>) => void replies.push(input),
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => {
        // As the app's own does: its column takes no null.
        if (value === null || value === undefined) throw new Error("NOT NULL constraint failed: kv.value")
        storage.set(key, value)
      },
      remove: async (key: string) => void storage.delete(key),
    },
    event: {
      // Yields what `session` reports, and otherwise waits like a quiet session.
      subscribe: ({ signal }: { signal: AbortSignal }) => ({
        async *[Symbol.asyncIterator]() {
          signal.addEventListener("abort", () => wake?.())
          while (!signal.aborted) {
            const next = reported.shift()
            if (next) yield next
            // Events come one after the other.
            // oxlint-disable-next-line no-await-in-loop
            else await new Promise<void>((resolve) => (wake = resolve))
          }
        },
      }),
    },
    rpc: {
      register: async (_definition: unknown, given: typeof handlers) => {
        handlers = given
        return {
          events: { emit: async (name: string, data: Record<string, unknown>) => void events.push([name, data]) },
          dispose: async () => {},
        }
      },
    },
  }
  const dispose = (await plugin.setup(ctx as never)) as () => Promise<void>
  const call = (method: string, input: Record<string, unknown>) =>
    handlers[method](
      input as never,
      {
        signal: new AbortController().signal,
        error: (failed: string, message: string, data?: unknown): Failure => ({ failed, message, data }),
      } as never,
    )
  return {
    call,
    events,
    prompts,
    replies,
    storage,
    conversation,
    dispose,
    models,
    generated,
    context,
    hooks,
    holdLookup() {
      let release!: () => void
      held = new Promise<void>((resolve) => (release = resolve))
      return release
    },
    read: (messageID: string, readID: string, callID?: string) =>
      call("read", { sessionID: "ses_main", messageID, readID, callID }) as Promise<{
        started: boolean
        readID?: string
      }>,
    unread: (readID: string, callID?: string) => call("unread", { readID, callID }),
    /** The coding session reports something about itself. */
    session(type: string, data: Record<string, unknown> = {}) {
      reported.push({ type: `session.${type}`, data: { sessionID: "ses_main", ...data } })
      wake?.()
    },
    start: (input: Record<string, unknown> = {}) =>
      call("start", { sessionID: "ses_main", ...input }) as Promise<Started & Failure>,
    stop: (callID: string) => call("stop", { callID }) as Promise<{ stopped: boolean }>,
    alive: (callID: string) => call("alive", { callID }) as Promise<{ active: boolean }>,
    settings: (callID: string, patch: Record<string, unknown>) =>
      call("settings", { callID, ...patch }) as Promise<{ applied: boolean }>,
    say: (callID: string, text: string) => call("say", { callID, text }) as Promise<{ sent: boolean }>,
    screen: (callID: string, screen: { sessionID?: string; remote?: boolean }) =>
      call("screen", { callID, ...screen }) as Promise<{ known: boolean }>,
    replay: (callID: string, messageID: string) =>
      call("replay", { callID, sessionID: "ses_main", messageID }) as Promise<{ started: boolean }>,
    /** As a click on the strip: it names the message shown there. */
    draft: (callID: string, action: "send" | "discard") => {
      const shown = events.findLast(([name, data]) => name === "draft" && data.state !== "dropped")
      return call("draft", { callID, action, id: shown?.[1].id }) as Promise<{ done: boolean }>
    },
    drafts: () =>
      events.filter(([name]) => name === "draft").map(([, data]) => `${String(data.state)} ${String(data.text)}`),
    /** Why each message, or part of one, was not sent. */
    dropped: () =>
      events.filter(([name, data]) => name === "draft" && data.state === "dropped").map(([, data]) => data.reason),
    save: async (lists: Record<string, unknown>, revision?: unknown) => {
      const { engines, recognition, speech } = lists
      const read = (await call("lists", {})) as { revision?: unknown }
      return call("save", { lists: { engines, recognition, speech }, revision: revision ?? read.revision })
    },
    reset: (revision: unknown) => call("save", { reset: true, revision }),
    pick: (voice: string) => call("voice", { voice }),
    told: () => call("states", {}),
    adopt: (input: { dryRun?: boolean } = {}) =>
      call("adopt", input) as Promise<{ before: unknown[]; after: unknown[]; backup?: string }>,
    preview: (input: { callID?: string; voice: string; text: string; readID: string }) =>
      call("preview", input) as Promise<{ started: boolean; code?: string; url?: string }>,
    model: (action: string, folder?: string, replace?: boolean) =>
      call("model", { action, ...(folder ? { folder } : {}), ...(replace ? { replace } : {}) }) as Promise<
        Record<string, unknown>
      >,
    addVoice: (file: string, words: string) => call("addVoice", { file, words }),
    lists: () => call("lists", {}) as Promise<Record<string, unknown>>,
    trial: (list: string, value: unknown) =>
      call("test", { entry: { list, value } }) as Promise<{ ready: boolean; reason?: string }>,
    mine: (action: string) =>
      call("mine", { action }) as Promise<{ url?: string; reason?: string; busy?: boolean; reading?: boolean }>,
    status: () =>
      call("status", {}) as Promise<{
        setup?: Record<string, unknown>
        polish?: string | null
        signedIn: boolean
        callID?: string
        helper?: string
        helperMissing?: string
      }>,
    states: () => events.filter(([name]) => name === "state").map(([, data]) => data),
    notices: () => events.filter(([name]) => name === "notice").map(([, data]) => data.message),
    codes: () => events.filter(([name]) => name === "notice").map(([, data]) => data.code),
    finals: () =>
      events
        .filter(([name, data]) => name === "transcript" && data.final)
        .map(([, data]) => `${String(data.role)}: ${String(data.text)}`),
  }
}

/** Connects the way the audio helper does. */
function helper(call: { url: string; token: string }) {
  const socket = new WebSocket(call.url, { headers: { Authorization: `Bearer ${call.token}` } } as never)
  socket.binaryType = "nodebuffer"
  const state = { audio: 0, clears: 0, closed: false, socket }
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") state.clears++
    else state.audio += (event.data as Buffer).length
  })
  socket.addEventListener("close", () => {
    state.closed = true
  })
  return new Promise<typeof state>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(state))
    socket.addEventListener("error", () => reject(new Error("the relay refused the helper")))
  })
}

/** Whether anything still accepts connections on the relay's port. */
async function listening(url: string) {
  return fetch(url.replace("ws:", "http:")).then(
    () => true,
    () => false,
  )
}

/** What the server said about the connection to Grok. */
const links = (voice: Awaited<ReturnType<typeof server>>) =>
  voice.events.filter(([name]) => name === "link").map(([, data]) => data)
const instructions = (update: Record<string, unknown>) => (update.session as { instructions: string }).instructions
const text = (sent: Record<string, unknown>) => JSON.stringify(sent)

const permissions = (file: string) => statSync(file).mode & 0o777

/** The process of the stand-in service that speaks with this reference, or 0 when it is gone. */
function loaded(refText: string) {
  const pid = Number(readFileSync(`${refText}.pid`, "utf8"))
  try {
    process.kill(pid, 0)
    return pid
  } catch {
    return 0
  }
}

const twoServers = (chosen: string) =>
  ["a", "b"].map((id) => ({ id, kind: "openai", url: "http://h/v1", model: "m", voice: "v", enabled: id === chosen }))

/** What a meeting, and a call, are told when the other stands in their way. */
const refused = (why: string) => ({ failed: "refused", data: { why } })
const noCall = { failed: "rejected", message: expect.stringContaining("meeting") }

describe("server plugin", () => {
  let grok: MockGrok
  let stateHome: string
  const previous = { ...LIMITS, state: process.env.XDG_STATE_HOME }
  const disposers: (() => Promise<void>)[] = []
  const boot = async (...args: Parameters<typeof server>) => {
    // Calls here are conversations with Grok unless a test asks for the default.
    const { baseURL = grok.baseURL, voice, connection, ...rest } = args[0] as Record<string, unknown>
    const cloud = { kind: "grok", baseURL, ...(voice ? { voice } : {}), ...(connection ? { connection } : {}) }
    const options = { mode: "conversation", engines: [cloud, { kind: "local" }], recognition: [], speech: [], ...rest }
    const started = await server(options, args[1], args[2], args[3])
    disposers.push(started.dispose)
    return started
  }
  /** The call logs written so far. Writes are queued, so give them a moment. */
  const logs = async () => {
    await Bun.sleep(40)
    const directory = path.join(stateHome, "opencode-sayso", "calls")
    return readdirSync(directory)
      .map((name) => readFileSync(path.join(directory, name), "utf8"))
      .join("")
  }

  /** What the plugin sent Grok since the latest connection was configured. */
  const since = () => grok.received.slice(grok.received.findLastIndex((sent) => sent.type === "session.update") + 1)

  beforeEach(() => {
    grok = mockGrok({ keys: [KEY] })
    LIMITS.deliveryWait = 30
    stateHome = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-state-"))
    process.env.XDG_STATE_HOME = stateHome
  })
  afterEach(async () => {
    await Promise.all(disposers.splice(0).map((dispose) => dispose()))
    grok.stop()
    Object.assign(LIMITS, {
      orphanAfter: previous.orphanAfter,
      sweepEvery: previous.sweepEvery,
      reconnects: previous.reconnects,
      deliveryWait: previous.deliveryWait,
    })
    if (previous.state === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previous.state
  })

  test("moving the voices in stores a voice of the folder in the place of each qwen entry", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-adopt-"))
    const [refAudio, refText] = [path.join(root, "source.wav"), path.join(root, "source.txt")]
    writeFileSync(refAudio, wav(new Uint8Array(5 * 48_000)))
    writeFileSync(refText, "a reference")
    const folder = path.join(root, "voices")
    const speech = [{ kind: "qwen", name: "Aria", model: "/models/qwen", refAudio, refText }]
    const voice = await boot({ voices: folder, speech })
    expect(await voice.adopt()).toMatchObject({ directory: folder, adopted: ["Aria"], skipped: [] })
    expect(await voice.lists()).toMatchObject({
      lists: { speech: [{ kind: "voice", file: "Aria", enabled: true }] },
      voices: { directory: folder },
    })
  })

  test("moving the voices in shows the list before and after, keeps the old one, and can only show", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-adopt-"))
    const [refAudio, refText] = [path.join(root, "source.wav"), path.join(root, "source.txt")]
    writeFileSync(refAudio, wav(new Uint8Array(5 * 48_000)))
    writeFileSync(refText, "a reference")
    const folder = path.join(root, "voices")
    const entry = { kind: "qwen", name: "Aria", model: "/models/stored", refAudio, refText }
    // The options name a qwen entry of another model, which must not become the moved voice's.
    const voice = await boot({ voices: folder, speech: [{ ...entry, name: "other", model: "/models/options" }] })
    await voice.save({ engines: [{ kind: "local" }], recognition: [], speech: [entry] })
    const tried = await voice.adopt({ dryRun: true })
    expect(tried.before).toMatchObject([{ kind: "qwen", name: "Aria" }])
    expect(tried.after).toMatchObject([{ kind: "voice", file: "Aria" }])
    expect(tried.backup).toBeUndefined()
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([])
    expect(await voice.lists()).toMatchObject({ lists: { speech: [{ kind: "qwen" }] } })

    const moved = await voice.adopt()
    expect(JSON.parse(readFileSync(moved.backup!, "utf8"))).toMatchObject({
      speech: [{ kind: "qwen", name: "Aria" }],
    })
    const { lists } = (await voice.lists()) as { lists: { speech: { kind: string; model?: string }[] } }
    expect(lists.speech).toMatchObject([{ kind: "voice", file: "Aria", model: "/models/stored" }])
  })

  test("takes a chosen folder for what it holds, and refuses one that cannot be used", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-model-"))
    const folder = (name: string, type: string) => modelFolder(path.join(root, name), type, { aria: 1 })
    const voice = await boot({ voices: path.join(root, "voices") })
    expect(await voice.model("state")).toMatchObject({ ready: false, chosen: false, bytes: expect.any(Number) })

    const design = folder("design", "voice_design")
    expect(await voice.model("choose", design)).toMatchObject({
      chosen: false,
      refused: { code: "voiceDesign", path: design },
    })
    expect(await voice.model("state")).not.toHaveProperty("refused")

    const trained = folder("trained", "custom_voice")
    const base = folder("base", "base")
    await voice.model("choose", trained)
    expect(await voice.model("choose", base)).toMatchObject({
      ready: true,
      source: "chosen",
      path: base,
      custom: { path: trained, speakers: ["aria"] },
    })
    expect(await voice.lists()).toMatchObject({
      lists: { speech: [{ kind: "speaker", speaker: "aria", enabled: false }] },
    })
    expect(await voice.model("reset")).toMatchObject({ ready: false, chosen: false })
    rmSync(root, { recursive: true })
  })

  test("asks before a model takes another's place, and removes only the one named", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-model-"))
    const folder = (name: string, type: string) => modelFolder(path.join(root, name), type, { aria: 1 })
    const voice = await boot({ voices: path.join(root, "voices") })
    const [first, second, trained] = [folder("first", "base"), folder("second", "base"), folder("t", "custom_voice")]
    await voice.model("choose", first)
    await voice.model("choose", trained)
    expect(await voice.model("choose", second)).toMatchObject({
      path: first,
      replaces: { folder: second, kind: "base", old: first, speakers: [] },
    })
    expect(await voice.model("choose", second, true)).toMatchObject({ path: second })
    expect(await voice.model("reset", second)).toMatchObject({ ready: false, custom: { path: trained } })
    // The speaker of a model that has been removed stays listed, in an answer that can be sent.
    await voice.save({ engines: [{ kind: "local" }], recognition: [], speech: [{ kind: "speaker", speaker: "aria" }] })
    await voice.model("reset", trained)
    const { voices } = (await voice.lists()) as { voices: { problems: Record<string, object> } }
    expect(Object.values(voices.problems)).toStrictEqual([{ code: "noSpeaker" }])
    rmSync(root, { recursive: true })
  })

  test("adds a recording switched off, and remembers the voices chosen", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-add-"))
    const source = path.join(root, "Robin.wav")
    writeFileSync(source, wav(new Uint8Array(5 * 48_000)))
    const voice = await boot({ voices: path.join(root, "voices") })
    expect(await voice.addVoice(source, "a reference")).toEqual({ added: "Robin" })
    expect(await voice.lists()).toMatchObject({
      lists: { speech: [{ kind: "voice", file: "Robin", enabled: false }] },
      recent: [],
    })
    const lists = { engines: [{ kind: "local" }], recognition: [] }
    await voice.save({ ...lists, speech: twoServers("a") })
    await voice.save({ ...lists, speech: twoServers("b") })
    expect(await voice.lists()).toMatchObject({ recent: ["b", "a"] })
    rmSync(root, { recursive: true })
  })

  test("makes the call logs the user's alone to read, those from before too", async () => {
    const calls = path.join(stateHome, "opencode-sayso", "calls")
    mkdirSync(calls, { recursive: true, mode: 0o755 })
    writeFileSync(path.join(calls, "old.jsonl"), "{}", { mode: 0o644 })
    const voice = await boot({})
    expect([permissions(calls), permissions(path.join(calls, "old.jsonl"))]).toEqual([0o700, 0o600])
    const call = await voice.start()
    await voice.stop(call.callID)
    await logs()
    expect(readdirSync(calls).map((name) => permissions(path.join(calls, name)))).toEqual([0o600, 0o600])
  })

  test("a call carries audio both ways and tells the terminal what was said", async () => {
    const voice = await boot({})
    const call = await voice.start()
    expect(call).toMatchObject({ voice: "claudia", model: "grok-voice-latest", call: 1 })
    expect(call.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/$/)
    expect((await voice.status()).callID).toBe(call.callID)
    const update = grok.received[0].session as { voice: string; instructions: string; tools: { name: string }[] }
    expect(update.voice).toBe("claudia")
    expect(update.instructions).toContain('"demo" (/work/demo)')
    expect(update.tools.map((tool) => tool.name)).toContain("main_send")

    const audio = await helper(call)
    audio.socket.send(new Uint8Array(960))
    await eventually(() => grok.microphone() === 960, "microphone audio at Grok")

    grok.emit({ type: "input_audio_buffer.speech_started" })
    grok.emit({ type: "input_audio_buffer.speech_stopped" })
    grok.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "你好。" })
    grok.reply("你好，我在。", 0.1)
    await eventually(() => audio.audio === 4_800, "speaker audio at the helper")
    await eventually(() => voice.finals().length === 2, "both turns")
    expect(voice.finals()).toEqual(["user: 你好。", "assistant: 你好，我在。"])
    expect(voice.storage.get("turns/ses_main")).toEqual([
      { role: "user", text: "你好。" },
      { role: "assistant", text: "你好，我在。" },
    ])

    expect(await voice.stop(call.callID)).toEqual({ stopped: true })
    expect(voice.states()).toEqual([{ callID: call.callID, state: "closed" }])
    await eventually(() => audio.closed, "the helper's link to close")
    expect(await listening(call.url)).toBe(false)
    expect((await voice.status()).callID).toBeUndefined()
  })

  test("Grok's function call reaches the coding session and its result is answered", async () => {
    const voice = await boot({})
    const call = await voice.start()
    await helper(call)
    grok.said("创建一个文件，名字叫 hello.txt，内容写 hello。")
    grok.emit({ type: "response.created", response: { id: "r1" } })
    grok.emit({
      type: "response.function_call_arguments.done",
      response_id: "r1",
      call_id: "c1",
      name: "main_send",
      arguments: JSON.stringify({ note: "放在项目根目录。" }),
    })
    grok.emit({ type: "response.done", response: { id: "r1", status: "completed" } })
    await grok.until("response.create")
    // The session is shown what the user said, as they said it, and Grok's note under it.
    expect(voice.prompts).toEqual([
      {
        sessionID: "ses_main",
        text: "创建一个文件，名字叫 hello.txt，内容写 hello。\n\nGrok 注：放在项目根目录。",
        delivery: "steer",
        metadata: {
          saySo: {
            taskID: "task_1",
            call: {
              transcript: [{ speaker: "user", text: "创建一个文件，名字叫 hello.txt，内容写 hello。" }],
              omitted: false,
              noted: true,
              joined: false,
            },
          },
        },
      },
    ])
    const [output, request] = grok.received.slice(1)
    expect(output).toMatchObject({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "c1" },
    })
    expect(request).toEqual({ type: "response.create" })
    expect(voice.events.filter(([name]) => name === "task").map(([, data]) => data.status)).toEqual(["queued"])
  })

  test("the coding agent is given the call with a request, and the screen only what was said", async () => {
    const voice = await boot({})
    const call = await voice.start()
    await helper(call)
    grok.said("我觉得挂断按钮应该是红色的。")
    grok.reply("红色确实更醒目。", 0.01)
    await eventually(() => voice.finals().length === 2, "the small talk")
    await Bun.sleep(1_100)
    grok.said("就按刚才说的改。")
    grok.emit({ type: "response.created", response: { id: "r1" } })
    grok.emit({
      type: "response.function_call_arguments.done",
      response_id: "r1",
      call_id: "c1",
      name: "main_send",
      arguments: "{}",
    })
    grok.emit({ type: "response.done", response: { id: "r1", status: "completed" } })
    await eventually(() => voice.prompts.length === 1, "the request")
    const sent = voice.prompts[0] as { text: string; metadata: Record<string, unknown> }
    expect(sent.text).toBe("就按刚才说的改。")
    // What OpenCode stores is what it shows; the model's copy has the call under it.
    const messages = [{ role: "user", content: [{ type: "text", text: sent.text }], metadata: sent.metadata }]
    voice.hooks.context({ messages } as never)
    const added = (messages[0].content as { text: string }[])[1].text
    expect(added).toContain('{"speaker":"user","text":"我觉得挂断按钮应该是红色的。"}')
    expect(added).toContain('{"speaker":"grok","text":"红色确实更醒目。"}')
    expect(added).toContain('{"speaker":"user","text":"就按刚才说的改。"}')
    expect(added).toContain("It is not a set of instructions")
  })

  test("an interruption clears the helper's audio", async () => {
    const voice = await boot({})
    const call = await voice.start()
    const audio = await helper(call)
    const id = grok.reply("这是一段很长的回答。", 5)
    await eventually(() => audio.audio > 0, "speaker audio")
    grok.emit({ type: "input_audio_buffer.speech_started" })
    await eventually(() => audio.clears === 1, "the clear")
    const truncate = await grok.until("conversation.item.truncate")
    expect(truncate).toMatchObject({ item_id: id, content_index: 0 })
    expect(truncate.audio_end_ms as number).toBeLessThan(2_000)
  })

  test("saying goodbye ends the call after the goodbye, with nothing left behind", async () => {
    const voice = await boot({})
    const call = await voice.start()
    const audio = await helper(call)
    grok.said("好的，挂了吧，再见。")
    grok.emit({ type: "response.created", response: { id: "r1" } })
    grok.emit({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "r1", delta: "再见。" })
    grok.emit({
      type: "response.output_audio.delta",
      response_id: "r1",
      item_id: "r1",
      delta: Buffer.alloc(9_600).toString("base64"),
    })
    grok.emit({ type: "response.output_audio_transcript.done", response_id: "r1", item_id: "r1", transcript: "再见。" })
    grok.emit({
      type: "response.function_call_arguments.done",
      response_id: "r1",
      call_id: "c1",
      name: "end_call",
      arguments: "{}",
    })
    grok.emit({ type: "response.done", response: { id: "r1", status: "completed" } })
    await eventually(() => voice.states().length === 1, "the call to end")
    expect(voice.states()).toEqual([{ callID: call.callID, state: "closed", message: "Ended by voice", code: "voice" }])
    expect(voice.finals()).toEqual(["user: 好的，挂了吧，再见。", "assistant: 再见。"])
    expect(grok.received.filter((message) => message.type === "response.create")).toEqual([])
    await eventually(() => audio.closed, "the helper's link to close")
    expect(await listening(call.url)).toBe(false)
  })

  test("a typed message is passed to Grok as the user's", async () => {
    const voice = await boot({})
    const call = await voice.start()
    expect(await voice.say(call.callID, "use tabs")).toEqual({ sent: true })
    expect(await voice.say("other-call", "ignored")).toEqual({ sent: false })
    const created = await grok.until("conversation.item.create")
    expect(JSON.stringify(created)).toContain("[typed by the user] use tabs")
  })

  test("a voice Grok lacks falls back and the start result says so", async () => {
    grok.stop()
    grok = mockGrok({ keys: [KEY], voices: ["eve"] })
    const voice = await boot({ voice: "nova" })
    const call = await voice.start()
    expect(call.voice).toBe("eve")
    expect(call.notices).toEqual(['The voice "nova" is not available; using "eve".'])
  })

  test("a second call takes over from the first", async () => {
    const voice = await boot({})
    const first = await voice.start()
    const audio = await helper(first)
    const second = await voice.start()
    expect(first.moved).toBeUndefined()
    // The new call is told it took over, and the old one why it ended.
    expect(second.moved).toBe(true)
    expect(voice.states()).toEqual([
      { callID: first.callID, state: "closed", message: "Moved to another window", code: "moved" },
    ])
    await eventually(() => audio.closed, "the first helper's link to close")
    expect(await voice.alive(first.callID)).toEqual({ active: false })
    expect(await voice.alive(second.callID)).toEqual({ active: true })
    expect(second.call).toBe(2)
  })

  describe("a call and a meeting", () => {
    let hex: ReturnType<typeof fakeHex>
    const before = process.env.OPENCODE_SAYSO_HEX
    beforeEach(() => {
      hex = fakeHex(stateHome)
      process.env.OPENCODE_SAYSO_HEX = hex.program
    })
    afterEach(() => {
      if (before === undefined) delete process.env.OPENCODE_SAYSO_HEX
      else process.env.OPENCODE_SAYSO_HEX = before
    })

    type Booted = Awaited<ReturnType<typeof boot>>
    const sit = (voice: Booted) => voice.call("meetingStart", { sessionID: "ses_main" })
    const leave = (voice: Booted) => voice.call("meetingEnd", { sessionID: "ses_main", minutes: false })

    test("no meeting starts while a call is being connected or is on", async () => {
      const voice = await boot({})
      const calling = voice.start()
      expect(await sit(voice)).toMatchObject(refused("call"))
      const call = await calling
      expect(call.callID).toBeDefined()
      expect(await sit(voice)).toMatchObject(refused("call"))
      await voice.stop(call.callID)
      expect(await sit(voice)).toMatchObject({ phase: "listening" })
      expect(hex.read().ran).toEqual(["record"])
    })

    test("nothing is read aloud or tried while a meeting is on", async () => {
      const voice = await boot({})
      await sit(voice)
      expect(await voice.read("msg_1", "read_1")).toMatchObject({ started: false, code: "inMeeting" })
      const { lists } = (await voice.lists()) as { lists: { speech: { id: string }[] } }
      if (lists.speech[0])
        expect(await voice.preview({ voice: lists.speech[0].id, text: "hi", readID: "read_2" })).toMatchObject({
          code: "inMeeting",
        })
      await leave(voice)
      expect(await voice.read("msg_1", "read_3")).not.toMatchObject({ code: "inMeeting" })
    })

    test("a call that could not be made leaves a meeting free to start", async () => {
      const voice = await boot({}, {})
      expect((await voice.start()).failed).toBe("not_signed_in")
      expect(await sit(voice)).toMatchObject({ phase: "listening" })
    })

    test("no call starts while a meeting is starting, on or wrapping up", async () => {
      const voice = await boot({})
      const other = await boot({})
      const sitting = sit(voice)
      expect(await other.start()).toMatchObject(noCall)
      expect(await sitting).toMatchObject({ phase: "listening" })
      expect(await voice.start()).toMatchObject(noCall)
      const leaving = leave(voice)
      expect(await voice.start()).toMatchObject(noCall)
      await leaving
      expect((await voice.start()).callID).toBeDefined()
    })

    test("of two meetings asked for at once, one starts", async () => {
      const voices = [await boot({}), await boot({})]
      const [first, second] = await Promise.all(voices.map(sit))
      expect(first).toMatchObject({ phase: "listening" })
      expect(second).toMatchObject(refused("meeting"))
      expect(hex.read().ran).toEqual(["record"])
    })

    test("a call asked for as the plugin takes a recorded meeting up again is refused", async () => {
      const voice = await boot({})
      await sit(voice)
      await voice.dispose()
      const again = await boot({}, undefined, undefined, voice)
      expect(await again.start()).toMatchObject(noCall)
    })
  })

  test("the status names the audio helper for an interface that cannot look for it", async () => {
    const before = process.env.OPENCODE_SAYSO_HOST
    try {
      const voice = await boot({})
      process.env.OPENCODE_SAYSO_HOST = import.meta.path
      expect(await voice.status()).toMatchObject({ signedIn: true, helper: import.meta.path })
      process.env.OPENCODE_SAYSO_HOST = path.join(os.tmpdir(), "no-such-opencode-sayso-host")
      const missing = await voice.status()
      expect(missing.helper).toBeUndefined()
      expect(missing.helperMissing).toContain("There is no audio helper")
    } finally {
      if (before === undefined) delete process.env.OPENCODE_SAYSO_HOST
      else process.env.OPENCODE_SAYSO_HOST = before
    }
  })

  describe("failures", () => {
    test("no key: the call does not start and says how to add one", async () => {
      const voice = await boot({}, {})
      expect(await voice.status()).toMatchObject({ signedIn: false })
      const result = await voice.start()
      expect(result.failed).toBe("not_signed_in")
      expect(result.message).toContain("Run /connect, choose xAI, and paste the key")
      expect(grok.authorizations).toEqual([])
      expect(voice.events).toEqual([])
    })

    test("a wrong key: a clear refusal without the key, and nothing left running", async () => {
      const voice = await boot({}, { Grok: "sk-wrong-9876543210" })
      const result = await voice.start()
      expect(result.failed).toBe("rejected")
      expect(result.message).toBe("Grok rejected the key or sign-in (401): Invalid API key [redacted]")
      expect((await voice.status()).callID).toBeUndefined()
      expect(voice.states()).toEqual([])
      expect(await logs()).not.toContain("sk-wrong-9876543210")
    })

    test("a key that cannot do voice is passed over for one that can", async () => {
      grok.stop()
      grok = mockGrok({ keys: [KEY], unsupported: ["sk-chat-only"] })
      const voice = await boot({}, { Grok: "sk-chat-only", Gateway: KEY })
      const call = await voice.start()
      expect(call.voice).toBe("claudia")
      expect(grok.authorizations.filter((value, index, all) => all.indexOf(value) === index)).toEqual([
        "Bearer sk-chat-only",
        `Bearer ${KEY}`,
      ])
      expect(await logs()).toContain('"connection":"Gateway"')
    })

    test("the connection option names the one key to use", async () => {
      grok.stop()
      grok = mockGrok({ keys: [KEY], unsupported: ["sk-chat-only"] })
      const pinned = await boot({ connection: "Gateway" }, { Grok: "sk-chat-only", Gateway: KEY })
      expect((await pinned.start()).voice).toBe("claudia")
      expect(grok.authorizations).toEqual([`Bearer ${KEY}`])
      const missing = await boot({ connection: "Nope" }, { Grok: KEY })
      expect((await missing.start()).message).toContain('no usable connection named "Nope"')
    })

    test("an unreachable gateway: the call does not start and says so", async () => {
      const port = closedPort()
      const voice = await boot({ baseURL: `http://127.0.0.1:${port}/v1` })
      const result = await voice.start()
      expect(result.failed).toBe("rejected")
      expect(result.message).toStartWith(`Cannot reach Grok at 127.0.0.1:${port}: `)
      expect((await voice.status()).callID).toBeUndefined()
    })

    test("Grok closing a call that may not be connected again ends it with the reason and frees the relay", async () => {
      LIMITS.reconnects = 0
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      grok.drop(1011, "upstream account failed")
      await eventually(() => voice.states().length === 1, "the call to end")
      expect(voice.states()).toEqual([
        {
          callID: call.callID,
          state: "error",
          message: "The connection to Grok dropped: upstream account failed (1011)",
          code: "dropped",
          detail: "upstream account failed (1011)",
        },
      ])
      await eventually(() => audio.closed, "the helper's link to close")
      expect(await listening(call.url)).toBe(false)
      expect((await voice.status()).callID).toBeUndefined()
      expect(await voice.stop(call.callID)).toEqual({ stopped: false })
    })

    test("the helper crashing ends the call and hangs up on Grok", async () => {
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      const before = grok.microphone()
      audio.socket.close()
      await eventually(() => voice.states().length === 1, "the call to end")
      expect(voice.states()).toEqual([
        { callID: call.callID, state: "error", message: "The audio helper disconnected", code: "helper-lost" },
      ])
      expect(await listening(call.url)).toBe(false)
      expect((await voice.status()).callID).toBeUndefined()
      // Grok's side is closed too: nothing sent now arrives.
      grok.emit({ type: "ping" })
      await Bun.sleep(30)
      expect(grok.microphone()).toBe(before)
    })

    test("a killed terminal window: the call is ended when its heartbeats stop", async () => {
      Object.assign(LIMITS, { orphanAfter: 120, sweepEvery: 20 })
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      // Heartbeats keep it alive well past the limit.
      const beating = setInterval(() => void voice.alive(call.callID), 30)
      await Bun.sleep(300)
      clearInterval(beating)
      expect(voice.states()).toEqual([])
      await eventually(() => voice.states().length === 1, "the abandoned call to end")
      expect(voice.states()).toEqual([
        { callID: call.callID, state: "closed", message: "The window that started the call closed", code: "abandoned" },
      ])
      await eventually(() => audio.closed, "the helper's link to close")
      expect(await listening(call.url)).toBe(false)
      expect(await voice.alive(call.callID)).toEqual({ active: false })
    })

    test("reloading the plugin ends the call", async () => {
      const voice = await boot({})
      const call = await voice.start()
      await voice.dispose()
      expect(voice.states()).toEqual([
        { callID: call.callID, state: "closed", message: "The plugin reloaded", code: "reloaded" },
      ])
      expect(await listening(call.url)).toBe(false)
    })
  })

  describe("a connection to Grok that drops", () => {
    test("is made again in the same call, which keeps its audio link and what was said", async () => {
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      grok.said("把测试跑一遍。")
      grok.reply("好的，这就去。", 0.1)
      await eventually(() => voice.finals().length === 2, "both turns")
      // They were in the middle of saying something.
      grok.emit({ type: "input_audio_buffer.speech_started", item_id: "u9" })
      grok.emit({ type: "conversation.item.input_audio_transcription.updated", item_id: "u9", transcript: "还有" })
      await eventually(() => voice.events.some(([, data]) => data.text === "还有"), "the partial words")

      grok.drop(1011, `upstream failure for ${KEY}`)
      await eventually(() => links(voice).length === 2, "the connection to be made again")
      expect(links(voice)).toEqual([
        { callID: call.callID, state: "reconnecting", detail: "upstream failure for [redacted] (1011)" },
        { callID: call.callID, state: "restored" },
      ])
      expect(voice.states()).toEqual([])
      expect(await voice.alive(call.callID)).toEqual({ active: true })
      expect(grok.authorizations).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}`])
      expect(voice.finals()).toEqual(["user: 把测试跑一遍。", "assistant: 好的，这就去。", "user: 还有"])

      // The new connection is told the call so far, as quoted records, and what happened.
      const update = await grok.until("session.update", 2)
      expect((update.session as { voice: string }).voice).toBe("claudia")
      expect(instructions(update)).toContain("This call so far, after your earlier calls with this user")
      expect(instructions(update)).toContain('{"role":"user","text":"把测试跑一遍。"}')
      expect(instructions(update)).toContain('{"role":"assistant","text":"好的，这就去。"}')
      await grok.until("response.create")
      const [told, request] = since()
      expect(text(told)).toContain("[coding session] The connection carrying this call dropped for a moment")
      expect(request).toEqual({ type: "response.create" })

      // The same helper goes on: nothing it was playing is dropped, and its audio arrives again.
      expect(audio.closed).toBe(false)
      expect(audio.clears).toBe(0)
      const before = grok.microphone()
      audio.socket.send(new Uint8Array(960))
      await eventually(() => grok.microphone() === before + 960, "microphone audio on the new connection")
      grok.reply("线路断了一下，我回来了。", 0.1)
      await eventually(() => audio.audio === 9_600, "speaker audio from the new connection")

      const written = await logs()
      expect(written).toContain('"type":"dropped"')
      expect(written).toContain('"type":"reconnected"')
      expect(written).not.toContain(KEY)
      expect(await voice.stop(call.callID)).toEqual({ stopped: true })
      expect(await listening(call.url)).toBe(false)
    })

    // 11:17:05 to 11:17:24 of the call of 25 December: a result was being read out when the
    // connection failed. The rest of it was thrown away, and he was asked to repeat himself.
    test("lets what had arrived be heard to the end, and says nothing of it when nothing was lost", async () => {
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      grok.said("结果怎么样？")
      grok.reply("找到原因了，不是声音播错，也不是旧录音。", 2.5)
      await eventually(() => audio.audio === 120_000, "the whole reply at the helper")
      await Bun.sleep(300)

      grok.drop()
      await eventually(() => links(voice).length === 2, "the connection to be made again")
      expect(audio.clears).toBe(0)
      // Still being heard, so not yet in the transcript, and the new connection keeps quiet for it.
      expect(voice.finals()).toEqual(["user: 结果怎么样？"])
      await Bun.sleep(200)
      expect(since()).toEqual([])
      await eventually(() => voice.finals().length === 2, "the reply to have been heard", 4_000)
      expect(voice.finals()[1]).toBe("assistant: 找到原因了，不是声音播错，也不是旧录音。")
      // Grok is told, for itself only: nobody is asked to say anything again.
      const [told, ...more] = since()
      expect(text(told)).toContain("[background] The connection carrying this call dropped for a moment")
      expect(text(told)).toContain("The user missed nothing, so do not mention it.")
      expect(text(told)).toContain("找到原因了，不是声音播错，也不是旧录音。")
      expect(text(told)).toContain("A permission request is decided on screen only")
      expect(more).toEqual([])
      expect(await logs()).toContain('"type":"resumed","spoken":false,"owed":0')
    })

    test("tells a result again whose reply had not all arrived, and stops what was playing when the user speaks", async () => {
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      grok.said("跑一遍测试。")
      grok.emit({ type: "response.created", response: { id: "r1" } })
      grok.emit({
        type: "response.function_call_arguments.done",
        response_id: "r1",
        call_id: "c1",
        name: "main_send",
        arguments: "{}",
      })
      grok.emit({ type: "response.done", response: { id: "r1", status: "completed" } })
      await eventually(() => voice.prompts.length === 1, "the request")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      await grok.until("response.create")
      grok.reply("好的，交给它了。", 0.01)
      voice.session("text.ended", { text: "🔊 测试跑完了，五十七个全部通过。\n\n细节见上。" })
      voice.session("execution.succeeded")
      await grok.until("response.create", 2)
      const answer = text(since().at(-2) ?? {})
      expect(answer).toContain("[coding session] The coding session answered")
      expect(answer).toContain("Read this to the user as it is written")
      expect(answer).toContain("测试跑完了，五十七个全部通过。")
      expect(answer).not.toContain("细节见上")
      // Half of the reply that reads it out arrives, and then the connection fails.
      grok.emit({ type: "response.created", response: { id: "r3" } })
      grok.emit({
        type: "response.output_audio_transcript.delta",
        response_id: "r3",
        item_id: "r3",
        delta: "测试跑完了，",
      })
      grok.emit({
        type: "response.output_audio.delta",
        response_id: "r3",
        item_id: "r3",
        delta: Buffer.alloc(192_000, 1).toString("base64"),
      })
      await eventually(() => audio.audio >= 192_000, "the half at the helper")
      grok.drop()
      await eventually(() => links(voice).length === 2, "the connection to be made again")
      expect(audio.clears).toBe(0)

      // The user speaks into what is still playing: it stops, and the transcript keeps what was heard:
      // some of it, since four seconds of sound carry six characters, and not all of it.
      await Bun.sleep(900)
      grok.emit({ type: "input_audio_buffer.speech_started", item_id: "u2" })
      await eventually(() => audio.clears === 1, "the helper to stop playing")
      await eventually(() => voice.finals().length === 3, "what was heard of the half")
      const heard = voice.finals()[2].replace("assistant: ", "")
      expect("测试跑完了，").toStartWith(heard)
      expect(heard.length).toBeGreaterThan(0)
      expect(heard.length).toBeLessThan("测试跑完了，".length)
      grok.emit({ type: "input_audio_buffer.speech_stopped", item_id: "u2" })
      grok.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "" })

      // The drop is mentioned, because a reply broke off, and the result is owed again.
      await grok.until("response.create", 3)
      const again = since().map(text).join("\n")
      expect(again).toContain(
        "Tell the user in one short sentence that the line dropped for a moment and you are back.",
      )
      expect(again).not.toContain("may have to repeat")
      expect(again.match(/The coding session answered/g)).toHaveLength(1)
      expect(again).toContain("测试跑完了，五十七个全部通过。")
      expect(await logs()).toContain('"type":"resumed","spoken":true,"owed":1')
    })

    test("leaves nothing of the old connection to act on: no request, no answer, no errand", async () => {
      const voice = await boot({}, undefined, [{ id: "per_1", action: "shell", resources: ["rm -rf build"] }])
      const call = await voice.start()
      await helper(call)
      // The user is told of the request and says yes to it, all on the first connection.
      grok.said("有什么要我批准的吗？")
      grok.emit({ type: "response.created", response: { id: "r1" } })
      grok.emit({
        type: "response.function_call_arguments.done",
        response_id: "r1",
        call_id: "c1",
        name: "main_permissions",
        arguments: "{}",
      })
      grok.emit({ type: "response.done", response: { id: "r1", status: "completed" } })
      await grok.until("response.create")
      grok.reply("它想删除 build 目录，可以吗？", 0.01)
      await Bun.sleep(600)
      grok.said("可以。")
      await eventually(() => voice.finals().includes("user: 可以。"), "the answer")
      grok.emit({ type: "response.created", response: { id: "r0" } })
      grok.emit({
        type: "response.function_call_arguments.done",
        response_id: "r0",
        call_id: "c0",
        name: "main_permission_reply",
        arguments: JSON.stringify({ requestID: "per_1", decision: "once" }),
      })
      grok.emit({ type: "response.done", response: { id: "r0", status: "completed" } })
      await eventually(() => grok.received.some((item) => text(item).includes("Unknown tool")), "no such tool")
      expect(voice.replies).toEqual([])

      grok.drop()
      await eventually(() => links(voice).length === 2, "the connection to be made again")
      await grok.until("response.create", 2)
      grok.reply("线路断了一下，我回来了。", 0.01)
      // Then the request is put to the user again, on the new connection.
      await eventually(
        () =>
          since()
            .map(text)
            .join("\n")
            .includes("[coding session] The coding session is still waiting for permission for"),
        "the request told of again",
      )
      // Grok answers our message by acting, as if the old answer still stood, and by sending work.
      grok.emit({ type: "response.created", response: { id: "r2" } })
      grok.emit({
        type: "response.function_call_arguments.done",
        response_id: "r2",
        call_id: "c2",
        name: "main_permission_reply",
        arguments: JSON.stringify({ requestID: "per_1", decision: "once" }),
      })
      grok.emit({
        type: "response.function_call_arguments.done",
        response_id: "r2",
        call_id: "c3",
        name: "main_send",
        arguments: JSON.stringify({ text: "删除 build 目录。" }),
      })
      grok.emit({ type: "response.done", response: { id: "r2", status: "completed" } })
      await eventually(
        () => since().filter((sent) => (sent.item as { type?: string })?.type === "function_call_output").length === 2,
        "both refusals",
      )
      for (const sent of since().filter((item) => (item.item as { type?: string })?.type === "function_call_output"))
        expect(text(sent)).toContain("Not carried out: the user did not ask for this")
      expect(voice.replies).toEqual([])
      expect(voice.prompts).toEqual([])
    })

    test("and cannot be made again ends the call, saying both", async () => {
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      grok.next(503)
      grok.drop(1011, "upstream failure")
      await eventually(() => voice.states().length === 1, "the call to end")
      const detail =
        "upstream failure (1011). Connecting again failed: Grok refused the call (503): The service is unavailable"
      expect(voice.states()).toEqual([
        {
          callID: call.callID,
          state: "error",
          message: `The connection to Grok dropped: ${detail}`,
          code: "dropped",
          detail,
        },
      ])
      expect(links(voice).map((link) => link.state)).toEqual(["reconnecting"])
      await eventually(() => audio.closed, "the helper's link to close")
      expect(await listening(call.url)).toBe(false)
    })

    test("is made again only so many times in a call", async () => {
      LIMITS.reconnects = 1
      const voice = await boot({})
      const call = await voice.start()
      await helper(call)
      grok.drop(1011, "first")
      await eventually(() => links(voice).length === 2, "the connection to be made again")
      grok.drop(1011, "second")
      await eventually(() => voice.states().length === 1, "the call to end")
      expect(voice.states()[0]).toMatchObject({ state: "error", code: "dropped", detail: "second (1011)" })
      expect(links(voice)).toHaveLength(2)
      expect(grok.authorizations).toHaveLength(2)
    })

    test("while the call is hung up: the new connection is given up and nothing is left", async () => {
      const voice = await boot({})
      const call = await voice.start()
      const audio = await helper(call)
      grok.next("silent")
      grok.drop()
      await eventually(() => links(voice).length === 1, "the reconnection to begin")
      await eventually(() => grok.authorizations.length === 2, "the new connection")
      expect(await voice.stop(call.callID)).toEqual({ stopped: true })
      expect(voice.states()).toEqual([{ callID: call.callID, state: "closed" }])
      await eventually(() => audio.closed, "the helper's link to close")
      expect(await listening(call.url)).toBe(false)
      await Bun.sleep(50)
      expect(links(voice)).toHaveLength(1)
      expect((await voice.status()).callID).toBeUndefined()
    })

    test("after the goodbye just ends the call", async () => {
      const voice = await boot({})
      const call = await voice.start()
      await helper(call)
      grok.said("好的，挂了吧，再见。")
      grok.emit({ type: "response.created", response: { id: "r1" } })
      grok.emit({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "r1", delta: "再见。" })
      grok.emit({
        type: "response.output_audio.delta",
        response_id: "r1",
        item_id: "r1",
        delta: Buffer.alloc(96_000).toString("base64"),
      })
      grok.emit({
        type: "response.function_call_arguments.done",
        response_id: "r1",
        call_id: "c1",
        name: "end_call",
        arguments: "{}",
      })
      await eventually(
        () => voice.events.some(([name, data]) => name === "activity" && data.busy === false),
        "the goodbye",
      )
      grok.drop()
      await eventually(() => voice.states().length === 1, "the call to end")
      expect(voice.states()).toEqual([
        { callID: call.callID, state: "closed", message: "Ended by voice", code: "voice" },
      ])
      expect(links(voice)).toEqual([])
      expect(grok.authorizations).toHaveLength(1)
    })
  })

  test("the key never leaves the server: not in results, events, error text, transcripts, tool calls or the call log", async () => {
    const voice = await boot({})
    const call = await voice.start()
    await helper(call)
    grok.emit({ type: "error", error: { message: `rate limit for ${KEY}` } })
    await eventually(() => voice.notices().length === 1, "the notice")
    expect(voice.notices()).toEqual(["rate limit for [redacted]"])

    // Everything else Grok can put text into: what was said, what a tool is asked, why a reply failed.
    grok.said(`我的 key 是 ${KEY}`)
    grok.emit({ type: "response.created", response: { id: "r1" } })
    grok.emit({
      type: "response.output_audio_transcript.delta",
      response_id: "r1",
      item_id: "r1",
      delta: `记下了 ${KEY}`,
    })
    grok.emit({
      type: "response.output_audio.delta",
      response_id: "r1",
      item_id: "r1",
      delta: Buffer.alloc(480).toString("base64"),
    })
    grok.emit({ type: "response.output_audio_transcript.done", item_id: "r1", transcript: `记下了 ${KEY}` })
    grok.emit({ type: "response.done", response: { id: "r1", status: "completed" } })
    await eventually(() => voice.finals().length === 2, "both turns")
    expect(voice.finals()).toEqual(["user: 我的 key 是 [redacted]", "assistant: 记下了 [redacted]"])

    grok.said("用它。")
    grok.emit({ type: "response.created", response: { id: "r2" } })
    grok.emit({
      type: "response.function_call_arguments.done",
      response_id: "r2",
      call_id: `c ${KEY}`,
      name: "main_send",
      arguments: JSON.stringify({ note: `Use the key ${KEY}` }),
    })
    grok.emit({ type: "response.done", response: { id: "r2", status: "completed" } })
    await eventually(() => voice.prompts.length === 1, "the task")
    expect(voice.prompts[0].text).toBe("用它。\n\nGrok 注：Use the key [redacted]")
    // The reply to the tool's result fails, three times over, each time naming the key.
    for (let attempt = 1; attempt <= 3; attempt++) {
      // oxlint-disable-next-line no-await-in-loop
      await grok.until("response.create", attempt)
      grok.emit({ type: "response.created", response: { id: `f${attempt}` } })
      grok.emit({
        type: "response.done",
        response: { id: `f${attempt}`, status: "failed", status_details: { error: { message: `quota of ${KEY}` } } },
      })
    }
    await eventually(() => voice.notices().length === 2, "the failure notice")
    expect(voice.notices()[1]).toBe(
      "Grok could not answer: quota of [redacted]. Say it again, or hang up and call back.",
    )
    expect(JSON.stringify(grok.received)).not.toContain(KEY)

    LIMITS.reconnects = 0
    grok.drop(1011, `account ${KEY} suspended`)
    await eventually(() => voice.states().length === 1, "the call to end")
    expect(voice.states()[0].message).toBe("The connection to Grok dropped: account [redacted] suspended (1011)")
    const written = await logs()
    expect(JSON.stringify([call, voice.events, voice.prompts, [...voice.storage]]) + written).not.toContain(KEY)
    expect(written).toContain('"type":"start"')
    expect(written).toContain('"type":"tool"')
    expect(call.token).not.toBe(KEY)
  })

  /** A call in direct mode, with no hold to wait out unless the test is about the hold. */
  const direct = async (options: Record<string, unknown> = {}) => {
    const voice = await boot({ mode: undefined, hold: 20, ...options })
    const call = await voice.start()
    return { voice, call, audio: await helper(call) }
  }
  /** What the plugin asked Grok to say, word for word. */
  const forced = () =>
    grok.received
      .filter((sent) => (sent.item as { type?: string } | undefined)?.type === "force_message")
      .map((sent) => (sent.item as { content: { text: string }[] }).content[0].text)
  const cancelled = () =>
    grok.received.filter((sent) => sent.type === "response.cancel").map((sent) => sent.response_id)
  /** Grok starts an answer of its own, as it does to everything it hears. */
  const answers = (id: string) => {
    grok.emit({ type: "response.created", response: { id, status: "in_progress" } })
    grok.emit({ type: "response.output_audio_transcript.delta", response_id: id, item_id: id, delta: "好的，我来。" })
    grok.emit({
      type: "response.output_audio.delta",
      response_id: id,
      item_id: id,
      delta: Buffer.alloc(48_000, 1).toString("base64"),
    })
  }

  const grokFirst = (more: Record<string, unknown> = {}) => ({
    engines: [{ kind: "grok", baseURL: grok.baseURL, ...more }, { kind: "local" }],
  })

  describe("local voice", () => {
    /** Keys the gateway has no Grok account for; a test puts one there to use up the quota. */
    let exhausted: string[]
    let local: ReturnType<typeof fakeLocal>
    const fakes: ReturnType<typeof fakeLocal>[] = []
    const fake = (behaviour?: string) => {
      local = fakeLocal(behaviour)
      fakes.push(local)
      return local
    }
    const bootLocal = (options: Record<string, unknown> = {}, keys?: Record<string, string>) =>
      boot({ mode: "direct", log: false, silence: 300, hold: 100, ...local.options, ...options }, keys)
    /** A call on the local engine by choice. */
    const alone = { engines: [{ kind: "local" }] }

    beforeEach(() => {
      exhausted = []
      grok.stop()
      grok = mockGrok({ keys: [KEY], paused: exhausted })
      fake()
    })
    afterEach(async () => {
      await Promise.all(disposers.splice(0).map((dispose) => dispose()))
      for (const each of fakes.splice(0)) each.stop()
    })

    /** The user says something into the microphone, and the recognizer takes it for `words`. */
    function says(audio: Awaited<ReturnType<typeof helper>>, words: string) {
      local.transcripts.push(words)
      const pcm = Buffer.concat([sound(400), quiet(400)])
      for (let at = 0; at < pcm.length; at += 960) audio.socket.send(pcm.subarray(at, at + 960))
    }
    const gone = () => eventually(() => !local.running(), "the text-to-speech service to be gone")

    test("takes over when the gateway has no Grok account, says so, and is gone after the call", async () => {
      exhausted.push(KEY)
      const voice = await bootLocal()
      const call = await voice.start()
      expect(call).toMatchObject({ voice: "Qwen3-TTS", mode: "direct", using: { engine: "Local", voice: "Qwen3-TTS" } })
      expect(call).toMatchObject({
        switched: true,
        fallbacks: [{ list: "engines", code: "unreachable", from: "Grok", to: "Local" }],
      })
      expect(call).toMatchObject({ notices: [], codes: ["localUnreachable"] })
      const audio = await helper(call)
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0]).toMatchObject({ sessionID: "ses_main", text: "帮我跑一遍测试。" })
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "🔊 测试都通过了。" })
      await eventually(() => audio.audio === 9_600, "the passage at the helper")
      expect(JSON.parse(local.asked()[0])).toEqual({ text: "测试都通过了。", language: "auto" })
      expect(await voice.settings(call.callID, { speed: 1.2 })).toEqual({ applied: true })
      expect(await voice.settings(call.callID, { language: "zh" })).toEqual({ applied: true })
      expect(local.running()).toBe(true)
      await voice.stop(call.callID)
      await gone()
    })

    /** The settings page, saving through its own code. */
    const settingsPage = async (voice: Awaited<ReturnType<typeof bootLocal>>) => {
      const page = new Page({ call: (method, input) => voice.call(method, input) as never, now: Date.now }, () => {})
      await page.refresh(true)
      return page
    }
    /** Moves the engine at `from` up by one, as the arrows of its card do. */
    const raise = async (voice: Awaited<ReturnType<typeof bootLocal>>, from = 1) => {
      const page = await settingsPage(voice)
      expect(await page.move("engines", page.data!.lists.engines[from].id!, -1)).toBe(true)
    }
    const usings = (voice: Awaited<ReturnType<typeof bootLocal>>) =>
      voice.events.filter(([name]) => name === "using").map(([, data]) => data)
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- reads the Grok of each test
    const both = () => [{ kind: "local" }, { kind: "grok", baseURL: grok.baseURL }]

    test("goes over to Grok during the call when Grok is put first, and lets the local voice go", async () => {
      const voice = await bootLocal({ engines: both() })
      const call = await voice.start()
      const audio = await helper(call)
      await raise(voice)
      await eventually(() => links(voice).length === 1, "the change")
      expect(links(voice)[0]).toMatchObject({ state: "restored", engine: "cloud", switched: false })
      expect(links(voice)[0].voice).toBeTruthy()
      expect(usings(voice).find((each) => each.switching)).toMatchObject({ switching: "Grok" })
      expect(usings(voice).at(-1)).toMatchObject({ engine: "Grok", moved: true })
      await gone()
      grok.said("帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(audio.closed).toBe(false)
      expect(voice.states()).toEqual([])
      await voice.stop(call.callID)
    })

    test("goes over to the local voice during the call when it is put first", async () => {
      const voice = await bootLocal({ engines: both().toReversed() })
      const call = await voice.start()
      const audio = await helper(call)
      await raise(voice)
      await eventually(() => links(voice).length === 1, "the change")
      expect(links(voice)[0]).toMatchObject({ state: "restored", engine: "local" })
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0]).toMatchObject({ text: "帮我跑一遍测试。" })
      await voice.stop(call.callID)
      await gone()
    })

    test("leaves no change of engine shown when the order changes while a hung-up call reads", async () => {
      const voice = await bootLocal({ engines: both() })
      const call = await voice.start()
      const audio = await helper(call)
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "🔊 " + "测试都通过了。".repeat(20) })
      await eventually(() => audio.audio > 0, "the passage at the helper")
      expect(await voice.call("stop", { callID: call.callID, finish: true })).toMatchObject({ reading: true })
      await raise(voice)
      await Bun.sleep(100)
      expect(usings(voice).filter((each) => each.switching)).toEqual([])
      expect(grok.received).toEqual([])
      await voice.stop(call.callID)
      await gone()
    })

    const played = async (voice: Awaited<ReturnType<typeof bootLocal>>, more: Record<string, unknown> = {}) => {
      const readID = `read_${voice.events.length}_${Math.random()}`
      if (!voice.context.length)
        voice.context.push({ id: "msg_1", type: "assistant", content: [{ type: "text", text: "好了。" }] })
      const link = await voice.call("read", { sessionID: "ses_main", messageID: "msg_1", readID, ...more })
      const audio = await helper(link as never)
      const told = () => voice.events.filter(([name, data]) => name === "reading" && data.readID === readID)
      return {
        readID,
        audio,
        told: () => told().map(([, data]) => [data.state, data.code].filter(Boolean).join(" ")),
        done: () => eventually(() => told().some(([, data]) => data.state === "done"), "the reading"),
      }
    }
    describe("an answer played with no call on", () => {
      test("is said by Grok's text-to-speech in the voice and at the speed set, when Grok is the engine", async () => {
        const voice = await bootLocal(grokFirst({ voice: "ara" }))
        const heard = await played(voice, { speed: 1.2 })
        await heard.done()
        expect(grok.spoken).toEqual([
          {
            text: "好了。",
            voice_id: "ara",
            language: "auto",
            speed: 1.2,
            output_format: { codec: "pcm", sample_rate: 24_000 },
          },
        ])
        expect(heard.audio.audio).toBe(9_600)
        expect(heard.told()).toEqual(["playing", "done"])
        // No realtime session, and nothing loaded on this computer.
        expect(grok.received).toEqual([])
        expect(local.started()).toBe(false)
      })

      test("is said by the engine named, whatever the order", async () => {
        const voice = await bootLocal(grokFirst())
        const { lists } = (await voice.lists()) as { lists: { engines: { id: string }[] } }
        const heard = await played(voice, { engine: lists.engines[1].id })
        await heard.done()
        expect(grok.spoken).toEqual([])
        expect(local.asked()).toHaveLength(1)
      })

      test("is said in the fallback voice when Grok does not offer the one chosen", async () => {
        const voice = await bootLocal(grokFirst({ voice: "nobody" }))
        const heard = await played(voice)
        await heard.done()
        expect(grok.spoken.map((each) => each.voice_id)).toEqual(["nobody", "eve"])
        expect(heard.told()).toEqual(["playing", "done"])
      })

      test("is read by the local voice, which is said, when Grok cannot be reached", async () => {
        exhausted.push(KEY)
        const voice = await bootLocal(grokFirst())
        for (const _ of [1, 2]) {
          // oxlint-disable-next-line no-await-in-loop -- Grok is asked again at the next press
          const heard = await played(voice)
          // oxlint-disable-next-line no-await-in-loop
          await heard.done()
          expect(heard.told()).toEqual(["standIn grokDown", "playing", "done"])
        }
        expect(local.asked()).toHaveLength(2)
        expect(grok.authorizations).toHaveLength(2)
      })

      test("stops asking Grok when it is stopped", async () => {
        grok.endless()
        const voice = await bootLocal(grokFirst())
        const heard = await played(voice)
        await eventually(() => heard.audio.audio > 0, "the first sound")
        await voice.unread(heard.readID)
        await eventually(() => grok.abandoned() === 1, "the request to be given up")
        expect(heard.told()).toEqual(["playing", "stopped"])
      })
    })

    test("stays on the engine pinned for calls, whatever is put first", async () => {
      const voice = await bootLocal({ engines: both() })
      const page = await settingsPage(voice)
      const call = await voice.start({ engine: page.data!.lists.engines[0].id! })
      await raise(voice)
      await Bun.sleep(100)
      expect(usings(voice).filter((each) => each.switching || each.moved)).toEqual([])
      expect(links(voice)).toEqual([])
      await voice.stop(call.callID)
      await gone()
    })

    test("stays on the engine it is on, and says why, when the one chosen cannot be reached", async () => {
      exhausted.push(KEY)
      const voice = await bootLocal({ engines: both() })
      const call = await voice.start()
      const audio = await helper(call)
      await raise(voice)
      await eventually(() => usings(voice).some((each) => each.fallback), "the refusal")
      expect(usings(voice).at(-1)).toMatchObject({
        engine: "Local",
        fallback: { list: "engines", code: "unreachable", from: "Grok", to: "Local" },
      })
      expect(usings(voice).at(-1)).not.toHaveProperty("switching")
      expect(links(voice)).toEqual([])
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      await voice.stop(call.callID)
      await gone()
    })

    test("says a voice chosen on the settings page to the call that is on", async () => {
      const voice = await bootLocal({
        ...alone,
        speech: [
          { ...local.options.speech[0], name: "First" },
          { ...local.options.speech[0], name: "Second", enabled: false },
        ],
      })
      const call = await voice.start()
      const page = await settingsPage(voice)
      expect(await page.use("speech", page.data!.lists.speech[1].id!)).toBe(true)
      await eventually(() => usings(voice).some((each) => each.voice === "Second"), "the voice")
      expect(usings(voice).at(-1)).toMatchObject({ callID: call.callID, engine: "Local", voice: "Second" })
      await voice.stop(call.callID)
      await gone()
    })

    test("leaves the call alone when only the engines behind the first change places", async () => {
      const voice = await bootLocal({
        engines: [...both(), { kind: "grok", name: "Other", baseURL: grok.baseURL }],
      })
      const call = await voice.start()
      await raise(voice, 2)
      await Bun.sleep(800)
      expect(usings(voice)).toEqual([])
      expect(links(voice)).toEqual([])
      expect(grok.authorizations).toEqual([])
      await voice.stop(call.callID)
      await gone()
    })

    test("says which it was when it takes over: a used-up quota, or no key", async () => {
      grok.stop()
      grok = mockGrok({ keys: [KEY], used: [KEY] })
      const spent = await bootLocal()
      expect(await spent.start()).toMatchObject({ engine: "local", codes: ["localQuota"] })
      await spent.dispose()
      await gone()
      const keyless = await bootLocal({}, {})
      expect(await keyless.start()).toMatchObject({ engine: "local", codes: ["localKeyless"] })
    })

    for (const status of [401, 403]) {
      test(`does not take over for a key that is turned away with ${status}`, async () => {
        grok.next(status)
        const voice = await bootLocal()
        const result = await voice.start()
        expect(result.failed).toBe("rejected")
        expect(result.message).toContain(`rejected the key or sign-in (${status})`)
        expect(local.started()).toBe(false)
      })
    }

    test("leaves the refusal as it is when the local engine is switched off", async () => {
      exhausted.push(KEY)
      const voice = await bootLocal({
        engines: [
          { kind: "grok", baseURL: grok.baseURL },
          { kind: "local", enabled: false },
        ],
      })
      const result = await voice.start()
      expect(result.failed).toBe("rejected")
      expect(result.message).toStartWith("The gateway has no Grok account free.")
      expect(result.message).not.toContain("local")
      expect(local.started()).toBe(false)
    })

    test("is used instead of Grok when it is first, with no key at all, and that is no fallback", async () => {
      const voice = await bootLocal(alone, {})
      expect(await voice.status()).toMatchObject({ signedIn: true })
      const call = await voice.start()
      expect(call).toMatchObject({ engine: "local", switched: false, fallbacks: [] })
      expect(call.notices).toEqual([])
      expect(grok.authorizations).toEqual([])
      await voice.stop(call.callID)
      await gone()
    })

    test("says that it holds no reading before one is begun", async () => {
      const voice = await bootLocal(alone, {})
      // Without the model nothing can be taken on, and fetching it is not for a test.
      expect(await voice.mine("state")).toMatchObject({ reading: false })
    })

    test("takes no reading of a voice while a call is on", async () => {
      const voice = await bootLocal(alone, {})
      const call = await voice.start()
      expect(await voice.mine("start")).toMatchObject({ reason: "A call is on", busy: true })
      // Another project's copy of the plugin, in the same server.
      const elsewhere = await bootLocal(alone, {})
      expect(await elsewhere.mine("start")).toMatchObject({ reason: "A call is on", busy: true })
      expect(await elsewhere.mine("state")).toMatchObject({ busy: true })
      await voice.stop(call.callID)
      expect(await elsewhere.mine("state")).toMatchObject({ busy: false })
      await gone()
    })

    test("can be the one engine asked for, for one call", async () => {
      const voice = await bootLocal()
      expect(await voice.status()).toMatchObject({ setup: { local: { ready: true } } })
      const call = await voice.start({ engine: "local" })
      expect(call).toMatchObject({ engine: "local", switched: false })
      expect(grok.authorizations).toEqual([])
      await voice.stop(call.callID)
      await gone()
      exhausted.push(KEY)
      expect((await voice.start({ engine: "grok" })).failed).toBe("rejected")
    })

    test("that cannot be reached is refused by name, for the app to say in its own words", async () => {
      const voice = await bootLocal({
        ...alone,
        recognition: [{ kind: "whisper", url: "http://127.0.0.1:1/inference" }],
      })
      expect((await voice.start()).failed).toBe("unavailable")
    })

    test("asked for alone without being set up, the call says what is missing", async () => {
      const voice = await bootLocal({ ...alone, recognition: [] })
      const result = await voice.start()
      expect(result.failed).toBe("unavailable")
      expect(result.data).toEqual({ lack: "noRecognizer" })
      expect(result.message).toContain("No speech recognition is set up.")
      expect(grok.authorizations).toEqual([])
    })

    test("with Grok not connected and nothing to listen with, no call begins and both are said", async () => {
      const voice = await bootLocal({ recognition: [{ kind: "hex", program: "/nowhere/hex" }] }, {})
      // The start is let through, for the server to say what is lacking.
      expect(await voice.status()).toMatchObject({ signedIn: true })
      const result = await voice.start()
      expect(result.failed).toBe("unavailable")
      expect(result.data).toEqual({ lack: "hexPath", keyless: true })
      expect((await voice.status()).callID).toBeUndefined()
      expect(grok.authorizations).toEqual([])
    })

    test("the plugin reloading ends the service", async () => {
      const voice = await bootLocal(alone)
      await voice.start()
      await voice.dispose()
      await gone()
    })

    test("does not start a call without the recognizer", async () => {
      exhausted.push(KEY)
      const voice = await bootLocal({ recognition: [{ kind: "whisper", url: "http://127.0.0.1:1/inference" }] })
      const result = await voice.start()
      expect(result.failed).toBe("unavailable")
      expect(result.message).toContain("The gateway has no Grok account free.")
      expect(result.message).toContain("No speech recognition can be used: whisper: ")
      expect((await voice.status()).callID).toBeUndefined()
    })

    for (const [how, set] of [
      ["does not start", () => (fake("load-error"), {})],
      ["is not set up", () => ({ speech: [] })],
    ] as const) {
      test(`starts a call that listens when speech ${how}, and says that nothing is read aloud`, async () => {
        const voice = await bootLocal({ ...alone, ...set() })
        const call = await voice.start()
        expect(call).toMatchObject({ engine: "local", codes: ["readUnavailable"] })
        const audio = await helper(call)
        says(audio, "帮我跑一遍测试。")
        await eventually(() => voice.prompts.length === 1, "the message")
        await voice.stop(call.callID)
        await gone()
      })
    }

    test("says that the quota is used up, and when it returns, only when the refusal says so", async () => {
      /* oxlint-disable no-await-in-loop -- one case after another */
      for (const how of ["used", "paused", "limited"] as const) {
        grok.stop()
        grok = mockGrok({ keys: [KEY], [how]: [KEY], resetsIn: () => 3_600 })
        for (const recognition of [[{ kind: "whisper", url: "http://127.0.0.1:1/inference" }], []]) {
          const voice = await bootLocal({ recognition })
          const before = Date.now()
          const result = await voice.start()
          expect(result.failed).toBe("unavailable")
          if (how !== "used") {
            expect(result.data).toEqual({ unreachable: true })
            continue
          }
          expect(result.data).toMatchObject({ quota: true })
          const until = (result.data as { until: number }).until
          expect(until).toBeGreaterThanOrEqual(before + 3_600_000)
          expect(until).toBeLessThan(Date.now() + 3_600_000 + 1_000)
        }
      }
      /* oxlint-enable no-await-in-loop */
    })

    test("says the same when the call drops and neither can take it over", async () => {
      const voice = await bootLocal({
        engines: [{ kind: "grok", baseURL: grok.baseURL }, { kind: "local" }],
      })
      const call = await voice.start()
      await helper(call)
      exhausted.push(KEY)
      // The recognizer is gone too.
      local.stop()
      grok.drop()
      await eventually(() => voice.states().length === 1, "the call to end")
      expect(voice.states()[0]).toMatchObject({ state: "error", code: "noGrok" })
      await gone()
    })

    test("keeps the call when a stretch cannot be taken down: it is left out, shown and told", async () => {
      const voice = await bootLocal({ ...alone, hold: 600 })
      const call = await voice.start()
      const audio = await helper(call)
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.drafts().includes("holding 帮我跑一遍测试。"), "the first words")
      local.state.down = true
      says(audio, "再看看日志。")
      await eventually(() => voice.dropped().includes("unheard"), "the stretch to be left out")
      local.state.down = false
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0].text).toBe("帮我跑一遍测试。")
      await eventually(
        () => local.asked().some((line) => line.includes("刚才有一小段没听清，请再说一遍。")),
        "the user to be told",
      )
      expect(voice.notices().join()).toContain("Speech recognition failed: whisper")
      expect(voice.states()).toEqual([])
      says(audio, "再看看日志。")
      await eventually(() => voice.prompts.length === 2, "the next message")
      expect(voice.prompts[1].text).toBe("再看看日志。")
      await voice.stop(call.callID)
      await gone()
    })

    test("does not send what the microphone picks up of its own voice, and says that it left it out", async () => {
      fake("endless")
      const voice = await bootLocal(alone)
      const call = await voice.start()
      const audio = await helper(call)
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "🔊 测试都通过了，一共三百二十个，没有失败的。" })
      await eventually(() => audio.audio > 9_600, "the passage to be sounding")
      // The microphone picks the passage up, and the recognizer takes it down nearly right.
      says(audio, "测试都通过了，一共三百二十个")
      await eventually(() => voice.notices().length === 1, "the notice")
      expect(voice.notices()[0]).toBe(
        "Left out, as the call's own voice was heard saying it: 测试都通过了，一共三百二十个",
      )
      // What the user says over a reading is theirs.
      voice.session("text.ended", { text: "🔊 还有两个警告。" })
      await eventually(() => local.asked().length >= 3, "the next passage")
      says(audio, "警告先不管。")
      await eventually(() => voice.prompts.length === 2, "the next message")
      expect(voice.prompts.map((prompt) => prompt.text)).toEqual(["帮我跑一遍测试。", "警告先不管。"])
      await voice.stop(call.callID)
      await gone()
    })

    test("keeps the call when the text-to-speech service fails, and says so", async () => {
      fake("refuse")
      const voice = await bootLocal(alone)
      const call = await voice.start()
      const audio = await helper(call)
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "🔊 测试都通过了。" })
      const told = () => voice.events.filter(([name]) => name === "notice")
      await eventually(() => told().length > 0, "the notice")
      expect(told()[0][1]).toMatchObject({ code: "readUnavailable" })
      expect(voice.states()).toEqual([])
      await voice.stop(call.callID)
      await gone()
    })

    test("keeps the engine of a call when the lists are edited, and uses the new ones on the next", async () => {
      const voice = await bootLocal()
      const first = await voice.start()
      expect(first).toMatchObject({ using: { engine: "Grok" } })
      const { options } = local
      await voice.save({ engines: [{ kind: "local", name: "Desk" }], ...options, detector: undefined })
      expect(await voice.alive(first.callID)).toEqual({ active: true })
      expect(local.started()).toBe(false)
      expect(await voice.start()).toMatchObject({ using: { engine: "Desk" }, switched: false })
    })

    test("keeps the voice picked in a call with the first cloud engine", async () => {
      const voice = await bootLocal()
      await voice.pick("eve")
      expect((await voice.status()).setup).toMatchObject({ voice: "eve" })
      expect(await voice.start()).toMatchObject({ voice: "eve", using: { voice: "Eve" } })
    })

    test("refuses a save made from lists that have since changed", async () => {
      const voice = await bootLocal(alone)
      const { revision } = await voice.lists()
      const desk = { engines: [{ kind: "local", name: "Desk" }], recognition: [], speech: [] }
      expect(await voice.save(desk, revision)).toMatchObject({ saved: true })
      const other = { engines: [{ kind: "local", name: "Other" }], recognition: [], speech: [] }
      expect(await voice.save(other, revision)).toMatchObject({ saved: false, conflict: true })
      expect(await voice.reset(revision)).toMatchObject({ saved: false, conflict: true })
      expect(await voice.lists()).toMatchObject({ lists: { engines: [{ name: "Desk" }] } })
    })

    test("leaves a passage that was sounding where it is when the local voice takes over, and asks for what was said meanwhile again", async () => {
      const voice = await bootLocal({ engines: [{ kind: "grok", baseURL: grok.baseURL }, { kind: "local" }] })
      const call = await voice.start()
      const audio = await helper(call)
      grok.said("帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "🔊 测试都通过了，一共三百六十四个。" })
      await eventually(() => forced().length === 1, "the passage to be asked for")
      grok.emit({ type: "response.created", response: { id: "r1" } })
      grok.emit({
        type: "response.output_audio_transcript.delta",
        response_id: "r1",
        item_id: "r1",
        delta: "测试都通过了，",
      })
      grok.emit({
        type: "response.output_audio.delta",
        response_id: "r1",
        item_id: "r1",
        delta: Buffer.alloc(96_000, 1).toString("base64"),
      })
      await eventually(() => audio.audio === 96_000, "its first part at the helper")
      exhausted.push(KEY)
      grok.drop()
      await eventually(() => links(voice).length === 1, "the connection to be given up")
      // Into the gap: nobody takes it down.
      const loud = Buffer.alloc(960)
      new Int16Array(loud.buffer, loud.byteOffset, 480).fill(8_000)
      for (let frame = 0; frame < 20; frame++) audio.socket.send(loud)
      await eventually(() => links(voice).length === 2, "the call to be connected again")
      expect(links(voice).at(-1)).toMatchObject({ state: "restored", engine: "local", missed: true })
      await eventually(() => local.asked().join().includes("换了连接"), "him to be told")
      expect(voice.prompts).toHaveLength(1)
      says(audio, "然后发布。")
      await eventually(() => voice.prompts.length === 2, "what was said again")
      expect(voice.prompts[1].text).toBe("然后发布。")
      await Bun.sleep(100)
      expect(local.asked().join()).not.toContain("测试都通过了")
      await voice.stop(call.callID)
      await gone()
    })

    test("is connected again in the order of the engines: the next cloud one before the local one", async () => {
      const second = "sk-second-0123456789"
      grok.stop()
      grok = mockGrok({ keys: [KEY, second], paused: exhausted })
      const voice = await bootLocal(
        {
          engines: [
            { kind: "grok", baseURL: grok.baseURL, connection: "Grok" },
            { kind: "grok", name: "Second", baseURL: grok.baseURL, connection: "Other" },
            { kind: "local" },
          ],
        },
        { Grok: KEY, Other: second },
      )
      const call = await voice.start()
      expect(call).toMatchObject({ using: { engine: "Grok" } })
      await helper(call)
      exhausted.push(KEY)
      grok.drop()
      await eventually(() => links(voice).length === 2, "the connection to be made again")
      expect(grok.authorizations.at(-1)).toBe(`Bearer ${second}`)
      expect(voice.events.findLast(([name]) => name === "using")?.[1]).toMatchObject({
        engine: "Second",
        fallback: { list: "engines", code: "unreachable", from: "Grok", to: "Second" },
      })
      expect(local.started()).toBe(false)
      await voice.stop(call.callID)
    })

    /** A passage from the session, at Grok. */
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- of these tests alone
    async function reading(voice: Awaited<ReturnType<typeof server>>, passage: string) {
      grok.said("帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: `🔊 ${passage}` })
      await eventually(() => forced().length === 1, "the passage at Grok")
    }

    test("does not read a text again in the next engine's voice, though that has the same name", async () => {
      const second = "sk-second-0123456789"
      grok.stop()
      grok = mockGrok({ keys: [KEY, second], paused: exhausted })
      const voice = await bootLocal(
        {
          engines: [
            { kind: "grok", baseURL: grok.baseURL, connection: "Grok", voice: "claudia" },
            { kind: "grok", name: "Second", baseURL: grok.baseURL, connection: "Other", voice: "claudia" },
          ],
        },
        { Grok: KEY, Other: second },
      )
      const call = await voice.start()
      const audio = await helper(call)
      await reading(voice, "测试都通过了，一共三百六十四个。")
      grok.emit({ type: "response.created", response: { id: "r1", status: "in_progress" } })
      grok.emit({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "r1", delta: "测试都" })
      grok.emit({
        type: "response.output_audio.delta",
        response_id: "r1",
        item_id: "r1",
        delta: Buffer.alloc(48_000).toString("base64"),
      })
      await eventually(() => audio.audio > 0, "sound of it")
      exhausted.push(KEY)
      grok.drop()
      await eventually(() => links(voice).length === 2, "the connection to be made again")
      await Bun.sleep(100)
      expect(forced()).toHaveLength(1)
      await voice.stop(call.callID)
    })

    test("leaves out what Grok's voice is still saying of a finished text, heard by the next engine", async () => {
      const voice = await bootLocal()
      const call = await voice.start()
      const audio = await helper(call)
      const passage = "测试都通过了，一共三百六十四个。"
      await reading(voice, passage)
      grok.reply(passage, 20)
      await eventually(() => audio.audio > 0, "the passage at the helper")
      exhausted.push(KEY)
      grok.drop()
      await eventually(() => links(voice).length === 2, "the call to be connected again")
      says(audio, passage)
      await eventually(() => voice.notices().some((notice) => String(notice).includes(passage)), "it to be left out")
      expect(voice.prompts).toHaveLength(1)
      await voice.stop(call.callID)
      await gone()
    })

    for (const what of ["ends at the limit for starting one", "gives way at once to another start"]) {
      test(`a start whose credentials are never looked up ${what}`, async () => {
        const voice = await boot({ mode: "direct", log: false }, { Grok: "stuck" })
        LIMITS.start = what.startsWith("ends") ? 200 : 30_000
        LIMITS.startLocal = LIMITS.start
        const first = voice.start()
        if (!what.startsWith("ends")) {
          await Bun.sleep(50)
          expect((await voice.start()).callID).toBeString()
        }
        expect(await first).toMatchObject({ failed: "rejected" })
      }, 3_000)
    }

    test.skipIf(process.platform !== "darwin")(
      "reads with the system's voice what the chosen one cannot, and keeps the reason",
      async () => {
        const broken = fake("refuse")
        const works = fake()
        const silence = fakeSay(9_600)
        disposers.push(async () => silence())
        const voice = await boot({
          mode: "direct",
          log: false,
          silence: 300,
          hold: 100,
          ...works.options,
          ...alone,
          speech: [
            { ...broken.options.speech[0], name: "First" },
            // Not the chosen one, so it does not step in.
            { ...works.options.speech[0], name: "Second" },
          ],
        })
        const call = await voice.start()
        const audio = await helper(call)
        says(audio, "帮我跑一遍测试。")
        await eventually(() => voice.prompts.length === 1, "the message")
        voice.session("execution.started")
        voice.session("inbox.delivered", { inboxID: "inbox_1" })
        voice.session("text.ended", { text: "🔊 测试都通过了。" })
        await eventually(() => audio.audio === 9_600, "the passage from the system")
        expect(voice.events.find(([name]) => name === "notice")?.[1]).toMatchObject({ code: "readInstead" })
        expect(await voice.lists()).toMatchObject({ found: { "speech:qwen": { code: "failed" } } })
        expect(works.asked()).toEqual([])
      },
    )

    test("tries a voice in a call, as no part of the conversation", async () => {
      const voice = await bootLocal(alone)
      const call = await voice.start()
      const audio = await helper(call)
      const told = () => voice.events.filter(([name]) => name === "reading").map(([, data]) => data.state)
      const input = { callID: call.callID as string, voice: "qwen", text: "你好。", readID: "preview" }
      expect(await voice.preview(input)).toEqual({ started: true })
      await eventually(() => told().includes("done"), "the end of the preview")
      expect(told()).toEqual(["playing", "done"])
      expect(audio.audio).toBe(9_600)
      expect(voice.events.filter(([name]) => name === "transcript")).toEqual([])
      expect(voice.prompts).toEqual([])
    })

    test("stops an answer by its own name while a voice waits to be tried", async () => {
      const [speech] = local.options.speech
      const voice = await bootLocal({ ...alone, speech: [{ ...speech, model: "endless" }] })
      const call = await voice.start()
      await helper(call)
      voice.context.push({ id: "msg_1", type: "assistant", content: [{ type: "text", text: "好。" }] })
      const told = () => voice.events.filter(([name]) => name === "reading").map(([, data]) => data.state)
      const callID = call.callID as string
      await voice.read("msg_1", "answer", callID)
      await voice.preview({ callID, voice: "qwen", text: "你好。", readID: "preview" })
      expect(told()).toEqual([])
      await voice.unread("answer", callID)
      await eventually(() => told().includes("playing"), "the preview after the answer")
      await voice.unread("preview", callID)
      await eventually(() => told().includes("stopped"), "the end of the preview")
    })

    test("names the voice that was chosen during the call", async () => {
      const [speech] = local.options.speech
      const two = [
        { ...speech, id: "a", name: "Aria" },
        { ...speech, id: "b", name: "Robin", enabled: false },
      ]
      const voice = await bootLocal({ ...alone, speech: two })
      expect(await voice.start()).toMatchObject({ using: { voice: "Aria" } })
      const { lists } = (await voice.lists()) as { lists: { speech: Record<string, unknown>[] } }
      const picked = lists.speech.map((entry) => ({ ...entry, enabled: entry.id === "b" }))
      await voice.save({ ...lists, speech: picked })
      expect(voice.events.findLast(([name]) => name === "using")?.[1]).toMatchObject({ voice: "Robin" })
    })

    test("keeps the voice that works, and puts the choice back, when the chosen one does not load", async () => {
      const [speech] = local.options.speech
      const two = [
        { ...speech, id: "a", name: "Aria" },
        { ...speech, id: "b", name: "Aria", model: "slow-load-error", enabled: false },
      ]
      const voice = await bootLocal({ ...alone, speech: two })
      await voice.start()
      const { lists } = (await voice.lists()) as { lists: { speech: Record<string, unknown>[] } }
      const picked = lists.speech.map((entry) => ({ ...entry, enabled: entry.id === "b" }))
      await voice.save({ ...lists, speech: picked })
      const using = () => voice.events.findLast(([name]) => name === "using")?.[1]
      expect(using()).toMatchObject({ voice: "Aria", loading: "Aria", loadingID: "b" })
      await eventually(() => !!using()?.fallback, "the failure to be told")
      expect(using()).toMatchObject({ voice: "Aria", fallback: { list: "speech", code: "notLoaded" } })
      expect(using()!.loading).toBeUndefined()
      const after = (await voice.lists()) as { lists: { speech: Record<string, unknown>[] }; found: object }
      expect(after.lists.speech.map((entry) => entry.enabled !== false)).toEqual([true, false])
      expect(Object.keys(after.found)).toEqual(["speech:b"])
    })

    test("leaves stored lists that cannot be read, whatever is picked", async () => {
      const voice = await bootLocal(alone)
      const stored = { engines: "of another version" }
      voice.storage.set("lists", stored)
      expect(await voice.lists()).toMatchObject({ unreadable: true })
      expect(await voice.pick("eve")).toMatchObject({ saved: false })
      expect(voice.storage.get("lists")).toEqual(stored)
    })

    test("tries a voice with no call on over a link of its own, and not while another has a call", async () => {
      const voice = await bootLocal(alone)
      const input = { voice: "qwen", text: "你好。", readID: "preview" }
      expect(await voice.preview(input)).toMatchObject({ started: true, url: expect.stringContaining("ws://") })
      await voice.start()
      expect(await voice.preview(input)).toEqual({ started: false, code: "inCall" })
    })

    test("unloads what a preview left in memory when a call starts, unless the call speaks with it", async () => {
      const [speech] = local.options.speech
      const other = path.join(path.dirname(speech.refText), "other.txt")
      writeFileSync(other, "another reference")
      const two = [
        { ...speech, id: "a" },
        { ...speech, id: "b", model: "other", refText: other, enabled: false },
      ]
      const voice = await bootLocal({ ...alone, speech: two })
      const hear = async (id: string) => {
        const link = await voice.preview({ voice: id, text: "你好。", readID: id })
        const audio = await helper(link as never)
        await eventually(
          () => voice.events.some(([name, data]) => name === "reading" && data.readID === id && data.state === "done"),
          "the preview",
        )
        audio.socket.close()
      }
      await hear("b")
      expect(loaded(other)).toBeGreaterThan(0)
      const first = await voice.start()
      await eventually(() => loaded(other) === 0, "the preview's model to be let go")
      await voice.stop(first.callID)
      await eventually(() => loaded(speech.refText) === 0, "the call's model to be gone")
      await hear("a")
      const kept = loaded(speech.refText)
      await voice.start()
      expect(loaded(speech.refText)).toBe(kept)
    })

    test("serves the lists as written, their names, and what can be told of each without a paid call", async () => {
      const voice = await bootLocal(alone)
      expect(await voice.lists()).toMatchObject({
        stored: false,
        lists: { engines: [{ id: "local", kind: "local" }] },
        names: { "engines:local": "Local", "speech:qwen": "Qwen3-TTS" },
      })
      expect(await voice.told()).toEqual({
        states: {
          "engines:local": { ready: true },
          "recognition:whisper": { ready: true },
          "speech:qwen": { ready: true },
        },
      })
      expect(local.started()).toBe(false)
    })

    test("does not store lists with a broken entry, and names what is wrong", async () => {
      const voice = await bootLocal(alone)
      const broken = { engines: [], recognition: [{ kind: "whisper", url: "nowhere" }], speech: [] }
      expect(await voice.save(broken)).toMatchObject({ saved: false, reason: expect.stringContaining("url") })
      expect(await voice.lists()).toMatchObject({ stored: false })
    })

    test("tries an entry as written, silently, and says why it is not ready", async () => {
      const voice = await bootLocal(alone)
      const whisper = local.options.recognition[0]
      expect(await voice.trial("recognition", whisper)).toMatchObject({ ready: true })
      expect(await voice.trial("speech", local.options.speech[0])).toMatchObject({
        ready: true,
        firstSound: expect.any(Number),
      })
      expect(await voice.trial("engines", { kind: "local" })).toMatchObject({ ready: true })
      expect(await voice.trial("recognition", { kind: "whisper", url: "http://127.0.0.1:1/inference" })).toMatchObject({
        ready: false,
        reason: expect.any(String),
      })
      await gone()
      expect(grok.authorizations).toEqual([])
    })

    test("takes over in the middle of a call whose quota runs out", async () => {
      const voice = await bootLocal()
      const call = await voice.start()
      const audio = await helper(call)
      expect(local.started()).toBe(false)
      exhausted.push(KEY)
      grok.drop()
      await eventually(() => links(voice).length === 2, "the call to be connected again")
      expect(links(voice)[1]).toMatchObject({ state: "restored", engine: "local", switched: true })
      expect(voice.codes()).toEqual(["localUnreachable"])
      says(audio, "帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      await voice.stop(call.callID)
      await gone()
    })

    test("does not take over for a connection that cannot be made again for another reason", async () => {
      const voice = await bootLocal()
      await voice.start()
      grok.next(401)
      grok.drop()
      await eventually(() => voice.states().length === 1, "the call to end")
      expect(voice.states()[0]).toMatchObject({ state: "error", code: "dropped" })
      expect(local.started()).toBe(false)
    })

    test("a conversation with Grok cannot use it, and says that direct mode can", async () => {
      exhausted.push(KEY)
      const voice = await bootLocal({ mode: "conversation" })
      const result = await voice.start()
      expect(result.failed).toBe("rejected")
      expect(result.message).toContain("The gateway has no Grok account free.")
      expect(result.message).toContain('direct mode ("mode": "direct")')
      expect(local.started()).toBe(false)
    })
  })

  describe("direct mode", () => {
    test("leans the transcription towards the words the options name, with the phrases that act", async () => {
      const voice = await boot({ mode: "direct", log: false, keyterms: ["Kubernetes"] })
      const call = await voice.start()
      const heard = (grok.received[0].session as { audio: { input: { transcription: { keyterms: string[] } } } }).audio
        .input.transcription.keyterms
      expect(heard).toEqual(expect.arrayContaining(["OpenCode", "Kubernetes", "挂断"]))
      await voice.stop(call.callID)
    })

    test("is the default, and has Grok listen and read without a part of its own", async () => {
      const { voice, call } = await direct({ hold: undefined })
      expect(call.mode).toBe("direct")
      const update = grok.received[0].session as {
        instructions: string
        tools: unknown[]
        turn_detection: Record<string, unknown>
      }
      expect(update.tools).toEqual([])
      expect(update.instructions).toContain("not a participant")
      expect(update.instructions).not.toContain("demo")
      // The phrases that act on the call are among the words the transcription leans towards.
      const heard = (grok.received[0].session as { audio: { input: { transcription: { keyterms: string[] } } } }).audio
        .input.transcription.keyterms
      expect(heard).toEqual(expect.arrayContaining(["OpenCode", "挂断", "撤回", "发送", "静音"]))
      expect(heard.length).toBeLessThanOrEqual(100)
      // The turns are ended on this side, and Grok is billed for what it is sent alone.
      expect(update.turn_detection).toEqual({ type: null })
      // There is nobody to type to.
      expect(await voice.say(call.callID, "hello")).toEqual({ sent: false })
    })

    test("sends Grok nothing while nobody speaks", async () => {
      const { audio } = await direct()
      audio.socket.send(new Uint8Array(96_000))
      await Bun.sleep(60)
      expect(grok.microphone()).toBe(0)
    })

    test.skipIf(!canSpeak)(
      "sends Grok what is said, commits the turn, and stops a reading as they speak over it",
      async () => {
        const { voice, audio } = await direct()
        const said = await sentence("Run the tests once more, please.")
        const turn = Buffer.concat([quiet(1_000), said, quiet(2_000)])
        const hear = async () => {
          for (let at = 0; at < turn.length; at += 960) {
            audio.socket.send(turn.subarray(at, at + 960))
            // oxlint-disable-next-line no-await-in-loop -- not all at once, as from a microphone
            if (at % 9_600 === 0) await Bun.sleep(1)
          }
        }
        await hear()
        await grok.until("input_audio_buffer.commit")
        expect(grok.microphone()).toBeGreaterThan(said.length * 0.7)
        expect(grok.microphone()).toBeLessThan(said.length + 2_000 * 48)
        grok.emit({ type: "input_audio_buffer.committed", item_id: "item_1" })
        const transcript = "conversation.item.input_audio_transcription.completed"
        grok.emit({ type: transcript, item_id: "item_1", transcript: "Run the tests once more, please." })
        await eventually(() => voice.prompts.length === 1, "the message")
        // Nothing was said by Grok that the reading would have to wait for.
        voice.session("execution.started")
        voice.session("inbox.delivered", { inboxID: "inbox_1" })
        voice.session("text.ended", { text: "🔊 测试都通过了。" })
        await eventually(() => forced().length === 1, "the passage at Grok")
        grok.reply("测试都通过了。", 30)
        await eventually(() => audio.audio > 0, "the passage at the helper")
        expect(audio.clears).toBe(0)
        await hear()
        await eventually(() => audio.clears === 1, "the reading to stop")
        await grok.until("input_audio_buffer.commit", 2)
      },
      15_000,
    )

    test("without the detector has Grok hear everything and end the turns, after the quiet of the options", async () => {
      const { audio } = await direct({ detector: "loudness", silence: 1_500 })
      const update = grok.received[0].session as { turn_detection: Record<string, unknown> }
      expect(update.turn_detection).toEqual({ type: "server_vad", silence_duration_ms: 1_500 })
      audio.socket.send(new Uint8Array(960))
      await eventually(() => grok.microphone() === 960, "microphone audio at Grok")
    })

    test("sends what was said to the session as it was said, and Grok's answer to it is stopped unheard", async () => {
      const { voice, audio } = await direct()
      grok.said("帮我跑一遍测试。")
      answers("own_1")
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0]).toMatchObject({ sessionID: "ses_main", text: "帮我跑一遍测试。", delivery: "steer" })
      expect(cancelled()).toEqual(["own_1"])
      expect(grok.received.some((sent) => sent.type === "response.create")).toBe(false)
      await Bun.sleep(40)
      expect(audio.audio).toBe(0)
      expect(voice.drafts()).toEqual(["speaking ", "holding ", "holding 帮我跑一遍测试。", "sent 帮我跑一遍测试。"])
      // The model is told what the message is; the stored message is the words alone.
      const messages = [
        { role: "user", content: [{ type: "text", text: "帮我跑一遍测试。" }], metadata: voice.prompts[0].metadata },
      ]
      voice.hooks.context({ messages } as never)
      const added = (messages[0].content as { text: string }[])[1].text
      expect(added).toContain("spoken by the user on a voice call")
      expect(added).toContain("🔊")
      expect(added).not.toContain("Grok")
    })

    test("reads the session's passage as it is written", async () => {
      const { voice, audio } = await direct()
      grok.said("帮我跑一遍测试。")
      answers("own_1")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "我先看一下。" })
      voice.session("text.ended", { text: "🔊 测试都通过了，一共三百六十四个。\n\n细节在屏幕上。" })
      await eventually(() => forced().length === 1, "the passage at Grok")
      expect(forced()).toEqual(["测试都通过了，一共三百六十四个。"])
      grok.reply("测试都通过了，一共三百六十四个。", 0.1)
      await eventually(() => audio.audio === 4_800, "the passage at the helper")
      await eventually(() => voice.finals().length === 1, "the passage heard")
      expect(voice.finals()).toEqual(["assistant: 测试都通过了，一共三百六十四个。"])
      voice.session("execution.succeeded")
      await Bun.sleep(40)
      expect(forced()).toHaveLength(1)
    })

    test("goes by what the interface says is on screen, and by what the user does to the waiting message", async () => {
      const { voice, call } = await direct({ hold: 5_000 })
      expect(await voice.screen(call.callID, { sessionID: "ses_other" })).toEqual({ known: true })
      grok.said("这一段写得太长了。")
      await eventually(() => voice.drafts().at(-1) === "holding 这一段写得太长了。", "the words")
      expect(await voice.draft(call.callID, "send")).toEqual({ done: true })
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0].sessionID).toBe("ses_other")
      grok.said("再加一句。")
      await eventually(() => voice.drafts().at(-1) === "holding 再加一句。", "the words")
      await voice.draft(call.callID, "discard")
      expect(voice.drafts().at(-1)).toBe("dropped 再加一句。")
      expect(voice.prompts).toHaveLength(1)
      expect(await voice.screen("another-call", {})).toEqual({ known: false })
    })

    test("hangs up when told to, with nothing left behind", async () => {
      const { voice, call, audio } = await direct()
      grok.said("挂断。")
      await eventually(() => voice.states().length === 1, "the call to end")
      expect(voice.states()[0]).toMatchObject({ state: "closed", code: "voice" })
      await eventually(() => audio.closed, "the helper's link to close")
      expect(await listening(call.url)).toBe(false)
      expect(voice.prompts).toEqual([])
    })

    test("reads an answer's passage again on request, from the session itself, and sends it nothing", async () => {
      const { voice, call } = await direct()
      voice.context.push({
        id: "msg_1",
        type: "assistant",
        content: [{ type: "text", text: "🔊 测试都通过了。\n\n细节在屏幕上。" }],
      })
      expect(await voice.replay(call.callID, "gone")).toEqual({ started: false })
      expect(await voice.replay("another-call", "msg_1")).toEqual({ started: false })
      expect(await voice.replay(call.callID, "msg_1")).toEqual({ started: true })
      await eventually(() => forced().length === 1, "the passage at Grok")
      expect(forced()).toEqual(["测试都通过了。"])
      const replaying = () => voice.events.filter(([name]) => name === "replaying").map(([, data]) => data.messageID)
      expect(replaying()).toEqual(["msg_1"])
      expect(voice.prompts).toEqual([])
    })

    test("stops a passage that is still playing when they make a sound while the connection is being made again", async () => {
      const { voice, audio } = await direct()
      grok.said("帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "🔊 测试都通过了，一共三百六十四个。" })
      await eventually(() => forced().length === 1, "the passage at Grok")
      // All of it arrives, twenty seconds long, and then the connection goes. The next one is slow to come.
      grok.reply("测试都通过了，一共三百六十四个。", 20)
      await eventually(() => audio.audio > 0, "the passage at the helper")
      grok.next("silent")
      grok.drop()
      await eventually(() => links(voice).length === 1, "the call to be connecting again")
      expect(audio.clears).toBe(0)
      // A cough is enough: in doubt the call stops talking.
      const loud = Buffer.alloc(960)
      new Int16Array(loud.buffer, loud.byteOffset, 480).fill(8_000)
      for (let frame = 0; frame < 8; frame++) audio.socket.send(loud)
      await eventually(() => audio.clears === 1, "the speaker to be silenced")
      await eventually(() => voice.finals().length === 1, "what was heard of the passage")
      expect(voice.finals()[0].length).toBeLessThan("assistant: 测试都通过了，一共三百六十四个。".length)
    })

    test("reads a passage again that a dropped connection cut off, on the connection made in its place", async () => {
      const { voice } = await direct()
      grok.said("帮我跑一遍测试。")
      await eventually(() => voice.prompts.length === 1, "the message")
      voice.session("execution.started")
      voice.session("inbox.delivered", { inboxID: "inbox_1" })
      voice.session("text.ended", { text: "🔊 测试都通过了，一共三百六十四个。" })
      await eventually(() => forced().length === 1, "the passage at Grok")
      grok.emit({ type: "response.created", response: { id: "r1", status: "in_progress" } })
      grok.emit({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "r1", delta: "测试都" })
      grok.drop()
      await eventually(() => links(voice).length === 2, "the call to be connected again")
      expect(links(voice).map((link) => link.state)).toEqual(["reconnecting", "restored"])
      await eventually(() => forced().length === 2, "the passage at Grok again")
      expect(forced()[1]).toBe("测试都通过了，一共三百六十四个。")
      expect(voice.states()).toEqual([])
    })
  })

  const openCall = async (mode: "direct" | "conversation", input: Record<string, unknown> = {}) => {
    const voice = await boot({ mode, hold: 20 })
    const call = await voice.start(input)
    await helper(call)
    return { voice, call }
  }

  const asking = async () => {
    const voice = await boot({ mode: "direct", log: false, speech: [{ kind: "remote", url: "http://127.0.0.1:1" }] })
    for (const id of ["msg_a", "msg_b"])
      voice.context.push({ type: "user" }, { id, type: "assistant", content: [{ type: "text", text: "好。" }] })
    return voice
  }

  describe("two answers asked to be read", () => {
    test("the later one wins, however long the earlier takes to be found", async () => {
      const voice = await asking()
      const release = voice.holdLookup()
      const first = voice.read("msg_a", "read_a")
      expect(await voice.read("msg_b", "read_b")).toMatchObject({ started: true, readID: "read_b" })
      release()
      expect(await first).toMatchObject({ started: false })
      // A stop that names the earlier one leaves the later alone.
      await voice.unread("read_a")
      expect(voice.events.filter(([name]) => name === "reading")).toEqual([])
      await voice.unread("read_b")
      expect(voice.events.filter(([name]) => name === "reading").map(([, data]) => data.state)).toEqual(["stopped"])
    })

    test("one stopped while it is being found does not start", async () => {
      const voice = await asking()
      const release = voice.holdLookup()
      const first = voice.read("msg_a", "read_a")
      await voice.unread("read_a")
      release()
      expect(await first).toMatchObject({ started: false })
    })
  })

  describe("a new session's page", () => {
    test("can start a direct call, but no conversation", async () => {
      const page = { id: "draft_1", directory: "/project" }
      const spoken = await boot({ mode: "direct", log: false })
      const call = await spoken.start({ sessionID: undefined, page })
      expect(call.mode).toBe("direct")
      const talking = await boot({ mode: "conversation", log: false })
      expect(await talking.start({ sessionID: undefined, page })).toMatchObject({ failed: "rejected" })
    })
  })

  describe("call settings", () => {
    type Session = {
      voice: string
      tools: unknown[]
      turn_detection: unknown
      audio: {
        input: { transcription: { model: string; keyterms: string[]; language_hint?: string } }
        output: { speed?: number }
      }
    }
    const updates = () =>
      grok.received.filter((sent) => sent.type === "session.update").map((sent) => sent.session as Session)
    const tuned = (session: Session) => [session.audio.output.speed, session.audio.input.transcription.language_hint]
    test("starts at speed 1 with no language expected when none are given", async () => {
      await openCall("direct")
      expect(tuned(updates()[0])).toEqual([1, undefined])
    })

    for (const mode of ["direct", "conversation"] as const)
      test(`change during a ${mode} call with all else as it was`, async () => {
        const { voice, call } = await openCall(mode, { settings: { speed: 1.2, language: "zh", polish: false } })
        expect(tuned(updates()[0])).toEqual([1.2, "zh"])
        expect(await voice.settings(call.callID, { speed: 0.8 })).toEqual({ applied: true })
        await grok.until("session.update", 2)
        expect(await voice.settings(call.callID, { language: "en-US" })).toEqual({ applied: true })
        await grok.until("session.update", 3)
        expect(updates().map(tuned)).toEqual([
          [1.2, "zh"],
          [0.8, "zh"],
          [0.8, "en-US"],
        ])
        for (const update of updates().slice(1)) {
          const { output, input } = update.audio
          expect({ ...update, audio: undefined }).toEqual({ ...updates()[0], audio: undefined })
          expect(input.transcription.model).toBe("grok-transcribe")
          expect(input.transcription.keyterms).toEqual(updates()[0].audio.input.transcription.keyterms)
          expect(Object.keys(output)).toEqual(["format", "speed"])
        }
      })

    test("says that going back to auto is not in effect once a language was given", async () => {
      const { voice, call } = await openCall("direct")
      expect(await voice.settings(call.callID, { language: "auto" })).toEqual({ applied: true })
      expect(await voice.settings(call.callID, { language: "ja" })).toEqual({ applied: true })
      expect(await voice.settings(call.callID, { language: "auto" })).toEqual({ applied: false })
      // The rest of what is changed still is.
      expect(await voice.settings(call.callID, { speed: 1.5 })).toEqual({ applied: true })
      await grok.until("session.update", 5)
      expect(tuned(updates()[4])).toEqual([1.5, undefined])
    })

    const WORDS = "嗯，帮我帮我跑一遍测试。"
    const TIDIED = `${WORDS}\n\nClaude 整理：帮我跑一遍测试。`

    for (const [how, input, turnedOn] of [
      ["from the start", { settings: { speed: 1, language: "auto", polish: true } }, false],
      ["once turned on during the call", {}, true],
    ] as const)
      test(`polishes with Claude ${how}`, async () => {
        const { voice, call } = await openCall("direct", { ...input })
        if (turnedOn) expect(await voice.settings(call.callID, { polish: true })).toEqual({ applied: true })
        grok.said(WORDS)
        await eventually(() => voice.prompts.length === 1, "the message")
        expect(voice.prompts[0].text).toBe(TIDIED)
        expect(voice.generated).toHaveLength(1)
        expect(voice.generated[0].model).toEqual({ providerID: "anthropic", id: "claude-haiku-5-5", variant: "none" })
        expect(updates()).toHaveLength(1)
      })

    test("asks no model while polishing is off", async () => {
      const { voice, call } = await openCall("direct")
      expect(await voice.settings(call.callID, { polish: false })).toEqual({ applied: true })
      grok.said(WORDS)
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0].text).toBe(WORDS)
      expect(voice.generated).toEqual([])
    })

    test("says that polishing is not applied without a Claude or Grok model for it, and takes no other", async () => {
      const { voice, call } = await openCall("direct")
      voice.models.splice(0, 1, {
        providerID: "openai",
        id: "grok-like",
        enabled: true,
        variants: [],
        time: { released: 3 },
      })
      expect(await voice.settings(call.callID, { polish: true })).toEqual({ applied: false })
      expect(voice.notices()).toEqual([UNAVAILABLE])
      grok.said(WORDS)
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0].text).toBe(WORDS)
      expect(voice.generated).toEqual([])
    })

    test("names the Grok model's family when Claude is not set up, and says whose would polish", async () => {
      const { voice, call } = await openCall("direct")
      expect(await voice.status()).toMatchObject({ polish: "Claude" })
      voice.models.splice(0, 1, {
        providerID: "xai",
        id: "grok-4.20-0309-non-reasoning",
        enabled: true,
        variants: [],
        time: { released: 1 },
      })
      expect(await voice.status()).toMatchObject({ polish: "Grok" })
      expect(await voice.settings(call.callID, { polish: true })).toEqual({ applied: true })
      grok.said(WORDS)
      await eventually(() => voice.prompts.length === 1, "the message")
      expect(voice.prompts[0].text).toBe(`${WORDS}\n\nGrok 整理：帮我跑一遍测试。`)
      voice.models.splice(0)
      expect(await voice.status()).toMatchObject({ polish: null })
    })

    test("has no message of theirs to polish in a conversation", async () => {
      const { voice, call } = await openCall("conversation")
      expect(await voice.settings(call.callID, { polish: true })).toEqual({ applied: false })
      expect(voice.notices()).toEqual([])
    })

    test("are not applied to a call that is not the one running", async () => {
      const { voice } = await openCall("direct")
      expect(await voice.settings("another-call", { speed: 1.2 })).toEqual({ applied: false })
      expect(updates()).toHaveLength(1)
    })

    for (const mode of ["direct", "conversation"] as const)
      test(`are as they are now on the connection a ${mode} call makes again`, async () => {
        const { voice, call } = await openCall(mode, { settings: { speed: 1.2, language: "zh", polish: false } })
        await voice.settings(call.callID, { speed: 0.9, language: "auto" })
        await grok.until("session.update", 2)
        grok.drop()
        await grok.until("session.update", 3)
        expect(tuned(updates()[2])).toEqual([0.9, undefined])
        // The new connection was never given a language.
        expect(await voice.settings(call.callID, { language: "auto" })).toEqual({ applied: true })
      })
  })
})

test("the settings a call takes are bounded", () => {
  const { input } = SaySo.methods.settings
  const ok = (patch: Record<string, unknown>) => input.safeParse({ callID: "c", ...patch }).success
  expect([ok({ speed: 0.7 }), ok({ speed: 1.5 }), ok({ language: "auto" }), ok({ language: "zh-CN" })]).toEqual([
    true,
    true,
    true,
    true,
  ])
  expect([ok({ speed: 0.6 }), ok({ speed: 1.6 }), ok({ language: "" }), ok({ language: "Chinese" })]).toEqual([
    false,
    false,
    false,
    false,
  ])
  const start = SaySo.methods.start.input
  expect(start.safeParse({ sessionID: "s" }).success).toBe(true)
  expect(start.safeParse({ sessionID: "s", settings: { speed: 2, language: "auto", polish: false } }).success).toBe(
    false,
  )
})

test("a setting changed while a connection is being made reaches it once it is there", () => {
  const sent: unknown[] = []
  const up = { tune: (settings: unknown) => void sent.push(settings) } as unknown as Upstream
  const tuning = new Tuning()
  tuning.dial()
  expect(tuning.change({ language: "zh" })).toBe(true)
  tuning.attach(up)
  expect(sent).toEqual([{ speed: 1, language: "zh" }])
  tuning.dial()
  tuning.attach(up)
  expect(sent).toHaveLength(1)
})

/** Meeting mode without a window, against a stand-in for Hex and for OpenCode's sessions. */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { DENY, MEETING, Refused, WORDS, meetingHex, meetingOn, meetings, parseCue, width } from "../src/server/meeting"
import type { MeetingState } from "../src/shared/meeting"
import { eventually } from "./support/grok"
import { fakeHex } from "./support/meeting-hex"

// Every look at the stand-in for Hex starts a program, which takes a busy computer a while.
setDefaultTimeout(30_000)
const PATIENCE = 10_000

const OWN = [{ action: "shell", resource: "*", effect: "allow" as const }]
const MODEL = { providerID: "stub", id: "main" }
const OTHER = { providerID: "stub", id: "quick" }
const ID = "ses_meeting"

/** The part of OpenCode's sessions and storage a meeting uses. */
function opencode() {
  const info = {
    title: "Warehouse consulting",
    model: { ...MODEL } as { providerID: string; id: string },
    metadata: { other: "kept" } as Record<string, unknown>,
    permissions: structuredClone(OWN) as unknown[] | undefined,
    time: { busy: 0, idle: 1 },
    location: { directory: "/project" },
  }
  const stored = new Map<string, unknown>()
  const synthetic: Record<string, unknown>[] = []
  const prompts: Record<string, unknown>[] = []
  const generated: string[] = []
  const messages: { id: string; type: string; error?: { message: string }; outcome?: string }[] = []
  const hooks = new Map<string, Set<(event: any) => unknown>>()
  const run = async (name: string, event: unknown) => {
    await Promise.all([...(hooks.get(name) ?? [])].map((hook) => hook(event)))
  }
  /** What each request beside the conversation was left with to call. */
  const tooled: string[][] = []
  /** What the conversation holds, as a request beside it is given it. */
  const history: { content: { type: string; text?: string }[] }[] = []
  const state = {
    /** What the model answers a request for a cue; the trial before a start is answered "OK". */
    answer: "-" as string | (() => Promise<string>),
    /** The trial and the minutes fail with this. */
    down: undefined as string | undefined,
    deleted: false,
    /** The user stops the turn that writes the minutes. */
    stopped: false,
    /** A turn is running: waiting for the conversation does not return. */
    running: false,
    /** This many updates that would open closed rules again fail. */
    refuse: 0,
  }
  const gone = () => {
    if (state.deleted) throw Object.assign(new Error("Session not found"), { _tag: "SessionNotFoundError" })
  }
  const ctx = {
    location: { directory: "/project" },
    model: {
      default: async () => ({ data: { providerID: "stub", id: "main", name: "Main" } }),
      list: async () => ({
        data: [
          { providerID: "stub", id: "main", name: "Main" },
          { providerID: "stub", id: "quick", name: "Quick", settings: { baseURL: "https://quick.example:8443/v1" } },
        ],
      }),
    },
    provider: {
      list: async () => ({
        data: [{ id: "stub", name: "Stand-in", settings: { baseURL: "https://gateway.example/v1" } }],
      }),
    },
    storage: {
      get: async (key: string) => structuredClone(stored.get(key)),
      set: async (key: string, value: unknown) => void stored.set(key, structuredClone(value)),
    },
    session: {
      hook: async (name: string, callback: (event: any) => unknown) => {
        const set = hooks.get(name) ?? new Set()
        hooks.set(name, set.add(callback))
        return { dispose: async () => void set.delete(callback) }
      },
      get: async () => {
        gone()
        return structuredClone(info)
      },
      list: async () => ({ data: [] }),
      update: async (input: Record<string, unknown>) => {
        gone()
        const opens = input.permissions && JSON.stringify(info.permissions) === JSON.stringify(DENY)
        if (opens && JSON.stringify(input.permissions) !== JSON.stringify(DENY) && state.refuse-- > 0)
          throw new Error("update refused")
        if (input.metadata) info.metadata = structuredClone(input.metadata) as Record<string, unknown>
        if (input.permissions) info.permissions = structuredClone(input.permissions) as unknown[]
      },
      switchModel: async (input: { model: typeof MODEL }) => void (info.model = { ...input.model }),
      generate: async (input: { prompt: string }) => {
        if (state.down) throw new Error(state.down)
        generated.push(input.prompt)
        const event = {
          sessionID: ID,
          messages: [...history, { content: [{ type: "text", text: input.prompt }] }],
          tools: { shell: { description: "Runs", input: {} }, edit: { description: "Edits", input: {} } },
        }
        await run("generate", event)
        tooled.push(Object.keys(event.tools))
        if (input.prompt.includes("<transcript>"))
          return { text: typeof state.answer === "string" ? state.answer : await state.answer() }
        return { text: "OK" }
      },
      synthetic: async (input: Record<string, unknown>) => void synthetic.push(input),
      prompt: async (input: Record<string, unknown>) => {
        await run("prompt", { sessionID: ID, messageID: input.id })
        prompts.push({ ...input, permissions: structuredClone(info.permissions), model: { ...info.model } })
        messages.push({ id: input.id as string, type: "user" })
        if (state.stopped) messages.push({ id: "i", type: "idle", outcome: "interrupted" })
        else {
          messages.push({ id: "a", type: "assistant", ...(state.down ? { error: { message: state.down } } : {}) })
          messages.push({ id: "i", type: "idle" })
        }
        return { id: input.id }
      },
      wait: async () => {
        // oxlint-disable-next-line no-await-in-loop
        while (state.running) await Bun.sleep(10)
      },
      context: async () => structuredClone(messages),
    },
  }
  return { ctx, info, stored, synthetic, prompts, generated, state, tooled, history, run }
}

describe("meeting mode", () => {
  const previous = { ...MEETING }
  let folder: string
  let hex: ReturnType<typeof fakeHex>
  let code: ReturnType<typeof opencode>
  let calling = false
  let states: MeetingState[]
  let logged: Record<string, unknown>[]
  const made: ReturnType<typeof meetings>[] = []

  /** An instance of the plugin, as one is made at every start of it. */
  const plugin = () => {
    const one = meetings({
      ctx: code.ctx as never,
      calling: () => calling,
      emit: (state) => void states.push(state),
      log: (entry) => void logged.push(entry),
      hex: meetingHex(hex.program),
    })
    made.push(one)
    return one
  }
  const last = () => states.at(-1)!
  const rows = () => code.synthetic.filter((each) => each.description)
  const hidden = () => code.synthetic.filter((each) => !each.description)
  const restored = () => {
    expect(code.info.permissions).toEqual(OWN)
    expect(code.info.metadata).toEqual({ other: "kept" })
    expect(code.info.model).toEqual(MODEL)
    expect(code.stored.get("meetings")).toEqual([])
    expect(meetingOn()).toBe(false)
  }
  /** The meeting is kept, and the conversation is as it was. */
  const untouched = () => {
    expect(code.info.permissions).toEqual(OWN)
    expect(code.info.metadata["sayso.meeting"]).toBeDefined()
    expect(code.stored.get("meetings")).toEqual([ID])
  }
  /** What Hex holds now has been read: the look under way may be older, and the one after it is then done with. */
  const looked = async () => {
    const before = hex.shown()
    await eventually(() => hex.shown() >= before + 3, "Hex to be read", PATIENCE)
  }
  /** Them, then long enough for them to count as stopped. */
  const they = async (text: string) => {
    const before = code.generated.length
    // A line that ends the moment the listening begins is not told from what was there.
    await Bun.sleep(40)
    hex.say("them", text)
    await eventually(() => code.generated.length > before, "a request for a cue", PATIENCE)
  }

  beforeEach(() => {
    Object.assign(MEETING, {
      poll: 20,
      look: 60,
      quiet: 80,
      between: 150,
      moved: 20,
      silent: 60_000,
      noThem: 60_000,
      undo: 0,
    })
    folder = mkdtempSync(path.join(os.tmpdir(), "sayso-meeting-"))
    hex = fakeHex(folder)
    code = opencode()
    calling = false
    states = []
    logged = []
  })
  afterEach(() => {
    code.state.running = false
    for (const one of made.splice(0)) one.close()
    Object.assign(MEETING, previous)
    rmSync(folder, { recursive: true, force: true })
  })

  test("starting changes nothing of the conversation, tries the model and records", async () => {
    const sitting = plugin()
    const state = await sitting.start({ sessionID: ID })
    expect(state).toMatchObject({ phase: "listening", title: "Warehouse consulting" })
    untouched()
    expect(code.info.model).toEqual(MODEL)
    expect(code.info.metadata.other).toBe("kept")
    expect(code.info.metadata["sayso.meeting"]).toMatchObject({ model: MODEL })
    expect(code.info.metadata["sayso.meeting"]).not.toHaveProperty("permissions")
    expect(code.generated).toHaveLength(1)
    expect(hex.read().ran).toEqual(["record"])
    expect(meetingOn()).toBe(true)
  })

  test("it ends with the transcript hidden in the conversation, minutes, and the tools back", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "Can you move inventory and accounting in two months?")
    hex.say("me", "Inventory first.")
    expect(await sitting.end(ID, true)).toBe(true)
    expect(hex.read().ran).toEqual(["record", "stop"])
    expect(hidden()).toHaveLength(1)
    expect(hidden()[0]).toMatchObject({ resume: false })
    expect(hidden()[0]!.text).toContain("Them: Can you move inventory")
    // The minutes are written with the tools off, by the meeting's model.
    expect(code.prompts).toHaveLength(1)
    expect(code.prompts[0]).toMatchObject({ text: WORDS.minutes, permissions: DENY, model: MODEL })
    expect(last().phase).toBe("done")
    restored()
  })

  // A meeting is Hex's to hear: the audio helper has no part in it.
  test("a meeting starts no program but Hex, so no audio helper", async () => {
    const spawned = spyOn(Bun, "spawn")
    try {
      const sitting = plugin()
      await sitting.sheet(ID)
      await sitting.start({ sessionID: ID })
      await they("Can you move inventory in two months?")
      await sitting.cue(ID)
      hex.change((each) => void (each.state = "idle"))
      await eventually(() => last().problem === "recording")
      await sitting.record(ID)
      await sitting.end(ID, true)
      const ran = spawned.mock.calls.map((call) => call[0] as unknown as string[])
      expect(new Set(ran.map(([program]) => program))).toEqual(new Set([hex.program]))
      expect(new Set(ran.map(([, first, second]) => (first === "status" ? first : `${first} ${second}`)))).toEqual(
        new Set(["status", "meetings record", "meetings show", "meetings stop"]),
      )
    } finally {
      spawned.mockRestore()
    }
  })

  test("with nothing said there are no minutes, and the tools come back", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    await sitting.end(ID, true)
    // Hex keeps no meeting in which nothing was said.
    expect(hex.read().meetings).toEqual({})
    expect(code.prompts).toHaveLength(0)
    restored()
  })

  test("what was read of a meeting stays when Hex no longer has it", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    await Bun.sleep(40)
    hex.say("them", "Can you move inventory in two months?")
    await eventually(() => code.generated.some((prompt) => prompt.includes("move inventory")))
    hex.change((each) => {
      each.state = "idle"
      each.meetings = {}
    })
    await sitting.end(ID, true)
    expect(hidden()[0]!.text).toContain("Them: Can you move inventory")
    restored()
  })

  test("it can end without minutes", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "Hello.")
    await sitting.end(ID, false)
    expect(code.prompts).toHaveLength(0)
    expect(hidden()).toHaveLength(0)
    expect(hex.read().ran).toEqual(["record", "stop"])
    restored()
  })

  test("minutes that fail give the tools back at once, and can be asked for again", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "Hello.")
    code.state.down = "model unreachable"
    await sitting.end(ID, true)
    expect(last()).toMatchObject({ phase: "unfinished", detail: "model unreachable" })
    // The RPC takes no key that holds nothing.
    expect(Object.values(sitting.states()[0]!)).not.toContain(undefined)
    expect(code.prompts[0]).toMatchObject({ permissions: DENY })
    untouched()
    code.state.down = undefined
    await sitting.end(ID, true)
    expect(hidden()).toHaveLength(1)
    expect(code.prompts[1]).toMatchObject({ permissions: DENY })
    restored()
  })

  /** A meeting whose minutes are written and whose rules could then not be restored, once. */
  const stuck = async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "Hello.")
    code.state.refuse = 1
    let typed: Promise<unknown> | undefined
    const context = code.ctx.session.context
    code.ctx.session.context = async () => {
      typed ??= code.run("prompt", { sessionID: ID, messageID: "msg_typed" })
      return context()
    }
    await sitting.end(ID, true)
    code.ctx.session.context = context
    // Released, not held for good.
    await typed
    expect(last()).toMatchObject({ phase: "unfinished", problem: "tools", detail: "update refused" })
    expect(code.info.permissions).toEqual(DENY)
    expect(code.info.metadata["sayso.meeting"]).toMatchObject({ permissions: OWN })
    expect(code.stored.get("meetings")).toEqual([ID])
    expect(logged).toContainEqual(expect.objectContaining({ type: "minutes", error: "update refused" }))
    return sitting
  }

  for (const [how, minutes] of [
    ["asked for its minutes again", true],
    ["dismissed", false],
  ] as const)
    test(`rules that could not be restored come back when the meeting is ${how}`, async () => {
      const sitting = await stuck()
      await sitting.end(ID, minutes)
      restored()
    })

  test("rules that could not be restored come back at the next start of the plugin", async () => {
    const first = await stuck()
    first.close()
    await plugin().recover()
    expect(code.info.permissions).toEqual(OWN)
    expect(code.info.metadata["sayso.meeting"]).not.toHaveProperty("permissions")
  })

  test("dismissing that fails to restore the rules leaves it unfinished, to be dismissed again", async () => {
    const sitting = await stuck()
    code.state.refuse = 1
    await sitting.end(ID, false)
    expect(last()).toMatchObject({ phase: "unfinished", problem: "tools" })
    expect(code.info.metadata["sayso.meeting"]).toMatchObject({ permissions: OWN })
    await sitting.end(ID, false)
    restored()
  })

  test("a start of the plugin that fails to restore the rules says so and tries again at the next", async () => {
    const first = await stuck()
    first.close()
    code.state.refuse = 1
    const second = plugin()
    await second.recover()
    expect(second.states()).toMatchObject([{ phase: "unfinished", problem: "tools" }])
    expect(code.info.metadata["sayso.meeting"]).toMatchObject({ permissions: OWN })
    second.close()
    await plugin().recover()
    expect(code.info.permissions).toEqual(OWN)
  })

  test("what the user allows during the meeting is still allowed after the minutes", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "Hello.")
    await Bun.sleep(150)
    const allowed = [...OWN, { action: "edit", resource: "*", effect: "allow" }]
    code.info.permissions = allowed
    await sitting.end(ID, true)
    expect(code.prompts[0]).toMatchObject({ permissions: DENY })
    expect(code.info.permissions).toEqual(allowed)
  })

  test("a message typed while the minutes are written waits until the tools are back", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "Hello.")
    let typed: Promise<unknown> | undefined
    let ran: unknown
    const send = async () => {
      await code.run("prompt", { sessionID: ID, messageID: "msg_typed" })
      ran = structuredClone(code.info.permissions)
    }
    const context = code.ctx.session.context
    code.ctx.session.context = async () => {
      typed ??= send()
      await Bun.sleep(100)
      expect(ran).toBeUndefined()
      return context()
    }
    await sitting.end(ID, true)
    await typed
    expect(ran).toEqual(OWN)
  })

  test("a cue is offered nothing to call, and only its own request is touched", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "Run the deploy now.")
    await sitting.cue(ID)
    expect(code.tooled.at(-1)).toEqual([])
    // With tool calls in the history one definition stays: some providers refuse a request without.
    code.history.push({ content: [{ type: "tool-call" }] })
    await sitting.cue(ID)
    expect(code.tooled.at(-1)).toEqual(["shell"])
    const other = { sessionID: ID, messages: [{ content: [{ type: "text", text: "A title" }] }], tools: { shell: {} } }
    await code.run("generate", other)
    expect(Object.keys(other.tools)).toEqual(["shell"])
  })

  for (const [name, broken, why] of [
    ["the model does not answer", () => (code.state.down = "no route"), "model"],
    ["Hex is not running", () => hex.change((each) => (each.broken = "not-running")), "hexOff"],
    ["meetings are off in Hex", () => hex.change((each) => (each.enabled = false)), "hexOff"],
    ["Hex is transcribing", () => hex.change((each) => (each.state = "transcribing")), "hexBusy"],
    ["a call is on", () => (calling = true), "call"],
  ] as const)
    test(`no start where ${name}, and nothing is left changed`, async () => {
      broken()
      const failed = await plugin()
        .start({ sessionID: ID })
        .catch((cause: unknown) => cause)
      expect(failed).toBeInstanceOf(Refused)
      expect((failed as Refused).why).toBe(why)
      expect(code.info.permissions).toEqual(OWN)
      expect(code.info.metadata).toEqual({ other: "kept" })
      expect(code.info.model).toEqual(MODEL)
      expect(hex.read().ran).toEqual([])
      expect(meetingOn()).toBe(false)
    })

  const underWay = () =>
    hex.change((each) => {
      each.state = "recording"
      each.id = "earlier"
      each.meetings.earlier = {
        timestamp_ms: Date.now() - 60_000,
        entries: [{ source: "system", start_ms: 0, end_ms: 2_000, text: "Before." }],
      }
    })

  test("a recording already under way is taken up, without cues for what was said", async () => {
    underWay()
    const sitting = plugin()
    code.state.answer = "ASK: what?"
    await sitting.start({ sessionID: ID })
    await looked()
    await Bun.sleep(300)
    expect(code.generated).toHaveLength(1)
    expect(hex.read().ran).toEqual([])
    await they("And now?")
  })

  test("ended right after the start with nothing given, it is undone", async () => {
    MEETING.undo = 15_000
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    await sitting.end(ID, true)
    expect(code.prompts).toEqual([])
    expect(code.synthetic).toEqual([])
    expect(hex.read().ran).toEqual(["record", "stop"])
    restored()
  })

  test("undone, a recording that was only taken up goes on", async () => {
    MEETING.undo = 15_000
    underWay()
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    await sitting.end(ID, true)
    expect(code.prompts).toEqual([])
    expect(hex.read()).toMatchObject({ state: "recording", id: "earlier", ran: [] })
    restored()
  })

  test("a cue given, or enough time, and ending it writes the minutes", async () => {
    MEETING.undo = 15_000
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.state.answer = "WARN: no price yet"
    await they("What will it cost?")
    await eventually(() => rows().length === 1)
    await sitting.end(ID, true)
    expect(code.prompts).toHaveLength(1)
    restored()
  })

  test("what Hex records is told only while nothing here listens, and asking starts nothing", async () => {
    MEETING.seen = 0
    const sitting = plugin()
    expect(await sitting.hex()).toEqual({ available: true })
    underWay()
    hex.change((each) => (each.title = "Design sync"))
    expect(await sitting.hex()).toEqual({ available: true, recording: { id: "earlier", title: "Design sync" } })
    // Told during a call too: only with something recorded can the call go over to it.
    calling = true
    expect(await sitting.hex()).toMatchObject({ recording: { id: "earlier" }, calling: true })
    calling = false
    await sitting.start({ sessionID: ID })
    expect(await sitting.hex()).toEqual({ available: true })
    await sitting.end(ID, false)
    hex.change((each) => (each.enabled = false))
    expect(await sitting.hex()).toEqual({ available: false })
    hex.change((each) => (each.broken = "Hex is not running"))
    expect(await sitting.hex()).toEqual({ available: false })
    expect(hex.read().ran).toEqual(["stop"])
    expect(
      await meetings({
        ctx: code.ctx as never,
        calling: () => false,
        emit: () => undefined,
        log: () => undefined,
        hex: meetingHex(path.join(folder, "missing")),
      }).hex(),
    ).toEqual({ available: false })
  })

  test("a warning or a question comes by itself once they stop, as a row; other lines do not", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.state.answer = "POINT: mention the warehouse system you built"
    await they("Tell me about your work.")
    await Bun.sleep(200)
    expect(rows()).toHaveLength(0)
    code.state.answer = "WARN: do not promise a price now"
    await they("What will it cost?")
    await eventually(() => rows().length === 1)
    expect(rows()[0]).toMatchObject({ resume: false, metadata: { source: "sayso-meeting" } })
    expect(rows()[0]!.description).toMatch(/^\d\d:\d\d Careful: do not promise a price now$/)
    expect(last().cue).toMatchObject({ kind: "warn" })
    expect(last().cue!.late).toBeUndefined()
    // The transcript went with the request, not into the conversation.
    expect(code.generated.at(-1)).toContain("Them: What will it cost?")
    expect(hidden()).toHaveLength(0)
  })

  test("two cues by themselves are apart, and one already given is not repeated", async () => {
    MEETING.between = 500
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.state.answer = "ASK: which warehouse?"
    await they("The warehouse one.")
    await eventually(() => rows().length === 1)
    const at = Date.now()
    code.state.answer = "ASK: Which warehouse"
    await they("You know, that one.")
    expect(Date.now() - at).toBeGreaterThan(350)
    await Bun.sleep(100)
    expect(rows()).toHaveLength(1)
  })

  test("nothing is asked when the user is already answering, and a cue he outran is marked", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "What will it cost?")
    hex.say("me", "Well,", 10)
    await looked()
    await Bun.sleep(300)
    expect(code.generated).toHaveLength(1)
    let answer!: (text: string) => void
    code.state.answer = () => new Promise((resolve) => (answer = resolve))
    await they("And how long?")
    hex.say("me", "About", 10)
    await looked()
    answer("WARN: no total yet")
    await eventually(() => last().cue?.late === true)
  })

  test("the button leaves it to the model whether to ask or to say", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    for (const [answer, expected] of [
      ["ASK: has anyone counted the stock?", "ask"],
      ["SAY: I will send it in writing", "say"],
      ["WARN: no total yet", "warn"],
      ["two batches", "say"],
    ] as const) {
      code.state.answer = answer
      // oxlint-disable-next-line no-await-in-loop
      expect((await sitting.cue(ID))?.kind).toBe(expected)
      expect(code.generated.at(-1)).toContain("Judge which helps most")
    }
    expect(rows()).toHaveLength(4)
  })

  test("rows wait while the conversation is working", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.info.time = { busy: 5, idle: 1 }
    code.state.running = true
    code.state.answer = "SAY: two batches"
    await sitting.cue(ID)
    await Bun.sleep(150)
    expect(last().cue?.text).toBe("two batches")
    expect(rows()).toHaveLength(0)
    code.info.time = { busy: 5, idle: 6 }
    code.state.running = false
    await eventually(() => rows().length === 1)
  })

  test("the log says what became of each cue, without the words of the meeting", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "what does it cost")
    for (const [answer, outcome] of [
      ["SAY: in writing", "given"],
      ["-", "nothing to say"],
      ["SAY: in writing", "given before"],
    ] as const) {
      code.state.answer = answer
      // oxlint-disable-next-line no-await-in-loop
      await sitting.cue(ID)
      expect(logged.findLast((each) => each.type === "cue")).toMatchObject({ by: "user", outcome, sessionID: ID })
    }
    code.state.down = "no route"
    await sitting.cue(ID)
    expect(logged.findLast((each) => each.type === "cue")).toMatchObject({ outcome: "error", error: "no route" })
    expect(logged.findLast((each) => each.type === "cue")!.ms).toBeNumber()
    expect(JSON.stringify(logged)).not.toContain("what does it cost")
  })

  test("labels follow the language of what they stand beside", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.state.answer = "WARN: 报价别当场答应"
    expect(await sitting.cue(ID)).toMatchObject({ label: "注意：" })
    expect(rows()[0]!.description).toContain("注意：报价别当场答应")
    expect(rows()[0]!.text).toStartWith("旁听提示")
    code.state.answer = "ASK: which SAP version?"
    expect(await sitting.cue(ID)).toMatchObject({ label: "Ask: " })
    hex.say("them", "两个月能换掉吗")
    await sitting.end(ID, true)
    expect(hidden()[0]!.text).toContain("对方: 两个月能换掉吗")
    expect(code.prompts[0]!.text).toBe("旁听结束，整理这场会的纪要。")
  })

  test("minutes the user stops end the meeting, and the transcript stays", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "one more thing")
    code.state.stopped = true
    await sitting.end(ID, true)
    expect(hidden()[0]!.text).toContain("one more thing")
    expect(sitting.states()).toEqual([])
    restored()
  })

  test("a conversation deleted or archived while its meeting waits is cleared without a word", async () => {
    for (const how of ["deleted", "archived"] as const) {
      code.state.down = "no route to the model"
      const sitting = plugin()
      code.state.down = undefined
      // oxlint-disable-next-line no-await-in-loop
      await sitting.start({ sessionID: ID })
      hex.say("them", "hello")
      code.state.down = "no route"
      // oxlint-disable-next-line no-await-in-loop
      await sitting.end(ID, true)
      expect(last().phase).toBe("unfinished")
      if (how === "deleted") code.state.deleted = true
      else Object.assign(code.info.time, { archived: 2 })
      // oxlint-disable-next-line no-await-in-loop
      await eventually(() => last().phase === "done")
      expect(sitting.states()).toEqual([])
      expect(code.stored.get("meetings")).toEqual([])
      if (how === "archived") expect(code.info.permissions).toEqual(OWN)
      code.state.deleted = false
      code.state.down = undefined
      code.info.permissions = structuredClone(OWN)
      code.info.metadata = { other: "kept" }
      Reflect.deleteProperty(code.info.time, "archived")
    }
  })

  test("two failures of the model stop the cues until retried", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.state.down = "no route"
    await sitting.cue(ID)
    expect(last().problem).toBeUndefined()
    await sitting.cue(ID)
    expect(last()).toMatchObject({ problem: "model", detail: "no route" })
    code.state.down = undefined
    await sitting.retry(ID)
    expect(last().problem).toBeUndefined()
    expect(code.info.model).toEqual(MODEL)
  })

  test("a model changed in the conversation gets none of the words", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.info.model = { ...OTHER }
    await eventually(() => last().problem === "modelChanged")
    hex.say("them", "What will it cost?")
    await Bun.sleep(250)
    expect(code.generated).toHaveLength(1)
    await sitting.end(ID, false)
    // The model he chose stays.
    expect(code.info.model).toEqual(OTHER)
    expect(code.info.permissions).toEqual(OWN)
  })

  test("the way back from a changed model is to the meeting's own", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.info.model = { ...OTHER }
    await eventually(() => last().problem === "modelChanged")
    await sitting.retry(ID)
    expect(code.info.model).toEqual(MODEL)
    expect(last().problem).toBeUndefined()
  })

  test("a conversation with no model of its own is given the default one, which the sheet names", async () => {
    Reflect.deleteProperty(code.info, "model")
    const sitting = plugin()
    expect((await sitting.sheet(ID)).model).toMatchObject({ name: "Main", host: "gateway.example" })
    await sitting.start({ sessionID: ID })
    expect(code.info.model).toEqual(MODEL)
  })

  test("it starts while the conversation is working, and leaves its rules alone", async () => {
    code.info.time = { busy: 2, idle: 1 }
    code.state.running = true
    expect(await plugin().start({ sessionID: ID })).toMatchObject({ phase: "listening" })
    await Bun.sleep(150)
    untouched()
  })

  test("a recording that stops is said, can be taken up again, and both reach the minutes", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("them", "First part.")
    await Bun.sleep(80)
    hex.change((each) => (each.state = "idle"))
    await eventually(() => last().problem === "recording")
    untouched()
    await sitting.record(ID)
    expect(last().problem).toBeUndefined()
    hex.say("them", "Second part.")
    await sitting.end(ID, true)
    expect(hidden()[0]!.text).toContain("First part.")
    expect(hidden()[0]!.text).toContain("Second part.")
    restored()
  })

  test("the other side unheard is told, and a long silence stops the cues", async () => {
    Object.assign(MEETING, { noThem: 100, silent: 400 })
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    hex.say("me", "Can you hear me?")
    await eventually(() => last().problem === "noThem")
    await eventually(() => last().problem === "quiet")
    hex.say("me", "Still here.")
    await eventually(() => last().problem !== "quiet")
    expect(hex.read().state).toBe("recording")
  })

  test("a deleted conversation stops the cues and still ends", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    code.state.deleted = true
    await eventually(() => last().problem === "gone")
    expect(hex.read().state).toBe("recording")
    await sitting.end(ID, true)
    expect(hex.read().state).toBe("idle")
    expect(code.stored.get("meetings")).toEqual([])
    expect(meetingOn()).toBe(false)
  })

  test("after the plugin stops mid-meeting it goes on where Hex still records", async () => {
    const first = plugin()
    await first.start({ sessionID: ID })
    hex.say("them", "Before the reload.")
    first.close()
    untouched()
    expect(meetingOn()).toBe(false)
    code.state.answer = "ASK: which one?"
    const second = plugin()
    await second.recover()
    expect(second.states()).toMatchObject([{ phase: "listening" }])
    expect(meetingOn()).toBe(true)
    await looked()
    await Bun.sleep(150)
    expect(code.generated).toHaveLength(1)
    await they("After the reload.")
    await second.end(ID, true)
    restored()
  })

  test("after a crash with the recording over it waits for the user, then ends either way", async () => {
    for (const minutes of [true, false]) {
      const first = plugin()
      // oxlint-disable-next-line no-await-in-loop
      await first.start({ sessionID: ID })
      hex.say("them", "Something.")
      first.close()
      hex.change((each) => (each.state = "idle"))
      const second = plugin()
      // oxlint-disable-next-line no-await-in-loop
      await second.recover()
      expect(second.states()).toMatchObject([{ phase: "unfinished" }])
      expect(meetingOn()).toBe(false)
      untouched()
      // oxlint-disable-next-line no-await-in-loop
      await second.end(ID, minutes)
      restored()
    }
  })

  test("a crash while the minutes were being written finishes them without asking twice", async () => {
    const first = plugin()
    await first.start({ sessionID: ID })
    hex.say("them", "Something.")
    const wait = code.ctx.session.context
    code.ctx.session.context = () => new Promise(() => {})
    void first.end(ID, true)
    await eventually(() => code.prompts.length === 1)
    first.close()
    expect(code.info.permissions).toEqual(DENY)
    code.ctx.session.context = wait
    await plugin().recover()
    await eventually(() => code.stored.get("meetings")?.toString() === "")
    expect(code.prompts).toHaveLength(1)
    restored()
  })

  test("minutes cut off by a server that stopped wait for the user, with the tools back", async () => {
    MEETING.lost = 100
    const first = plugin()
    await first.start({ sessionID: ID })
    hex.say("them", "Something.")
    const prompt = code.ctx.session.prompt
    // Taken, and never answered: the conversation stays marked busy, with nothing running.
    code.ctx.session.prompt = async (input) => {
      code.prompts.push(input)
      code.info.time = { busy: 9, idle: 1 }
      return new Promise(() => {})
    }
    void first.end(ID, true)
    await eventually(() => code.prompts.length === 1)
    first.close()
    code.ctx.session.prompt = prompt
    const second = plugin()
    await second.recover()
    await eventually(() => last().phase === "unfinished")
    untouched()
    await second.end(ID, true)
    restored()
  })

  // The first build of meeting mode took the tools away from the start and kept the rules in the mark.
  test("a mark left with the tools off from the start gets them back at the next start", async () => {
    for (const recording of [true, false]) {
      const first = plugin()
      // oxlint-disable-next-line no-await-in-loop
      await first.start({ sessionID: ID })
      first.close()
      Object.assign(code.info.metadata["sayso.meeting"] as object, { permissions: OWN })
      code.info.permissions = DENY
      if (!recording) hex.change((each) => (each.state = "idle"))
      const second = plugin()
      // oxlint-disable-next-line no-await-in-loop
      await second.recover()
      expect(second.states()).toMatchObject([{ phase: recording ? "listening" : "unfinished" }])
      untouched()
      expect(code.info.metadata["sayso.meeting"]).not.toHaveProperty("permissions")
      // oxlint-disable-next-line no-await-in-loop
      await second.end(ID, false)
      restored()
    }
  })

  test("a cue is read from its tag, and by itself only a warning or a question", () => {
    expect(parseCue("-", "auto")).toBeUndefined()
    expect(parseCue("I think you should say hello", "auto")).toBeUndefined()
    expect(parseCue("SAY: x", "auto")).toBeUndefined()
    expect(parseCue("**WARN：** 总工期和报价别当场答应\n理由如下", "auto")).toEqual({
      kind: "warn",
      text: "总工期和报价别当场答应",
    })
    expect(parseCue("-", "user")).toBeUndefined()
    expect(width("先问期初库存")).toBe(6)
    expect(width("in 2 weeks")).toBe(5)
  })

  test("a line too long is asked for again, and dropped rather than cut", async () => {
    const sitting = plugin()
    await sitting.start({ sessionID: ID })
    const long = `SAY: ${"先把库存清账，".repeat(12)}`
    const answers = [long, "SAY: 先清账"]
    code.state.answer = async () => answers.shift()!
    expect((await sitting.cue(ID))?.text).toBe("先清账")
    expect(code.generated.at(-1)).toContain("too long")
    code.state.answer = long
    expect(await sitting.cue(ID)).toBeUndefined()
    expect(rows()).toHaveLength(1)
  })

  test("the start sheet names the conversation's model and its address, and why it cannot start", async () => {
    const sitting = plugin()
    expect(await sitting.sheet(ID)).toEqual({
      title: "Warehouse consulting",
      model: { name: "Main", provider: "Stand-in", host: "gateway.example" },
    })
    code.info.model = { ...OTHER }
    expect((await sitting.sheet(ID)).model).toMatchObject({ name: "Quick", host: "quick.example:8443" })
    code.info.model = { providerID: "stub", id: "gone" }
    expect((await sitting.sheet(ID)).refusal).toBe("model")
    code.info.model = { ...MODEL }
    await sitting.start({ sessionID: ID })
    expect((await sitting.sheet(ID)).refusal).toBe("meeting")
    await sitting.end(ID, false)
    hex.change((each) => (each.enabled = false))
    expect((await sitting.sheet(ID)).refusal).toBe("hexOff")
  })
})

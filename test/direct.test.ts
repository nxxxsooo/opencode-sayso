import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { DIRECT, Direct, SENTENCE, type DraftEvent, type Screen } from "../src/server/direct"
import { Ears, SPEAKER_MODEL } from "../src/server/ears"
import { LIMITS } from "../src/server/limits"
import { line } from "../src/server/phrases"
import type { Tidied } from "../src/server/polish"
import type { Mouth, Spoken } from "../src/server/speech"
import { Wire } from "../src/server/wire"
import { FakeClock, flush } from "./support/clock"

/** A mouth that says what it is given when the test lets it. */
class FakeMouth implements Mouth {
  behind?: (since: number) => boolean
  cut?: () => void
  said: string[] = []
  hushed = 0
  /** The local engine: the only one a permission is asked and answered through. */
  local = true
  /** Whether the user has heard a sound of what is being said. */
  sounded = true
  /** How much of it they had heard when it is cut. */
  reached = ""
  /** A text's first sound is at the speaker as soon as it is given. */
  instant = false
  private saying: { text: string; settle(spoken: Spoken): void } | undefined

  say(text: string, _voice?: string, began?: () => void) {
    if (this.saying) throw new Error("two texts at once")
    this.said.push(text)
    return new Promise<Spoken>((resolve) => {
      this.saying = { text, settle: resolve }
      if (this.instant) began?.()
    })
  }

  hush() {
    this.hushed++
    this.end(this.sounded ? { how: "cut", text: this.reached } : { how: "lost", text: "" })
  }

  /** The text has been heard to its end, with this much sound of it at the speaker. */
  finish(ms = 60_000) {
    const text = this.saying?.text ?? ""
    this.end({ how: "heard", text, ms })
  }

  /** The voice was waited for in vain. */
  unanswered() {
    this.end({ how: "lost", text: "", unanswered: true })
  }

  /** No speech output could make a sound of it. */
  unread() {
    this.end({ how: "unread", text: "" })
  }

  /** The voice gave out part way through. */
  breakOff() {
    this.end({ how: "cut", text: "", short: true })
  }

  /** The connection went with part of the text at the speaker. */
  droppedWhileSounding() {
    this.end({ how: "lost", text: "", short: true })
  }

  /** The connection went with the text half said. */
  lose() {
    this.end({ how: "lost", text: "" })
  }

  get busy() {
    return this.saying !== undefined
  }

  private end(spoken: Spoken) {
    const saying = this.saying
    this.saying = undefined
    saying?.settle(spoken)
  }
}

interface Prompt {
  sessionID: string
  text: string
  delivery: string
  metadata: { saySo: { taskID: string; call: Record<string, unknown> } }
}

function harness(
  options: {
    hold?: number
    screen?: Screen | null
    polishes?: boolean
    screenOnly?: () => boolean
    voiceChanges?: () => number
  } = {},
) {
  const clock = new FakeClock()
  const prompts: Prompt[] = []
  const replies: Record<string, unknown>[] = []
  const interrupts: string[] = []
  const drafts: Omit<DraftEvent, "id">[] = []
  const draftIDs: string[] = []
  const tasks: string[] = []
  const notices: string[] = []
  const controls: string[] = []
  const ends: string[] = []
  const read: string[] = []
  const replaying: (string | undefined)[] = []
  /** What the interface is told it can control. */
  const controllable: ({ readID: string; paused: boolean } | undefined)[] = []
  const activity: string[] = []
  const previewed: string[] = []
  const created: Record<string, unknown>[] = []
  const removed: string[] = []
  const opened: string[] = []
  const titles: Record<string, string> = { ses_a: "修登录页", ses_b: "写文档" }
  const state = {
    refuse: undefined as string | undefined,
    /** The server takes its time to say that it has the message; `release()` lets it. */
    slow: false,
    release: () => {},
    /** The event that says it has the message never comes. */
    unsaid: false,
    /** Why no session can be made. */
    uncreatable: undefined as string | undefined,
    /** A session's own times of when it was last busy and idle. */
    times: {} as { busy?: number; idle?: number },
    /** The messages the session has in its context. */
    context: [] as unknown[],
    /** Sessions that have been deleted. */
    gone: new Set<string>(),
    /** A session takes its time to be made; `make()` lets it. */
    slowCreate: false,
    make: () => {},
  }
  /** The permission requests the server holds open, which the call may ask it for. */
  const pending = new Set<string>()
  const lookup = { fails: false, hangs: false }
  /** The requests for a tidied version, each answered when the test says so. */
  const polishing: { words: string; cancelled: boolean; answer(text?: string): void }[] = []
  const polish = (words: string) => {
    let settle!: (tidied?: Tidied) => void
    const tidied = new Promise<Tidied | undefined>((resolve) => (settle = resolve))
    const answer = (text?: string) => settle(text ? { text, by: "Claude" } : undefined)
    const request = { words, cancelled: false, answer }
    polishing.push(request)
    return {
      tidied,
      cancel: () => {
        request.cancelled = true
        answer()
      },
    }
  }
  const ctx = {
    session: {
      prompt: async (input: Prompt) => {
        if (state.refuse) throw new Error(state.refuse)
        prompts.push(input)
        const id = `inbox_${prompts.length}`
        const item = { type: "user", delivery: input.delivery, payload: { text: input.text, metadata: input.metadata } }
        if (!state.unsaid) direct.event("session.inbox.enqueued", { sessionID: input.sessionID, inboxID: id, item })
        if (state.slow) await new Promise<void>((resolve) => (state.release = resolve))
        return { id }
      },
      get: async (input: { sessionID: string }) => {
        if (state.gone.has(input.sessionID)) throw new Error("Session not found")
        const parentID = input.sessionID === "ses_child" ? "ses_a" : undefined
        return { title: titles[input.sessionID], parentID, time: state.times }
      },
      context: async () => state.context,
      // It returns at once: no run is under way in any session.
      wait: async () => {},
      create: async (input: Record<string, unknown>) => {
        if (state.slowCreate) await new Promise<void>((resolve) => (state.make = resolve))
        if (state.uncreatable) throw new Error(state.uncreatable)
        created.push(input)
        return { id: `ses_new${created.length}` }
      },
      remove: async (input: { sessionID: string }) => void removed.push(input.sessionID),
      interrupt: async (input: { sessionID: string }) => {
        interrupts.push(input.sessionID)
        return { interrupted: true }
      },
    },
    permission: {
      list: async () => {
        if (lookup.fails) throw new Error("no list")
        if (lookup.hangs) await new Promise<never>(() => undefined)
        return [...pending].map((id) => ({ id }))
      },
      reply: async (input: Record<string, unknown>) => {
        replies.push(input)
      },
    },
    event: {
      // Session events are fed in by the test.
      subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }) }),
    },
  }
  const direct: Direct = new Direct(
    ctx as never,
    {
      draft: ({ id, ...draft }) => {
        draftIDs.push(id)
        drafts.push(draft)
      },
      task: (taskID, text, status) => tasks.push(`${taskID} ${status} ${text}`),
      activity: (busy, label) => activity.push(`${busy} ${label ?? ""}`),
      read: (text, final) => {
        if (final) read.push(text)
      },
      control: (action) => controls.push(action),
      replaying: (messageID) => replaying.push(messageID),
      controls: (reading) => controllable.push(reading),
      previewed: (readID, how) => previewed.push(`${readID} ${how}`),
      opened: (sessionID, page) => opened.push(`${page} ${sessionID}`),
      notice: (message, code) => notices.push(code ?? message),
      end: (reason, code) => ends.push(`${code}: ${reason}`),
    },
    {
      hold: options.hold ?? SENTENCE.hold,
      screenOnly: options.screenOnly,
      voiceChanges: options.voiceChanges,
      ...(options.polishes ? { polish } : {}),
    },
    clock,
  )
  const mouth = new FakeMouth()
  direct.attach(mouth)
  if (options.screen !== null) direct.screen(options.screen ?? { sessionID: "ses_a" })
  let stretches = 0
  const he = {
    /** One stretch of speech, from its first sound to its words. */
    says(text: string) {
      const id = `item_${++stretches}`
      // After whatever happened before it, never at the same moment.
      clock.advance(1)
      direct.began(id, clock.now())
      direct.paused(id)
      direct.heard(id, text)
      return id
    },
    /** A whole message: what he said, and the wait that ends it. */
    async sends(text: string) {
      he.says(text)
      clock.advance(options.hold ?? SENTENCE.hold)
      await flush()
    },
  }
  /** What a session does, as OpenCode reports it. */
  const session = (sessionID: string) => ({
    reads(inbox: number) {
      direct.event("session.inbox.delivered", { sessionID, inboxID: `inbox_${inbox}` })
    },
    starts() {
      direct.event("session.execution.started", { sessionID })
    },
    writes(text: string) {
      direct.event("session.text.ended", { sessionID, text })
    },
    succeeds() {
      direct.event("session.execution.succeeded", { sessionID })
    },
    /** A message goes into its inbox: his own, unless it is told otherwise. */
    enqueues(id: string, item: { type?: string; metadata?: Record<string, unknown> } = {}) {
      const { type = "user", metadata } = item
      const payload = { text: "跑一下。", ...(metadata ? { metadata } : {}) }
      direct.event("session.inbox.enqueued", { sessionID, inboxID: id, item: { type, delivery: "steer", payload } })
    },
    takes(id: string) {
      direct.event("session.inbox.delivered", { sessionID, inboxID: id })
    },
    /** A message he typed, sent and read. */
    types(id = "typed_1") {
      this.enqueues(id)
      this.takes(id)
    },
    calls(name: string) {
      direct.event("session.tool.input.started", { sessionID, name })
    },
    interrupted() {
      direct.event("session.execution.interrupted", { sessionID })
    },
    fails() {
      direct.event("session.execution.failed", { sessionID, error: { message: "boom" } })
    },
    /** He changes how a waiting message is delivered, in the client. */
    turns(inbox: number, delivery: "steer" | "queue") {
      direct.event("session.inbox.delivery.changed", { sessionID, inboxID: `inbox_${inbox}`, delivery })
    },
    cancels(inbox: number) {
      direct.event("session.inbox.cancelled", { sessionID, inboxID: `inbox_${inbox}` })
    },
    raises(id: string, action: string, resources: string[]) {
      pending.add(id)
      direct.event("permission.asked", { sessionID, id, action, resources })
    },
    /** A request that is still waiting after the moment it is given. */
    async asks(id: string, action: string, resources: string[]) {
      this.raises(id, action, resources)
      clock.advance(DIRECT.settling)
      await flush()
    },
  })
  return {
    direct,
    clock,
    mouth,
    he,
    session,
    prompts,
    replies,
    interrupts,
    drafts,
    tasks,
    notices,
    controls,
    ends,
    read,
    replaying,
    controllable,
    activity,
    previewed,
    created,
    removed,
    opened,
    state,
    pending,
    lookup,
    polishing,
    titles,
    sent: () => prompts.map((prompt) => `${prompt.sessionID}: ${prompt.text}`),
    draftIDs,
    states: () => drafts.map((draft) => draft.state),
  }
}

/** The message was sent and the session has started on it. */
async function working(h: ReturnType<typeof harness>, text = "帮我跑一遍测试。", sessionID = "ses_a") {
  await h.he.sends(text)
  h.session(sessionID).starts()
  h.session(sessionID).reads(h.prompts.length)
}

describe("what the user says", () => {
  test("goes to the session as their words alone, once they have been quiet for the hold", async () => {
    const h = harness()
    h.he.says("帮我跑一遍测试。")
    h.clock.advance(SENTENCE.hold - 1)
    await flush()
    expect(h.prompts).toEqual([])
    h.clock.advance(1)
    await flush()
    expect(h.prompts).toHaveLength(1)
    const [prompt] = h.prompts
    expect(prompt.sessionID).toBe("ses_a")
    expect(prompt.text).toBe("帮我跑一遍测试。")
    // It joins a run that is under way instead of waiting for its end.
    expect(prompt.delivery).toBe("steer")
    // What the model is told about it rides beside the words, not in them.
    expect(prompt.metadata.saySo.call).toEqual({ direct: true, joined: false })
    expect(h.drafts.map((draft) => `${draft.state} ${draft.text}`)).toEqual([
      "speaking ",
      "holding ",
      "holding 帮我跑一遍测试。",
      "sent 帮我跑一遍测试。",
    ])
    expect(h.drafts.at(-1)).toMatchObject({ text: "帮我跑一遍测试。", sessionID: "ses_a" })
    expect(h.tasks).toEqual(["task_1 queued 帮我跑一遍测试。"])
  })

  test("is one message when they go on within the hold, which starts again", async () => {
    const h = harness()
    h.he.says("先看一下登录页的样式，")
    h.clock.advance(SENTENCE.hold - 100)
    h.direct.began("more", h.clock.now())
    h.clock.advance(3_000)
    await flush()
    // They are still speaking: nothing has gone.
    expect(h.prompts).toEqual([])
    h.direct.paused("more")
    h.direct.heard("more", "然后把按钮改成红色。")
    h.clock.advance(SENTENCE.hold - 1)
    await flush()
    expect(h.prompts).toEqual([])
    h.clock.advance(1)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页的样式，然后把按钮改成红色。"])
  })

  test("goes when the words arrive, if they come after the hold", async () => {
    const h = harness()
    h.direct.began("a", h.clock.now())
    h.direct.partial("a", "帮我跑")
    h.direct.paused("a")
    h.clock.advance(SENTENCE.hold + 500)
    await flush()
    expect(h.prompts).toEqual([])
    expect(h.drafts.at(-1)).toMatchObject({ state: "holding", text: "帮我跑" })
    h.direct.heard("a", "帮我跑一遍测试。")
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。"])
  })

  test("is not sent when it is nothing, or only the sounds of thinking", async () => {
    const h = harness()
    for (const nothing of ["", "嗯。", "呃，那个……", "Um."]) h.he.says(nothing)
    h.clock.advance(60_000)
    await flush()
    expect(h.prompts).toEqual([])
    expect(h.mouth.said).toEqual([])
    // The strip is cleared of it without a word.
    expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "nothing", text: "" })
  })

  test("is sent when it is a short answer", async () => {
    const h = harness()
    await h.he.sends("好。")
    await h.he.sends("可以")
    await h.he.sends("继续。")
    expect(h.sent()).toEqual(["ses_a: 好。", "ses_a: 可以", "ses_a: 继续。"])
  })

  test("loses the sounds of thinking around what was said", async () => {
    const h = harness()
    h.he.says("嗯。")
    h.he.says("把按钮改成红色。")
    h.he.says("呃……")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 把按钮改成红色。"])
  })

  test("is waited for longer when the sentence breaks off", async () => {
    const h = harness()
    h.he.says("然后再...")
    h.clock.advance(DIRECT.trailing - 2)
    await flush()
    expect(h.prompts).toEqual([])
    h.he.says("跑一遍测试。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 然后再...跑一遍测试。"])
  })

  test("goes as it is when nothing follows a sentence that broke off", async () => {
    const h = harness()
    h.he.says("然后再...")
    h.clock.advance(DIRECT.trailing)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 然后再..."])
  })

  test("does not wait for ever for the words of a stretch: what was made out of it goes instead", async () => {
    const h = harness()
    h.he.says("帮我跑一遍测试。")
    h.direct.began("item_x", h.clock.now())
    h.direct.partial("item_x", "然后提交")
    h.direct.paused("item_x")
    h.clock.advance(DIRECT.words - 1)
    await flush()
    expect(h.sent()).toEqual([])
    h.clock.advance(1)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。然后提交"])
    // Its words, if they come after all, are not a second message.
    h.direct.heard("item_x", "然后提交。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.prompts).toHaveLength(1)
  })

  test("waits for the words of a stretch from when it last stopped", async () => {
    const h = harness()
    h.direct.began("item_x", h.clock.now())
    h.direct.partial("item_x", "帮我跑")
    h.direct.paused("item_x")
    h.clock.advance(DIRECT.words - 1_000)
    // The same stretch goes on, as when it is heard a second time.
    h.direct.began("item_x", h.clock.now())
    h.direct.paused("item_x")
    h.clock.advance(DIRECT.words - 1_000)
    await flush()
    expect(h.sent()).toEqual([])
    h.direct.heard("item_x", "帮我跑一遍测试。")
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。"])
  })

  test("counts them as speaking while any stretch is being said", async () => {
    const h = harness()
    // The microphone heard a stretch begin; the service reports another, whose words are lost.
    h.direct.began("again_1", h.clock.now())
    h.direct.began("item_y", h.clock.now())
    h.direct.paused("item_y")
    h.direct.gone("item_y")
    await flush()
    // Nothing is said over the stretch that is still going on.
    expect(h.mouth.said).toEqual([])
    h.direct.paused("again_1")
    h.direct.heard("again_1", "")
    await flush()
    expect(h.mouth.said).toEqual(["I missed a bit of what you just said. Please say it again."])
  })

  test("leaves out a stretch whose words are lost, shows that, and says so once the rest has gone", async () => {
    const h = harness()
    h.he.says("帮我看一下日志。")
    h.direct.began("item_x", h.clock.now())
    h.direct.partial("item_x", "发的")
    h.direct.paused("item_x")
    h.direct.gone("item_x")
    expect(h.drafts).toContainEqual({ state: "dropped", reason: "unheard", text: "发的" })
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我看一下日志。"])
    expect(h.mouth.said).toEqual(["刚才有一小段没听清，请再说一遍。"])
    // Its words, should they come after all, are not a message.
    h.direct.heard("item_x", "发的那条消息。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.prompts).toHaveLength(1)
  })

  test("goes without a stretch of which nothing was made out", async () => {
    const h = harness()
    h.he.says("帮我跑一遍测试。")
    h.direct.began("item_x", h.clock.now())
    h.direct.paused("item_x")
    h.clock.advance(DIRECT.words)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。"])
  })

  test("is said to be unsent, and shown so, when the session does not take it", async () => {
    const h = harness()
    h.state.refuse = "Session not found"
    await h.he.sends("帮我跑一遍测试。")
    expect(h.mouth.said).toEqual(["这句话没有发出去。"])
    expect(h.drafts.at(-1)).toEqual({
      state: "dropped",
      reason: "failed",
      text: "帮我跑一遍测试。",
      sessionID: "ses_a",
      detail: "Session not found",
    })
    expect(h.tasks.at(-1)).toBe("task_1 failed 帮我跑一遍测试。")
  })

  test("tells the model when it joins a run that is under way", async () => {
    const h = harness()
    h.session("ses_a").starts()
    await h.he.sends("顺便看一下 README。")
    expect(h.prompts[0].metadata.saySo.call.joined).toBe(true)
  })

  test("uses the hold it was set up with", async () => {
    const h = harness({ hold: 2_500 })
    h.he.says("帮我跑一遍测试。")
    h.clock.advance(2_499)
    await flush()
    expect(h.prompts).toEqual([])
    h.clock.advance(1)
    await flush()
    expect(h.prompts).toHaveLength(1)
  })
})

describe("the session it goes to", () => {
  test("is not taken for busy where a stopped server left it marked so", async () => {
    const h = harness()
    h.state.times = { busy: 2_000, idle: 1_000 }
    await h.he.sends("帮我跑一遍测试。")
    await h.he.sends("再跑一遍。")
    await Bun.sleep(LIMITS.runningCheck * 2)
    await flush()
    await h.he.sends("跑完告诉我。")
    expect(h.prompts.at(-1)!.metadata.saySo.call.joined).toBe(false)
  })

  test("is the one on screen when they began to speak", async () => {
    const h = harness()
    h.direct.began("a", h.clock.now())
    h.clock.advance(2_000)
    h.direct.screen({ sessionID: "ses_b" })
    h.direct.paused("a")
    h.direct.heard("a", "把按钮改成红色。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 把按钮改成红色。"])
    // What they say next is for the session they are looking at now.
    await h.he.sends("这一段写得太长了。")
    expect(h.sent().at(-1)).toBe("ses_b: 这一段写得太长了。")
  })

  test("is placed by when the speech began, which is before it was reported", async () => {
    const h = harness()
    h.clock.advance(1_000)
    const began = h.clock.now()
    h.clock.advance(400)
    h.direct.screen({ sessionID: "ses_b" })
    h.clock.advance(100)
    h.direct.began("a", began)
    h.direct.paused("a")
    h.direct.heard("a", "把按钮改成红色。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 把按钮改成红色。"])
  })

  test("is waited for when none is on screen, and the words go to the one that is opened", async () => {
    const h = harness({ screen: {} })
    await h.he.sends("帮我跑一遍测试。")
    expect(h.prompts).toEqual([])
    expect(h.mouth.said).toEqual(["没有打开的会话。打开一个，我再发。"])
    expect(h.drafts.at(-1)).toMatchObject({
      state: "parked",
      text: "帮我跑一遍测试。",
      until: h.clock.now() + DIRECT.parked,
    })
    h.mouth.finish()
    h.clock.advance(12_000)
    h.direct.screen({ sessionID: "ses_b" })
    await flush()
    expect(h.sent()).toEqual(["ses_b: 帮我跑一遍测试。"])
  })

  test("is given up on after half a minute, and the words are shown as dropped", async () => {
    const h = harness({ screen: {} })
    await h.he.sends("帮我跑一遍测试。")
    h.mouth.finish()
    h.clock.advance(DIRECT.parked - 1)
    expect(h.states().at(-1)).toBe("parked")
    h.clock.advance(1)
    await flush()
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "no_session", text: "帮我跑一遍测试。" })
    h.direct.screen({ sessionID: "ses_b" })
    await flush()
    expect(h.prompts).toEqual([])
    // Said once, not again.
    expect(h.mouth.said).toHaveLength(1)
  })

  test("is not reached on another server, which is said and shown", async () => {
    const h = harness({ screen: { sessionID: "ses_far", remote: true } })
    await h.he.sends("Run the tests.")
    expect(h.prompts).toEqual([])
    expect(h.mouth.said).toEqual(["That session is on another server. Voice cannot reach it."])
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "remote", text: "Run the tests." })
  })
})

const PAGE = {
  id: "draft_1",
  directory: "/project",
  agent: "plan",
  model: { providerID: "anthropic", id: "claude", variant: "high" },
}

const onPage = () => harness({ screen: { page: PAGE } })

describe("a message typed on the page while words said there are on their way", () => {
  const page = { id: "draft_1", directory: "/project" }

  test("takes the words to its session, and the one being made for them is not kept", async () => {
    const h = harness({ screen: { page } })
    h.state.slowCreate = true
    await h.he.sends("先看一下登录页。")
    // The app made its own session of the page for what was typed.
    h.direct.screen({ sessionID: "ses_typed", from: "draft_1" })
    await flush()
    h.state.make()
    await flush()
    expect(h.created).toHaveLength(1)
    expect(h.removed).toEqual(["ses_new1"])
    expect(h.opened).toEqual([])
    expect(h.sent()).toEqual(["ses_typed: 先看一下登录页。"])
    await h.he.sends("再跑一遍。")
    expect(h.sent()).toEqual(["ses_typed: 先看一下登录页。", "ses_typed: 再跑一遍。"])
  })

  test("takes the words still waiting with it, and none is made", async () => {
    const h = harness({ screen: { page } })
    h.he.says("先看一下登录页。")
    h.direct.screen({ sessionID: "ses_typed", from: "draft_1" })
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.created).toEqual([])
    expect(h.sent()).toEqual(["ses_typed: 先看一下登录页。"])
  })
})

describe("words said on a new session's page with the key held", () => {
  test("make its session when the key is let go, as one message", async () => {
    const h = onPage()
    h.direct.keyed(true)
    h.he.says("先看一下登录页。")
    h.clock.advance(SENTENCE.hold * 5)
    h.he.says("再写一下文档。")
    await flush()
    expect(h.created).toEqual([])
    h.direct.keyed(false)
    await flush()
    expect(h.created).toHaveLength(1)
    expect(h.sent()).toEqual(["ses_new1: 先看一下登录页。再写一下文档。"])
  })

  test("leave alone a message whose session is already being made", async () => {
    const h = onPage()
    h.state.slowCreate = true
    await h.he.sends("先看一下登录页。")
    h.direct.keyed(true)
    h.he.says("再写一下文档。")
    h.state.make()
    await flush()
    // The first had had its wait: the key holds only what is said with it.
    expect(h.sent()).toEqual(["ses_new1: 先看一下登录页。"])
    h.direct.keyed(false)
    await flush()
    expect(h.sent()).toHaveLength(2)
    expect(h.created).toHaveLength(1)
  })
})

describe("words said on a new session's page", () => {
  test("make its session with what is chosen there, go to it and have it opened", async () => {
    const h = onPage()
    await h.he.sends("帮我跑一遍测试。")
    expect(h.created).toEqual([{ location: { directory: "/project" }, agent: "plan", model: PAGE.model }])
    expect(h.opened).toEqual(["draft_1 ses_new1"])
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。"])
    // The call carries on there, before the interface has said that it shows it.
    await h.he.sends("再跑一遍。")
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。", "ses_new1: 再跑一遍。"])
    expect(h.created).toHaveLength(1)
  })

  test("leave the agent and the model to the app when the page names none", async () => {
    const h = harness({ screen: { page: { id: "draft_1", directory: "/project" } } })
    await h.he.sends("帮我跑一遍测试。")
    expect(h.created).toEqual([{ location: { directory: "/project" } }])
  })

  test("make nothing for opening it, for a noise or for a phrase that acts on the call", async () => {
    const h = onPage()
    await h.he.sends("嗯。")
    await h.he.sends("静音。")
    await flush()
    expect(h.created).toEqual([])
    expect(h.prompts).toEqual([])
  })

  test("make one session for two messages in quick succession", async () => {
    const h = onPage()
    h.state.slowCreate = true
    await h.he.sends("先看一下登录页。")
    await h.he.sends("再写一下文档。")
    expect(h.prompts).toEqual([])
    h.state.make()
    await flush()
    expect(h.created).toHaveLength(1)
    expect(h.sent()).toEqual(["ses_new1: 先看一下登录页。", "ses_new1: 再写一下文档。"])
  })

  test("still make its session when another page is opened before they go", async () => {
    const h = onPage()
    h.he.says("帮我跑一遍测试。")
    h.direct.screen({ sessionID: "ses_b" })
    h.clock.advance(SENTENCE.hold)
    await flush()
    await h.he.sends("再写一下文档。")
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。", "ses_b: 再写一下文档。"])
  })

  test("go to the session that was opened when they are begun after it", async () => {
    const h = onPage()
    h.direct.screen({ sessionID: "ses_b" })
    await h.he.sends("帮我跑一遍测试。")
    expect(h.created).toEqual([])
    expect(h.sent()).toEqual(["ses_b: 帮我跑一遍测试。"])
  })

  test("go on to the session it already made when he comes back to its page and speaks", async () => {
    const h = onPage()
    h.state.slowCreate = true
    h.he.says("帮我跑一遍测试。")
    h.clock.advance(SENTENCE.hold)
    // He switched away before it went: the empty page was left open behind him.
    h.direct.screen({ sessionID: "ses_b" })
    h.state.make()
    await flush()
    h.state.slowCreate = false
    h.direct.screen({ page: PAGE })
    await h.he.sends("另一件事。")
    expect(h.created).toHaveLength(1)
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。", "ses_new1: 另一件事。"])
    // And he is taken there.
    expect(h.opened).toEqual(["draft_1 ses_new1", "draft_1 ses_new1"])
    expect(h.removed).toEqual([])
  })

  test("make a new session when the one its page had made is gone", async () => {
    const h = onPage()
    await h.he.sends("帮我跑一遍测试。")
    h.state.gone.add("ses_new1")
    h.direct.screen({ page: PAGE })
    await h.he.sends("另一件事。")
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。", "ses_new2: 另一件事。"])
  })

  test("are kept with the reason when no session can be made, and go when sent again", async () => {
    const h = onPage()
    h.state.uncreatable = "Model not found"
    await h.he.sends("帮我跑一遍测试。")
    expect(h.prompts).toEqual([])
    expect(h.drafts.at(-1)).toEqual({
      state: "parked",
      text: "帮我跑一遍测试。",
      reason: "failed",
      detail: "Model not found",
    })
    h.mouth.finish()
    // Not given up on as words without a session are.
    h.clock.advance(DIRECT.parked * 2)
    await flush()
    expect(h.states().at(-1)).toBe("parked")
    h.state.uncreatable = undefined
    h.direct.act("send", h.draftIDs.at(-1)!)
    await flush()
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。"])
  })

  test("that were kept do not hold back what is said to another session, and can be discarded", async () => {
    const h = onPage()
    h.state.uncreatable = "Model not found"
    await h.he.sends("帮我跑一遍测试。")
    h.mouth.finish()
    h.direct.screen({ sessionID: "ses_b" })
    await h.he.sends("写一下文档。")
    expect(h.sent()).toEqual(["ses_b: 写一下文档。"])
    expect(h.drafts.at(-1)).toMatchObject({ state: "parked", reason: "failed" })
    h.direct.act("discard", h.draftIDs.at(-1)!)
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "withdrawn", text: "帮我跑一遍测试。" })
  })

  test("that are withdrawn while the session is being made leave no session behind", async () => {
    const h = onPage()
    h.state.slowCreate = true
    await h.he.sends("帮我跑一遍测试。")
    h.direct.act("discard", h.draftIDs.at(-1)!)
    h.state.make()
    await flush()
    expect(h.removed).toEqual(["ses_new1"])
    expect(h.opened).toEqual([])
    expect(h.prompts).toEqual([])
  })

  test("go before the call ends when hanging up follows them", async () => {
    const h = onPage()
    h.state.slowCreate = true
    h.he.says("帮我跑一遍测试。")
    h.he.says("挂断。")
    await flush()
    expect(h.ends).toEqual([])
    h.state.make()
    await flush()
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。"])
    expect(h.ends).toEqual(["voice: Ended by voice"])
  })
})

describe("a fixed phrase", () => {
  test("sends what is waiting at once", async () => {
    const h = harness()
    h.he.says("把按钮改成红色。")
    h.he.says("发送。")
    await flush()
    expect(h.sent()).toEqual(["ses_a: 把按钮改成红色。"])
  })

  test("sends what is waiting from the strip as well", async () => {
    const h = harness()
    h.he.says("把按钮改成红色。")
    h.direct.act("send", h.draftIDs.at(-1)!)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 把按钮改成红色。"])
  })

  test("withdraws what is waiting", async () => {
    const h = harness()
    h.he.says("把按钮改成蓝色。")
    h.he.says("撤回。")
    h.clock.advance(60_000)
    await flush()
    expect(h.prompts).toEqual([])
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "withdrawn", text: "把按钮改成蓝色。" })
    // And nothing is said about it.
    expect(h.mouth.said).toEqual([])
  })

  test("cannot withdraw what has gone, and says so", async () => {
    const h = harness()
    await h.he.sends("把按钮改成蓝色。")
    h.he.says("撤回。")
    await flush()
    expect(h.mouth.said).toEqual(["已经发出去了，撤不回来。"])
    expect(h.prompts).toHaveLength(1)
  })

  test("is only words inside a sentence", async () => {
    const h = harness()
    await h.he.sends("我刚才说撤回的时候它没有反应，你把发送也检查一下。")
    expect(h.sent()).toEqual(["ses_a: 我刚才说撤回的时候它没有反应，你把发送也检查一下。"])
    expect(h.ends).toEqual([])
  })

  test("hangs up, after sending what was waiting", async () => {
    const h = harness()
    h.he.says("把按钮改成红色。")
    h.he.says("挂断。")
    await flush()
    expect(h.sent()).toEqual(["ses_a: 把按钮改成红色。"])
    expect(h.ends).toEqual(["voice: Ended by voice"])
  })

  test("stops the work of the session on screen", async () => {
    const h = harness()
    await working(h)
    h.he.says("停。")
    await flush()
    expect(h.interrupts).toEqual(["ses_a"])
    expect(h.prompts).toHaveLength(1)
    expect(h.tasks.at(-1)).toBe("task_1 cancelled 帮我跑一遍测试。")
  })

  test("mutes the microphone, which only the button undoes", async () => {
    const h = harness()
    h.he.says("静音。")
    await flush()
    expect(h.controls).toEqual(["mute"])
    expect(h.prompts).toEqual([])
  })
})

/** The session's answer is being read. */
async function midReading() {
  const h = harness()
  await working(h)
  h.session("ses_a").writes("🔊 测试都通过了。")
  expect(h.mouth.said).toHaveLength(1)
  return h
}

describe("a phrase said too briefly to stop a reading by itself", () => {
  test("stops the reading and the work", async () => {
    const h = await midReading()
    h.direct.phrase("local_short_1", "停。")
    await flush()
    expect(h.mouth.hushed).toBe(1)
    expect(h.interrupts).toEqual(["ses_a"])
    expect(h.prompts).toHaveLength(1)
  })

  test("hangs up", async () => {
    const h = await midReading()
    h.direct.phrase("local_short_1", "挂了")
    await flush()
    expect(h.ends).toEqual(["voice: Ended by voice"])
    expect(h.prompts).toHaveLength(1)
  })

  test("does nothing muted, or with the key of push to talk not held, or in another's voice", async () => {
    const h = await midReading()
    h.direct.phrase("local_short_1", "停", { score: 0.1, seconds: 0.3, other: true })
    h.direct.muted(true)
    h.direct.phrase("local_short_2", "停")
    await flush()
    expect(h.mouth.hushed).toBe(0)
    expect(h.interrupts).toEqual([])
    expect(h.ends).toEqual([])
  })
})

describe("what is read aloud", () => {
  test("is the passage the session marks, as it is written, and nothing else of its work", async () => {
    const h = harness()
    await working(h)
    h.direct.event("session.tool.input.started", { sessionID: "ses_a", name: "bash" })
    h.session("ses_a").writes("我先看一下测试目录。")
    expect(h.mouth.said).toEqual([])
    h.session("ses_a").writes("🔊 测试都通过了，一共三百六十四个。\n\n| 文件 | 结果 |\n|---|---|\n| a.test.ts | ok |")
    expect(h.mouth.said).toEqual(["测试都通过了，一共三百六十四个。"])
    h.mouth.finish()
    await flush()
    h.session("ses_a").succeeds()
    await flush()
    // The end of the run does not read it a second time.
    expect(h.mouth.said).toHaveLength(1)
    expect(h.read).toEqual(["测试都通过了，一共三百六十四个。"])
    expect(h.tasks.at(-1)).toBe("task_1 done 帮我跑一遍测试。")
  })

  test("is the opening of the answer when the session marked nothing", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes(
      `## 结果\n\n**测试都通过了**，一共三百六十四个。\n\n\`\`\`\nbun test\n\`\`\`\n\n${"后面还有很长的细节。".repeat(40)}`,
    )
    expect(h.mouth.said).toEqual([])
    h.session("ses_a").succeeds()
    await flush()
    expect(h.mouth.said).toHaveLength(1)
    expect(h.mouth.said[0].startsWith("结果 测试都通过了，一共三百六十四个。")).toBe(true)
    expect(h.mouth.said[0].length).toBeLessThanOrEqual(DIRECT.opening)
  })

  test("is nothing when the answer is not to something said on the call", async () => {
    const h = harness()
    h.session("ses_a").starts()
    h.session("ses_a").writes("🔊 这是对他打字的回答。")
    h.session("ses_a").succeeds()
    await flush()
    expect(h.mouth.said).toEqual([])
  })

  test("waits for the session to have read the message it answers", async () => {
    const h = harness()
    h.session("ses_a").starts()
    await h.he.sends("顺便看一下 README。")
    // Written before it read what he said: an answer to something else.
    h.session("ses_a").writes("🔊 登录页改好了。")
    expect(h.mouth.said).toEqual([])
    h.session("ses_a").reads(1)
    h.session("ses_a").writes("🔊 README 没有问题。")
    expect(h.mouth.said).toEqual(["README 没有问题。"])
  })

  test("is one text at a time, in the order written, each named when its session is not on screen", async () => {
    const h = harness()
    await working(h, "帮我跑一遍测试。", "ses_a")
    h.direct.screen({ sessionID: "ses_b" })
    await working(h, "这一段写得太长了。", "ses_b")
    h.session("ses_a").writes("🔊 测试都通过了。")
    h.session("ses_b").writes("🔊 我把这一段缩短了。")
    await flush()
    expect(h.mouth.said).toEqual(["修登录页：测试都通过了。"])
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toEqual(["修登录页：测试都通过了。", "我把这一段缩短了。"])
  })

  test("stops when they speak, and the rest is not said again", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 测试都通过了，一共三百六十四个。")
    h.direct.began("b", h.clock.now())
    await flush()
    expect(h.mouth.hushed).toBe(1)
    h.direct.paused("b")
    h.direct.heard("b", "好。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.mouth.said).toHaveLength(1)
    expect(h.sent().at(-1)).toBe("ses_a: 好。")
  })

  test("waits while they are speaking and while their words are held, and is said after", async () => {
    const h = harness()
    await working(h)
    h.direct.began("b", h.clock.now())
    h.session("ses_a").writes("🔊 测试都通过了。")
    expect(h.mouth.said).toEqual([])
    h.direct.paused("b")
    h.direct.heard("b", "还有一件事。")
    expect(h.mouth.said).toEqual([])
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.mouth.said).toEqual(["测试都通过了。"])
  })

  test("is said afterwards when they spoke before a sound of it", async () => {
    const h = harness()
    await working(h)
    h.mouth.sounded = false
    h.session("ses_a").writes("🔊 测试都通过了。")
    h.he.says("嗯。")
    await flush()
    expect(h.mouth.said).toEqual(["测试都通过了。", "测试都通过了。"])
  })

  test("says that the session failed", async () => {
    const h = harness()
    await working(h)
    h.direct.event("session.execution.failed", { sessionID: "ses_a", error: { message: "Provider overloaded" } })
    await flush()
    expect(h.mouth.said).toEqual(["会话出错了，详情在屏幕上。"])
    expect(h.tasks.at(-1)).toBe("task_1 failed 帮我跑一遍测试。")
  })
})

describe("a permission request", () => {
  test("is put as a question that names its session, and what they say after hearing it to the end answers it", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    expect(h.mouth.said).toEqual(["修登录页：需要你的许可：bash，git push。允许一次，还是拒绝？"])
    h.mouth.finish()
    await flush()
    h.he.says("允许一次。")
    await flush()
    expect(h.replies).toEqual([{ sessionID: "ses_a", requestID: "per_1", decision: "once" }])
    expect(h.mouth.said.at(-1)).toBe("已允许。")
    // The answer was not a message.
    expect(h.prompts).toHaveLength(1)
  })

  test("is rejected by voice too", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["rm -rf build"])
    h.mouth.finish()
    await flush()
    h.he.says("拒绝。")
    await flush()
    expect(h.replies).toEqual([{ sessionID: "ses_a", requestID: "per_1", decision: "reject" }])
    expect(h.mouth.said.at(-1)).toBe("已拒绝。")
  })

  test("is not answered by words said over the question, which is put once more", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
    expect(h.prompts).toHaveLength(1)
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "permission", text: "允许。" })
    expect(h.mouth.said).toEqual([
      "修登录页：需要你的许可：bash，git push。允许一次，还是拒绝？",
      "修登录页：需要你的许可：bash，git push。允许一次，还是拒绝？",
    ])
    h.mouth.finish()
    await flush()
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([{ sessionID: "ses_a", requestID: "per_1", decision: "once" }])
  })

  test("is put once more after words said over it that could not be taken down", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    const question = h.mouth.said[0]
    h.direct.began("item_x", h.clock.now())
    h.direct.paused("item_x")
    h.direct.gone("item_x")
    await flush()
    expect(h.mouth.said).toEqual([question, "刚才有一小段没听清，请再说一遍。"])
    h.mouth.finish()
    await flush()
    // Nobody has heard the question to its end, so it is asked before anything can answer it.
    expect(h.mouth.said.at(-1)).toBe(question)
    h.mouth.finish()
    await flush()
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([{ sessionID: "ses_a", requestID: "per_1", decision: "once" }])
  })

  test("is left to the screen when sound without words cuts it short time after time", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    const question = h.mouth.said[0]
    // A cough, or the call's own voice come back through the microphone: the question stops each time.
    h.he.says("")
    await flush()
    h.he.says("")
    await flush()
    expect(h.mouth.said).toEqual([question, question, question])
    h.he.says("")
    await flush()
    expect(h.mouth.said.at(-1)).toBe(line("onScreen", "zh"))
    expect(h.replies).toEqual([])
    // What they say next is for the session again.
    h.mouth.finish()
    await flush()
    await h.he.sends("先别推。")
    expect(h.prompts.at(-1)?.text).toBe("先别推。")
  })

  test("is asked again when its sound did not reach the speaker, and what is said meanwhile does not answer it", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    // The question ended, but the audio helper had dropped some of it: the wire reports it lost.
    h.mouth.lose()
    await flush()
    expect(h.mouth.said).toHaveLength(2)
    expect(h.mouth.said[1]).toBe(h.mouth.said[0])
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
    h.mouth.finish()
    await flush()
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([{ sessionID: "ses_a", requestID: "per_1", decision: "once" }])
  })

  test("is left to the screen after a second answer that is neither, and they can speak to the session again", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    h.mouth.finish()
    await flush()
    h.he.says("它要推到哪个分支？")
    await flush()
    expect(h.mouth.said.at(-1)).toBe("修登录页：没听清。允许一次，还是拒绝？")
    h.mouth.finish()
    await flush()
    h.he.says("一直允许吧。")
    await flush()
    expect(h.mouth.said.at(-1)).toBe("请在屏幕上决定。")
    expect(h.replies).toEqual([])
    expect(h.prompts).toHaveLength(1)
    h.mouth.finish()
    await h.he.sends("它要推到哪个分支？")
    expect(h.sent().at(-1)).toBe("ses_a: 它要推到哪个分支？")
  })

  test("is not asked about any more once it was answered on screen", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    h.direct.event("permission.replied", { sessionID: "ses_a", requestID: "per_1" })
    await flush()
    expect(h.mouth.hushed).toBe(1)
    await h.he.sends("允许。")
    expect(h.replies).toEqual([])
    // With no question open it is a message like any other.
    expect(h.sent().at(-1)).toBe("ses_a: 允许。")
  })

  test("is asked one at a time, each answer going to the request that was asked", async () => {
    const h = harness()
    await working(h, "帮我跑一遍测试。", "ses_a")
    h.direct.screen({ sessionID: "ses_b" })
    await working(h, "发布文档。", "ses_b")
    await h.session("ses_a").asks("per_1", "bash", ["bun test"])
    await h.session("ses_b").asks("per_2", "bash", ["git push"])
    expect(h.mouth.said).toEqual(["修登录页：需要你的许可：bash，bun test。允许一次，还是拒绝？"])
    h.mouth.finish()
    await flush()
    h.he.says("拒绝。")
    await flush()
    expect(h.replies).toEqual([{ sessionID: "ses_a", requestID: "per_1", decision: "reject" }])
    h.mouth.finish()
    await flush()
    expect(h.mouth.said.at(-1)).toBe("写文档：需要你的许可：bash，git push。允许一次，还是拒绝？")
    h.mouth.finish()
    await flush()
    h.he.says("可以。")
    await flush()
    expect(h.replies.at(-1)).toEqual({ sessionID: "ses_b", requestID: "per_2", decision: "once" })
  })

  test("is left to the screen when the session has nothing from the call", async () => {
    const h = harness()
    h.session("ses_a").starts()
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    await flush()
    expect(h.mouth.said).toEqual([])
  })

  test("still lets them hang up", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    h.mouth.finish()
    await flush()
    h.he.says("挂断。")
    await flush()
    expect(h.ends).toEqual(["voice: Ended by voice"])
    expect(h.replies).toEqual([])
  })
})

describe("a connection that drops", () => {
  test("has a passage that was not all said read again on the next one", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 测试都通过了，一共三百六十四个。")
    h.direct.dropped()
    h.mouth.lose()
    await flush()
    // Nobody to say it until the call is connected again.
    expect(h.mouth.said).toHaveLength(1)
    const next = new FakeMouth()
    h.direct.resumed(false)
    h.direct.attach(next)
    expect(next.said).toEqual(["测试都通过了，一共三百六十四个。"])
  })

  test("says so when words that were being made out went with it", async () => {
    const h = harness()
    h.he.says("先看一下登录页，")
    h.direct.began("b", h.clock.now())
    h.direct.partial("b", "然后把按钮")
    h.direct.dropped()
    await flush()
    // What had been heard whole is not kept back.
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页，"])
    const next = new FakeMouth()
    h.direct.resumed(false)
    h.direct.attach(next)
    expect(next.said).toEqual(["刚才换了连接，最后那句没记下来，请再说一遍。"])
  })

  test("says so when they spoke while nobody was listening", () => {
    const h = harness()
    h.direct.dropped()
    const next = new FakeMouth()
    h.direct.resumed(true)
    h.direct.attach(next)
    expect(next.said).toEqual([
      "The connection changed and I did not take down what you said last. Please say it again.",
    ])
  })

  test("says nothing when nothing was lost", () => {
    const h = harness()
    h.direct.began("a", h.clock.now())
    h.direct.dropped()
    const next = new FakeMouth()
    h.direct.resumed(false)
    h.direct.attach(next)
    expect(next.said).toEqual([])
    expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "nothing" })
  })
})

describe("a voice that gives out part way through", () => {
  test("has a permission question asked again in full, and no yes taken before it is heard", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    const question = h.mouth.said[0]
    h.mouth.breakOff()
    await flush()
    expect(h.mouth.said).toEqual([question, question])
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
  })

  test("leaves a question to the screen when it cannot be said at all", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    for (const _ of [1, 2, 3]) {
      h.mouth.breakOff()
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await flush()
    }
    expect(h.mouth.said.at(-1)).toBe(line("onScreen", "zh"))
    h.mouth.finish()
    await flush()
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
  })

  test("does not say an answer again by itself", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 测试都通过了。")
    h.mouth.breakOff()
    await flush()
    expect(h.mouth.said).toHaveLength(1)
  })

  test("says nothing over again in another voice after a drop, except a question", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 测试都通过了。")
    h.direct.dropped()
    h.mouth.droppedWhileSounding()
    await flush()
    const next = new FakeMouth()
    h.direct.resumed(false, true)
    h.direct.attach(next)
    expect(next.said).toEqual([])
  })
})

describe("polishing", () => {
  const WORDS = "嗯，帮我帮我跑一遍测试。"
  const TIDY = "帮我跑一遍测试。"
  const ready = async (words = WORDS) => {
    const h = harness({ polishes: true })
    await h.he.sends(words)
    return h
  }

  test("waits for the tidied version and puts it under their words, marked with whose model it was", async () => {
    const h = await ready()
    expect(h.prompts).toEqual([])
    expect(h.polishing.map((request) => request.words)).toEqual([WORDS])
    expect(h.drafts.at(-1)).toEqual({ state: "holding", text: WORDS })
    h.polishing[0].answer(TIDY)
    await flush()
    expect(h.sent()).toEqual([`ses_a: ${WORDS}\n\nClaude 整理：${TIDY}`])
    expect(h.prompts[0].metadata.saySo.call).toMatchObject({ direct: true, tidied: "Claude" })
    expect(h.drafts.at(-1)).toMatchObject({ state: "sent", text: WORDS })
    expect(h.tasks).toEqual([`task_1 queued ${WORDS}`])
  })

  test("sends the plain words when there is nothing to add", async () => {
    const h = await ready()
    h.polishing[0].answer()
    await flush()
    expect(h.sent()).toEqual([`ses_a: ${WORDS}`])
  })

  test("gives way to more speech, and asks again about the whole message", async () => {
    const h = await ready()
    h.he.says("然后看一下结果。")
    expect(h.polishing[0].cancelled).toBe(true)
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.prompts).toEqual([])
    h.polishing[1].answer("帮我跑一遍测试，然后看一下结果。")
    await flush()
    expect(h.sent()).toEqual([`ses_a: ${WORDS}然后看一下结果。\n\nClaude 整理：帮我跑一遍测试，然后看一下结果。`])
  })

  for (const [how, withdraw] of [
    ["the button", (h: ReturnType<typeof harness>) => h.direct.act("discard", h.draftIDs.at(-1)!)],
    ["the phrase", (h: ReturnType<typeof harness>) => void h.he.says("撤回")],
  ] as const)
    test(`sends nothing when the message is withdrawn during the wait by ${how}`, async () => {
      const h = await ready()
      withdraw(h)
      h.polishing[0].answer(TIDY)
      h.clock.advance(60_000)
      await flush()
      expect(h.prompts).toEqual([])
      expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "withdrawn" })
    })

  for (const [how, send] of [
    ["the button", (h: ReturnType<typeof harness>) => h.direct.act("send", h.draftIDs.at(-1)!)],
    ["the phrase", (h: ReturnType<typeof harness>) => void h.he.says("发送")],
    ["hanging up", (h: ReturnType<typeof harness>) => void h.he.says("挂断")],
  ] as const)
    test(`sends the plain words at once, and once, on ${how}`, async () => {
      const h = await ready()
      send(h)
      await flush()
      h.polishing[0].answer(TIDY)
      h.clock.advance(60_000)
      await flush()
      expect(h.sent()).toEqual([`ses_a: ${WORDS}`])
      expect(h.polishing).toHaveLength(1)
    })

  test("is not given up with the wait for a session to be opened", async () => {
    const h = harness({ polishes: true, screen: null })
    await h.he.sends(WORDS)
    h.direct.screen({ sessionID: "ses_b" })
    h.clock.advance(DIRECT.parked)
    h.polishing[0].answer(TIDY)
    await flush()
    expect(h.sent()).toEqual([`ses_b: ${WORDS}\n\nClaude 整理：${TIDY}`])
  })

  test("sends nothing after the call has ended", async () => {
    const h = await ready()
    h.direct.close()
    await flush()
    expect(h.polishing[0].cancelled).toBe(true)
    expect(h.prompts).toEqual([])
  })
})

const askedPermission = async () => {
  const h = harness()
  await working(h)
  await h.session("ses_a").asks("per_1", "bash", ["bun test"])
  return h
}

/** A's question, put and heard to its end with A on screen. */
const heardPermission = async () => {
  const h = await askedPermission()
  await flush()
  h.mouth.finish()
  await flush()
  return h
}

test("permissions go by the switch of only my voice as it stands at each request", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "switch-"))
  writeFileSync(path.join(directory, "voice.json"), JSON.stringify({ model: SPEAKER_MODEL.sha256, vector: [1, 0] }))
  const ears = new Ears({ directory })
  const h = harness({ screenOnly: () => ears.guarded() })
  await working(h)
  /** What is replied when yes is said after the request has been put. */
  const answered = async (request: string) => {
    await h.session("ses_a").asks(request, "bash", ["bun test"])
    await flush()
    h.mouth.finish()
    await flush()
    await h.he.sends("可以。")
    return h.replies.map((reply) => reply.requestID)
  }
  expect(await answered("per_1")).toEqual([])
  ears.setOn(false)
  h.direct.event("permission.replied", { sessionID: "ses_a", requestID: "per_1" })
  h.mouth.finish()
  await flush()
  expect(await answered("per_2")).toEqual(["per_2"])
  h.mouth.finish()
  ears.setOn(true)
  expect(await answered("per_3")).toEqual(["per_2"])
  rmSync(directory, { recursive: true })
})

/** The question put by voice with the switch off, on the real `Ears`. */
const switchOff = async (heard = true) => {
  const directory = mkdtempSync(path.join(tmpdir(), "switch-"))
  writeFileSync(
    path.join(directory, "voice.json"),
    JSON.stringify({ model: SPEAKER_MODEL.sha256, vector: [1, 0], off: true }),
  )
  const ears = new Ears({ directory })
  const h = harness({ screenOnly: () => ears.guarded(), voiceChanges: () => ears.changes() })
  await working(h)
  await h.session("ses_a").asks("per_1", "bash", ["bun test"])
  await flush()
  if (heard) {
    h.mouth.finish()
    await flush()
  }
  return { h, ears, done: () => rmSync(directory, { recursive: true }) }
}

describe("a permission question and a change of the switch of only my voice", () => {
  test("on while the yes is said and off before its words are in: nothing is approved", async () => {
    const { h, ears, done } = await switchOff()
    h.clock.advance(1)
    h.direct.began("yes", h.clock.now())
    ears.setOn(true)
    h.direct.paused("yes")
    ears.setOn(false)
    h.direct.heard("yes", "允许。")
    await flush()
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.replies).toEqual([])
    expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "screen" })
    done()
  })

  test("on and off again before anything is said: no later yes approves it", async () => {
    const { h, ears, done } = await switchOff()
    ears.setOn(true)
    ears.setOn(false)
    await h.he.sends("允许。")
    await h.he.sends("允许。")
    expect(h.replies).toEqual([])
    done()
  })

  test("on and off again while it is being read: it is not answered by voice", async () => {
    const { h, ears, done } = await switchOff(false)
    ears.setOn(true)
    ears.setOn(false)
    h.mouth.finish()
    await flush()
    await h.he.sends("允许。")
    expect(h.replies).toEqual([])
    done()
  })

  test("the voice removed during it: it is not answered by voice either", async () => {
    const { h, ears, done } = await switchOff()
    await ears.remove()
    await h.he.sends("允许。")
    expect(h.replies).toEqual([])
    done()
  })

  test("the next request, put after the change, is answered by voice", async () => {
    const { h, ears, done } = await switchOff()
    ears.setOn(true)
    ears.setOn(false)
    await h.he.sends("允许。")
    h.direct.event("permission.replied", { sessionID: "ses_a", requestID: "per_1" })
    h.mouth.finish()
    await flush()
    await h.session("ses_a").asks("per_2", "bash", ["ls"])
    await flush()
    h.mouth.finish()
    await flush()
    await h.he.sends("允许。")
    expect(h.replies).toMatchObject([{ requestID: "per_2" }])
    done()
  })
})

describe("a permission question and a change of screen", () => {
  test("after a switch to another session, yes approves nothing and is that session's", async () => {
    const h = await heardPermission()
    h.direct.screen({ sessionID: "ses_b" })
    await h.he.sends("可以。")
    expect(h.replies).toEqual([])
    expect(h.sent().at(-1)).toBe("ses_b: 可以。")
  })

  test.each([
    ["another session", { sessionID: "ses_b" }],
    ["a new session's page", { page: { id: "draft_1", directory: "/project" } }],
    ["no session", {}],
  ])("away to %s and back again, it stays disarmed and is not asked again", async (_, away) => {
    const h = await heardPermission()
    h.direct.screen(away)
    h.direct.screen({ sessionID: "ses_a" })
    const said = h.mouth.said.length
    const sent = h.prompts.length
    await h.he.sends("可以。")
    expect(h.replies).toEqual([])
    expect(h.prompts).toHaveLength(sent)
    expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "screen", text: "可以。" })
    expect(h.mouth.said).toHaveLength(said)
  })

  test("back again, anything longer than a bare answer is sent as usual", async () => {
    const h = await heardPermission()
    h.direct.screen({ sessionID: "ses_b" })
    h.direct.screen({ sessionID: "ses_a" })
    await h.he.sends("允许之前先看一下分支。")
    expect(h.sent().at(-1)).toBe("ses_a: 允许之前先看一下分支。")
  })

  test("a switch while it is being read disarms it, and it is not asked again", async () => {
    const h = await askedPermission()
    await flush()
    h.direct.screen({ sessionID: "ses_b" })
    const said = h.mouth.said.length
    h.mouth.lose()
    await flush()
    expect(h.mouth.said).toHaveLength(said)
    await h.he.sends("可以。")
    expect(h.replies).toEqual([])
  })

  test("with the screen unchanged, however often it is reported, yes still approves", async () => {
    const h = await heardPermission()
    h.direct.screen({ sessionID: "ses_a" })
    h.he.says("可以。")
    await flush()
    expect(h.replies).toMatchObject([{ requestID: "per_1", decision: "once" }])
  })

  test("an answer begun before the switch still counts", async () => {
    const h = await heardPermission()
    h.clock.advance(1)
    h.direct.began("s9", h.clock.now())
    h.clock.advance(1)
    h.direct.screen({ sessionID: "ses_b" })
    h.direct.paused("s9")
    h.direct.heard("s9", "可以。")
    await flush()
    expect(h.replies).toMatchObject([{ sessionID: "ses_a", decision: "once" }])
  })

  test("one of another session, read while he stays where he is, is still answered by voice", async () => {
    const h = harness()
    await working(h)
    h.direct.screen({ sessionID: "ses_b" })
    await h.session("ses_a").asks("per_1", "bash", ["bun test"])
    await flush()
    expect(h.mouth.said.at(-1)).toContain("修登录页")
    h.mouth.finish()
    await flush()
    h.he.says("可以。")
    await flush()
    expect(h.replies).toMatchObject([{ sessionID: "ses_a", decision: "once" }])
  })
})

describe("a permission request with only the user's voice taken", () => {
  test("is left to the screen: nothing said answers it", async () => {
    const h = harness({ screenOnly: () => true })
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["bun test"])
    await flush()
    expect(h.mouth.said).toHaveLength(1)
    expect(h.mouth.said[0]).not.toContain("允许一次")
    h.mouth.finish()
    await flush()
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
  })
})

describe("a passage read again", () => {
  const PASSAGE = "测试都通过了。"
  test("is read at once, as it was written, and says which answer it is from", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    expect(h.mouth.said).toEqual([PASSAGE])
    expect(h.replaying).toEqual(["msg_1"])
    h.mouth.finish()
    await flush()
    expect(h.replaying).toEqual(["msg_1", undefined])
    expect(h.prompts).toEqual([])
  })

  test("stops what is being read, and what was waiting still waits", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 第一段。")
    h.session("ses_a").writes("🔊 第二段。")
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    await flush()
    h.mouth.finish()
    await flush()
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toEqual(["第一段。", PASSAGE, "第一段。", "第二段。"])
  })

  test("does not lose the answer it cuts short, before a sound of it: that is read after all of the replay", async () => {
    const h = harness()
    await working(h)
    h.mouth.sounded = false
    h.session("ses_a").writes("🔊 新的回答还没有念。")
    h.direct.replay("ses_a", "msg_1", ["改好了。", "都过了。"])
    await flush()
    await heardOut(h)
    expect(h.mouth.said).toEqual(["新的回答还没有念。", "改好了。", "都过了。", "新的回答还没有念。"])
  })

  test("goes on with an answer it cut part way from the sentence it was at", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 第一句。第二句。")
    h.mouth.reached = "第一句。第"
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    await flush()
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toEqual(["第一句。第二句。", PASSAGE, "第二句。"])
  })

  test("is not followed by the answer it cut where that is the one asked for", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 这一段话刚开始念就又点了播放。")
    h.direct.replay("ses_a", "msg_1", ["这一段话刚开始念就又点了播放。"])
    await flush()
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toHaveLength(2)
  })

  test("that is stopped leaves the answer it cut to be read", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 新的回答。")
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    await flush()
    h.direct.stopReading()
    await flush()
    expect(h.mouth.said).toEqual(["新的回答。", PASSAGE, "新的回答。"])
  })

  test("starts again when it is clicked while it is being read", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    await flush()
    expect(h.mouth.said).toEqual([PASSAGE, PASSAGE])
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toHaveLength(2)
  })

  test("is cut off by speech, and not said again", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    h.direct.began("item", h.clock.now())
    await flush()
    expect(h.mouth.hushed).toBe(1)
    h.direct.paused("item")
    h.direct.heard("item", "好了。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.mouth.said).toEqual([PASSAGE])
  })

  test("waits its turn while words are waiting to be sent", async () => {
    const h = harness()
    h.he.says("帮我跑一遍测试。")
    h.direct.replay("ses_a", "msg_1", [PASSAGE])
    expect(h.mouth.said).toEqual([])
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.mouth.said).toEqual([PASSAGE])
  })

  for (const sounded of [true, false])
    test(`has a question it cut short asked again after it, ${sounded ? "heard in part" : "not yet heard"}`, async () => {
      const h = await askedPermission()
      h.mouth.sounded = sounded
      const [question] = h.mouth.said
      h.direct.replay("ses_a", "msg_1", [PASSAGE])
      h.direct.replay("ses_a", "msg_1", [PASSAGE])
      await flush()
      h.mouth.finish()
      await flush()
      expect(h.mouth.said.at(-1)).toBe(question)
      expect(h.mouth.said.filter((said) => said === question)).toHaveLength(2)
      expect(h.replies).toEqual([])
    })

  test("is no question heard: words begun over it answer nothing", async () => {
    const h = await askedPermission()
    h.direct.replay("ses_a", "msg_1", ["允许一次"])
    await flush()
    h.he.says("允许一次")
    await flush()
    expect(h.replies).toEqual([])
    expect(h.prompts).toHaveLength(1)
  })
})

describe("a session that is quicker than the answer that it has the message", () => {
  test("its passage is read and the message is done, though the run was over before the message had its name", async () => {
    const h = harness()
    h.state.slow = true
    await h.he.sends("一周有几天？")
    expect(h.prompts).toHaveLength(1)
    const s = h.session("ses_a")
    s.starts()
    s.reads(1)
    s.writes("🔊 一周有七天。")
    s.succeeds()
    h.state.release()
    await flush()
    expect(h.mouth.said).toEqual(["一周有七天。"])
    expect(h.tasks.at(-1)).toStartWith("task_1 done")
    // The next run is another message's: this one has no part in it.
    s.starts()
    s.writes("🔊 别的事情。")
    s.succeeds()
    await flush()
    expect(h.tasks.at(-1)).toStartWith("task_1 done")
  })

  test("a passage written before the message had its name is read while the run goes on", async () => {
    const h = harness()
    h.state.slow = true
    await h.he.sends("一周有几天？")
    const s = h.session("ses_a")
    s.starts()
    s.reads(1)
    s.writes("🔊 一周有七天。")
    h.state.release()
    await flush()
    expect(h.mouth.said).toEqual(["一周有七天。"])
    expect(h.tasks.at(-1)).toStartWith("task_1 running")
    h.mouth.finish()
    s.succeeds()
    await flush()
    // And is not read a second time when the run ends.
    expect(h.mouth.said).toEqual(["一周有七天。"])
    expect(h.tasks.at(-1)).toStartWith("task_1 done")
  })

  test("a message cancelled before it had its name is cancelled, not left waiting", async () => {
    const h = harness()
    h.state.slow = true
    await h.he.sends("帮我跑一遍测试。")
    h.session("ses_a").cancels(1)
    h.state.release()
    await flush()
    expect(h.tasks.at(-1)).toStartWith("task_1 cancelled")
  })

  test("a run that failed before the message had its name is said to have failed", async () => {
    const h = harness()
    h.state.slow = true
    await h.he.sends("帮我跑一遍测试。")
    const s = h.session("ses_a")
    s.starts()
    s.reads(1)
    h.direct.event("session.execution.failed", { sessionID: "ses_a", error: { message: "boom" } })
    h.state.release()
    await flush()
    expect(h.tasks.at(-1)).toStartWith("task_1 failed")
    expect(h.mouth.said).toEqual(["会话出错了，详情在屏幕上。"])
  })
})

describe("a question put to a session in the middle of its work", () => {
  test("its answer does not swallow the result of the work that was under way", async () => {
    const h = harness()
    await working(h, "重构登录模块。")
    const s = h.session("ses_a")
    // They ask something while it works; the session reads it, answers, and carries on.
    h.direct.event("session.tool.input.started", { sessionID: "ses_a", name: "edit" })
    await h.he.sends("还要多久？")
    s.reads(2)
    s.writes("🔊 大约五分钟。")
    await flush()
    expect(h.mouth.said).toEqual(["大约五分钟。"])
    h.mouth.finish()
    // The work ends with a reply that marks nothing for reading.
    s.writes("重构完成了，登录模块现在分成三个文件。测试都通过。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toHaveLength(2)
    expect(h.mouth.said[1]).toStartWith("重构完成了")
  })

  test("an answer that is also the last reply is read once", async () => {
    const h = harness()
    await working(h, "重构登录模块。")
    const s = h.session("ses_a")
    await h.he.sends("还要多久？")
    s.reads(2)
    s.writes("🔊 已经好了，一共三个文件。")
    s.succeeds()
    await flush()
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toEqual(["已经好了，一共三个文件。"])
  })
})

describe("nothing but an answer to this question, heard to its end, begun after it, on this connection", () => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- of these tests alone
  async function asked() {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    return { h, question: h.mouth.said[0] }
  }

  /** The connection goes and another takes its place. */
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- of these tests alone
  function again(h: ReturnType<typeof harness>) {
    h.direct.dropped()
    h.mouth.lose()
    h.direct.resumed(false)
    const next = new FakeMouth()
    h.direct.attach(next)
    return next
  }

  test("a drop after the question was heard disarms it, and it is asked again in full", async () => {
    const { h, question } = await asked()
    h.mouth.finish()
    await flush()
    h.direct.dropped()
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
    h.direct.resumed(false)
    const next = new FakeMouth()
    h.direct.attach(next)
    await flush()
    expect(next.said).toEqual([question])
    next.finish()
    await flush()
    h.he.says("允许。")
    await flush()
    expect(h.replies).toHaveLength(1)
  })

  test("a drop while it is being asked has it asked once, in full", async () => {
    const { h, question } = await asked()
    const next = again(h)
    await flush()
    expect(next.said).toEqual([question])
    next.finish()
    await flush()
    expect(next.said).toEqual([question])
  })

  test("words whose beginning nobody heard decide nothing", async () => {
    const { h } = await asked()
    h.mouth.finish()
    await flush()
    h.clock.advance(1_000)
    h.direct.heard("unannounced", "允许。")
    await flush()
    h.direct.began("placeless", undefined)
    h.direct.paused("placeless")
    h.direct.heard("placeless", "允许。")
    await flush()
    expect(h.replies).toEqual([])
  })

  test("words that were only half made out decide nothing", async () => {
    const { h } = await asked()
    h.mouth.finish()
    await flush()
    h.clock.advance(1)
    h.direct.began("half", h.clock.now())
    h.direct.partial("half", "允许")
    h.direct.paused("half")
    h.clock.advance(DIRECT.words)
    await flush()
    expect(h.replies).toEqual([])
  })

  test("a question with no sound, or too little of it, was not heard", async () => {
    for (const ms of [0, 200]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after another
      const { h, question } = await asked()
      h.mouth.finish(ms)
      // oxlint-disable-next-line no-await-in-loop
      await flush()
      expect(h.mouth.said).toEqual([question, question])
      h.he.says("允许。")
      // oxlint-disable-next-line no-await-in-loop
      await flush()
      expect(h.replies).toEqual([])
    }
  })
})

describe("the wait before a message goes", () => {
  test("can be changed while one is waiting, and counts from when they stopped", async () => {
    const h = harness({ hold: 3_000 })
    h.he.says("帮我跑一遍测试。")
    h.clock.advance(800)
    h.direct.wait(1_000)
    h.clock.advance(199)
    await flush()
    expect(h.prompts).toEqual([])
    h.clock.advance(1)
    await flush()
    expect(h.prompts).toHaveLength(1)
  })

  test("over, what they go on to say is a message of its own, and nothing is lost", async () => {
    const h = harness()
    await h.he.sends("帮我跑一遍测试。")
    await h.he.sends("顺便看一下日志。")
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。", "ses_a: 顺便看一下日志。"])
  })
})

describe("while the microphone is held open", () => {
  test("pauses do not cut the message, and letting go sends it at once", async () => {
    const h = harness()
    h.direct.keyed(true)
    h.he.says("先看一下登录页。")
    h.clock.advance(SENTENCE.hold * 5)
    h.he.says("再写一下文档。")
    h.clock.advance(SENTENCE.hold * 5)
    await flush()
    expect(h.prompts).toEqual([])
    expect(h.drafts.at(-1)).toEqual({ state: "holding", text: "先看一下登录页。再写一下文档。" })
    h.direct.keyed(false)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。再写一下文档。"])
  })

  test("words still being made out when he lets go go as soon as they are in", async () => {
    const h = harness()
    h.direct.keyed(true)
    h.direct.began("a", h.clock.now())
    h.direct.keyed(false)
    h.direct.paused("a")
    await flush()
    expect(h.prompts).toEqual([])
    h.direct.heard("a", "帮我跑一遍测试。")
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。"])
  })

  for (const [what, keys] of [
    ["a tap to open", (h: ReturnType<typeof harness>) => (h.direct.keyed(true), h.direct.keyed(false, true))],
    ["a tap to mute", (h: ReturnType<typeof harness>) => (h.direct.muted(false), h.direct.muted(true))],
    [
      "two quick taps",
      (h: ReturnType<typeof harness>) => {
        h.direct.keyed(true)
        h.direct.keyed(false, true)
        h.direct.muted(true)
      },
    ],
  ] as const) {
    test(`${what} leaves a reading going`, async () => {
      const h = harness()
      h.direct.replay("ses_a", "msg_1", ["改好了。", "都过了。"])
      keys(h)
      expect(h.mouth.hushed).toBe(0)
      h.mouth.finish()
      await flush()
      expect(h.mouth.said).toHaveLength(2)
    })
  }

  test("a hold stops a replay for good, one that is between its pieces too", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["改好了。", "都过了。"])
    h.direct.keyed(true)
    h.mouth.finish()
    await flush()
    h.direct.keyed(true, false, true)
    h.direct.keyed(false)
    await flush()
    expect(h.mouth.said).toHaveLength(1)
  })

  test("a reading stops once the press is a hold, and nothing is read until he lets go", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["改好了。"])
    expect(h.mouth.said).toHaveLength(1)
    h.direct.keyed(true)
    expect(h.mouth.hushed).toBe(0)
    h.direct.keyed(true, false, true)
    expect(h.mouth.hushed).toBe(1)
    h.mouth.finish()
    await flush()
    h.direct.replay("ses_a", "msg_2", ["又改了。"])
    expect(h.mouth.said).toHaveLength(1)
    h.direct.keyed(false)
    expect(h.mouth.said).toHaveLength(2)
  })
})

describe("sentences begun on different screens", () => {
  test("are told apart in what the interface hears of them", async () => {
    const h = harness()
    h.he.says("先看一下登录页。")
    const first = h.draftIDs.at(-1)!
    h.direct.screen({ sessionID: "ses_b" })
    h.he.says("再写一下文档。")
    const second = h.draftIDs.at(-1)!
    expect(second).not.toBe(first)
    h.clock.advance(SENTENCE.hold)
    await flush()
    const sent = h.drafts.flatMap((draft, index) => (draft.state === "sent" ? [[draft.text, h.draftIDs[index]]] : []))
    expect(sent).toEqual([
      ["先看一下登录页。", first],
      ["再写一下文档。", second],
    ])
  })

  test("are messages of their own, each to the session it began on", async () => {
    const h = harness()
    h.he.says("先看一下登录页。")
    h.direct.screen({ sessionID: "ses_b" })
    h.he.says("再写一下文档。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。", "ses_b: 再写一下文档。"])
  })

  test("stay apart when the first one's words come after the second has begun", async () => {
    const h = harness()
    h.clock.advance(1)
    h.direct.began("a", h.clock.now())
    h.direct.paused("a")
    h.direct.screen({ sessionID: "ses_b" })
    h.clock.advance(1)
    h.direct.began("b", h.clock.now())
    h.direct.heard("a", "先看一下登录页。")
    await flush()
    h.direct.paused("b")
    h.direct.heard("b", "再写一下文档。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。", "ses_b: 再写一下文档。"])
  })

  test("survive a dropped connection apart", async () => {
    const h = harness()
    h.he.says("先看一下登录页。")
    h.direct.screen({ sessionID: "ses_b" })
    h.he.says("再写一下文档。")
    h.direct.dropped()
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。", "ses_b: 再写一下文档。"])
  })
})

describe("a change of connection that lost words", () => {
  test("is said once", async () => {
    const h = harness()
    h.clock.advance(1)
    h.direct.began("a", h.clock.now())
    h.direct.dropped()
    const next = new FakeMouth()
    expect(h.direct.resumed(true)).toBe(true)
    h.direct.attach(next)
    expect(next.said).toEqual([line("missed", "en")])
    next.finish()
    await flush()
    h.direct.dropped()
    expect(h.direct.resumed(false)).toBe(false)
  })
})

describe("a bare answer while a permission request waits on screen", () => {
  for (const [name, setup] of [
    ["with Grok", { local: false }],
    ["with only the user's voice taken", { screenOnly: true }],
    ["when the question could not be read aloud", { unread: true }],
  ] as const) {
    const asked = async () => {
      const h = harness("screenOnly" in setup ? { screenOnly: () => true } : {})
      if ("local" in setup) h.mouth.local = false
      await working(h)
      await h.session("ses_a").asks("per_1", "bash", ["git push"])
      if ("unread" in setup) h.mouth.unread()
      else h.mouth.finish()
      await flush()
      return h
    }

    test(`is not sent, and the strip is told why, ${name}`, async () => {
      const h = await asked()
      const sent = h.prompts.length
      for (const words of ["允许。", "拒绝。", "可以。"]) {
        // oxlint-disable-next-line no-await-in-loop -- one answer after another
        await h.he.sends(words)
        expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "screen", text: words })
      }
      expect(h.prompts).toHaveLength(sent)
      expect(h.replies).toEqual([])
    })

    test(`sends anything longer as usual, ${name}`, async () => {
      const h = await asked()
      await h.he.sends("允许之前先看一下分支。")
      expect(h.sent().at(-1)).toBe("ses_a: 允许之前先看一下分支。")
    })

    test(`is still not sent when the request is settled before the hold is over, ${name}`, async () => {
      const h = await asked()
      const sent = h.prompts.length
      h.he.says("允许。")
      h.direct.event("permission.replied", { sessionID: "ses_a", requestID: "per_1" })
      h.clock.advance(SENTENCE.hold)
      await flush()
      expect(h.prompts).toHaveLength(sent)
    })

    test(`is sent when the request that waits is another session's, ${name}`, async () => {
      const h = await asked()
      h.direct.screen({ sessionID: "ses_b" })
      await h.he.sends("可以。")
      expect(h.sent().at(-1)).toBe("ses_b: 可以。")
    })

    test(`is sent as before once nothing is waiting, ${name}`, async () => {
      const h = await asked()
      h.direct.event("permission.replied", { sessionID: "ses_a", requestID: "per_1" })
      await h.he.sends("可以。")
      expect(h.sent().at(-1)).toBe("ses_a: 可以。")
    })
  }
})

const askedUnder = async (state: { on: boolean }) => {
  const h = harness({ screenOnly: () => state.on })
  await working(h)
  await h.session("ses_a").asks("per_1", "bash", ["git push"])
  h.mouth.finish()
  await flush()
  return h
}

describe("a voice enrolled or removed during a call", () => {
  test("after the question was put by voice: the yes decides nothing and is not sent", async () => {
    const state = { on: false }
    const h = await askedUnder(state)
    state.on = true
    const sent = h.prompts.length
    await h.he.sends("允许。")
    expect(h.replies).toEqual([])
    expect(h.prompts).toHaveLength(sent)
    expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "screen" })
  })

  test("enrolled while the yes is being said: it decides nothing", async () => {
    const state = { on: false }
    const h = await askedUnder(state)
    h.clock.advance(1)
    h.direct.began("yes", h.clock.now())
    state.on = true
    h.direct.paused("yes")
    h.direct.heard("yes", "允许。")
    await flush()
    expect(h.replies).toEqual([])
  })

  test("removed: the next yes answers by voice again", async () => {
    const state = { on: true }
    const h = await askedUnder(state)
    state.on = false
    await h.session("ses_a").asks("per_2", "bash", ["ls"])
    await flush()
    h.mouth.finish()
    await flush()
    await h.he.says("允许。")
    await flush()
    expect(h.replies).toHaveLength(1)
  })
})

describe("a permission request with Grok", () => {
  test("is said to be waiting on screen, and nothing said answers it", async () => {
    const h = harness()
    h.mouth.local = false
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    expect(h.mouth.said).toEqual(["修登录页：想运行一条命令，请在屏幕上决定。"])
    h.mouth.finish()
    await flush()
    for (const words of ["允许。", "允许一次。", "拒绝。"]) {
      h.he.says(words)
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      await flush()
    }
    expect(h.replies).toEqual([])
  })

  test("is not armed by a fall from the local engine", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    h.mouth.finish()
    await flush()
    h.direct.dropped()
    const next = new FakeMouth()
    next.local = false
    h.direct.resumed(false)
    h.direct.attach(next)
    next.finish()
    await flush()
    h.he.says("允许。")
    await flush()
    expect(next.said[0]).toContain("请在屏幕上决定")
    expect(h.replies).toEqual([])
  })
})

const NOTICE = "修登录页：想运行一条命令，请在屏幕上决定。"
const decided = (h: ReturnType<typeof harness>, id = "per_1") => {
  h.pending.delete(id)
  h.direct.event("permission.replied", { sessionID: "ses_a", requestID: id })
}
const withGrok = async () => {
  const h = harness()
  h.mouth.local = false
  await working(h)
  return h
}
const later = async (h: ReturnType<typeof harness>, ms = DIRECT.settling) => {
  h.clock.advance(ms)
  await flush()
}

describe("a permission request that may be gone before it is spoken of", () => {
  for (const local of [false, true])
    test(`is never spoken of when it is approved at once (local ${local})`, async () => {
      const h = harness()
      h.mouth.local = local
      await working(h)
      h.session("ses_a").raises("per_1", "shell", ["git push"])
      h.clock.advance(5)
      decided(h)
      await later(h, 10_000)
      expect(h.mouth.said).toEqual([])
    })

  test("is not spoken of when its session stopped working meanwhile", async () => {
    const h = await withGrok()
    h.session("ses_a").raises("per_1", "shell", ["git push"])
    h.direct.event("session.execution.interrupted", { sessionID: "ses_a" })
    await later(h)
    expect(h.mouth.said).toEqual([])
  })

  test("is spoken when it really waits, and says what kind of thing it is, not what", async () => {
    const h = await withGrok()
    h.session("ses_a").raises("per_1", "shell", ["cat <<'EOF' > a.py\nimport os\nEOF"])
    await later(h, DIRECT.settling - 1)
    expect(h.mouth.said).toEqual([])
    await later(h, 1)
    expect(h.mouth.said).toEqual([NOTICE])
    expect(h.replies).toEqual([])
  })

  test("has its notice stopped when it is approved on screen in the middle of it", async () => {
    const h = await withGrok()
    await h.session("ses_a").asks("per_1", "shell", ["git push"])
    expect(h.mouth.busy).toBe(true)
    decided(h)
    await flush()
    expect(h.mouth.hushed).toBe(1)
    expect(h.mouth.said).toEqual([NOTICE])
  })

  test("is dropped when it is approved while queued behind an answer", async () => {
    const h = await withGrok()
    h.session("ses_a").writes("🔊 改好了。")
    await h.session("ses_a").asks("per_1", "shell", ["git push"])
    decided(h)
    h.mouth.finish()
    await later(h)
    expect(h.mouth.said).toEqual(["改好了。"])
    expect(h.mouth.hushed).toBe(0)
  })

  test("is dropped when the word that it was approved never came", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 改好了。")
    await h.session("ses_a").asks("per_1", "shell", ["git push"])
    h.pending.delete("per_1")
    h.mouth.finish()
    await later(h)
    expect(h.mouth.said).toEqual(["改好了。"])
    await h.he.sends("允许。")
    expect(h.replies).toEqual([])
    expect(h.sent().at(-1)).toBe("ses_a: 允许。")
  })

  test("is spoken when the server cannot say whether it still waits", async () => {
    const h = await withGrok()
    h.lookup.fails = true
    await h.session("ses_a").asks("per_1", "shell", ["git push"])
    expect(h.mouth.said).toEqual([NOTICE])
  })

  test("is spoken when the server does not answer whether it still waits", async () => {
    const h = await withGrok()
    h.lookup.hangs = true
    await h.session("ses_a").asks("per_1", "shell", ["git push"])
    await later(h, DIRECT.lookup)
    expect(h.mouth.said).toEqual([NOTICE])
  })
})

describe("an answer read in pieces", () => {
  const PIECES = ["第一段。", "第二段。", "第三段。"]

  test("goes piece by piece as one reading", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", PIECES)
    for (const _ of PIECES) {
      h.mouth.finish()
      // oxlint-disable-next-line no-await-in-loop -- one piece after another
      await flush()
    }
    expect(h.mouth.said).toEqual(PIECES)
    expect(h.replaying.at(-1)).toBeUndefined()
    expect(h.replaying.filter((id) => id === undefined)).toHaveLength(1)
  })

  test("is ended by being stopped", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", PIECES)
    h.direct.stopReading()
    await flush()
    expect(h.mouth.said).toEqual(["第一段。"])
    expect(h.mouth.busy).toBe(false)
  })

  test("is ended by speaking over it", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", PIECES)
    h.mouth.hush()
    await flush()
    expect(h.mouth.said).toEqual(["第一段。"])
  })

  test("stopping what is read stops an answer of the session as well", async () => {
    const h = harness()
    await working(h)
    const session = h.session("ses_a")
    session.writes("🔊 第一段。\n\n细节在屏幕上。")
    session.succeeds()
    await flush()
    expect(h.mouth.busy).toBe(true)
    h.direct.stopReading()
    await flush()
    expect(h.mouth.busy).toBe(false)
    expect(h.mouth.said).toHaveLength(1)
  })

  test("a question stopped that way is not put again, and was not heard", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    h.direct.stopReading()
    await flush()
    expect(h.mouth.said).toHaveLength(1)
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
  })

  test("gives way to another", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", PIECES)
    h.direct.replay("ses_a", "msg_2", ["别的。"])
    await flush()
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toEqual(["第一段。", "别的。"])
  })
})

describe("with only the user's own voice taken", () => {
  const theirs = { other: false, seconds: 3 }
  const another = { other: true, seconds: 3 }

  const heard = (h: ReturnType<typeof harness>, id: string, text: string, voice: typeof theirs) => {
    h.clock.advance(1)
    h.direct.began(id, h.clock.now())
    h.direct.paused(id)
    h.direct.heard(id, text, voice)
  }

  test("someone else's words are shown and not sent, and go when the user says so", async () => {
    const h = harness()
    heard(h, "a", "把数据库删掉。", another)
    h.clock.advance(SENTENCE.hold * 2)
    await flush()
    expect(h.prompts).toEqual([])
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "voice", text: "把数据库删掉。" })
    const name = h.draftIDs.at(-1)!
    expect(h.direct.act("keep", name)).toBe(true)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 把数据库删掉。"])
    expect(h.direct.act("keep", name)).toBe(false)
  })

  test("they are left out of the message the user is making, which goes without them", async () => {
    const h = harness()
    heard(h, "a", "帮我跑一遍测试。", theirs)
    heard(h, "b", "中午吃什么？", another)
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。"])
  })

  test("a fixed phrase in another voice is not obeyed", async () => {
    const h = harness()
    await working(h)
    heard(h, "a", "停一下。", another)
    await flush()
    expect(h.interrupts).toEqual([])
  })
})

/** Two messages waiting, one per session, the first of them still shown where the click was made. */
const two = () => {
  const h = harness()
  h.direct.keyed(true)
  h.he.says("先看一下登录页。")
  const first = h.draftIDs.at(-1)!
  h.direct.screen({ sessionID: "ses_b" })
  h.he.says("再写一下文档。")
  return { h, first, second: h.draftIDs.at(-1)! }
}

describe("Send and Discard on the strip", () => {
  test("discard the message that was clicked, though another has begun since", async () => {
    const { h, first } = two()
    h.direct.act("discard", first)
    h.direct.keyed(false)
    await flush()
    expect(h.sent()).toEqual(["ses_b: 再写一下文档。"])
  })

  test("do nothing for a message that is no longer there", async () => {
    const { h, first } = two()
    h.direct.act("discard", first)
    h.direct.act("discard", first)
    h.direct.act("send", first)
    await flush()
    expect(h.prompts).toEqual([])
    h.direct.keyed(false)
    await flush()
    expect(h.sent()).toEqual(["ses_b: 再写一下文档。"])
  })

  test("send the message that was clicked, and not one begun after it", async () => {
    const h = harness()
    h.he.says("先看一下登录页。")
    const first = h.draftIDs.at(-1)!
    h.direct.screen({ sessionID: "ses_b" })
    h.direct.began("late", h.clock.now() + 1)
    h.direct.act("send", first)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。"])
  })
})

const holding = () => {
  const h = harness()
  const lag = { behind: true }
  h.mouth.behind = () => lag.behind
  h.direct.keyed(true)
  h.he.says("先看一下登录页。")
  return { h, lag }
}

describe("the key let go while recognition is behind", () => {
  test("waits for a stretch captured during the hold, and sends one message", async () => {
    const { h, lag } = holding()
    const captured = h.clock.now()
    h.clock.advance(100)
    h.direct.keyed(false)
    await flush()
    h.clock.advance(200)
    h.direct.began("late", captured)
    h.direct.paused("late")
    h.direct.heard("late", "再写一下文档。")
    lag.behind = false
    h.clock.advance(100)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。再写一下文档。"])
  })

  test("does not wait for more than a second with Grok", async () => {
    const { h } = holding()
    h.mouth.local = false
    h.direct.keyed(false)
    h.clock.advance(DIRECT.caughtUp - 100)
    await flush()
    expect(h.prompts).toEqual([])
    h.clock.advance(200)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。"])
  })

  test("sends at once when nothing is outstanding", async () => {
    const { h, lag } = holding()
    lag.behind = false
    h.direct.keyed(false)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。"])
  })
})

describe("when nothing can be read aloud", () => {
  test("the answer is left on screen, he is told, and the next one is tried", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("改好了。")
    h.session("ses_a").succeeds()
    await flush()
    const said = h.mouth.said.length
    h.mouth.unread()
    await flush()
    expect(h.mouth.said).toHaveLength(said)
    expect(h.notices).toEqual(["readUnavailable"])
    await h.he.sends("再跑一遍。")
    h.session("ses_a").reads(2)
    h.session("ses_a").starts()
    h.session("ses_a").writes("跑完了。")
    h.session("ses_a").succeeds()
    await flush()
    expect(h.mouth.said.at(-1)).toContain("跑完了")
    expect(h.ends).toEqual([])
  })

  test("a permission question is decided on screen, and nothing said answers it", async () => {
    const h = harness()
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["git push"])
    await flush()
    const said = h.mouth.said.length
    h.mouth.unread()
    await flush()
    expect(h.mouth.said).toHaveLength(said)
    expect(h.notices).toEqual(["askUnread"])
    h.he.says("允许。")
    await flush()
    expect(h.replies).toEqual([])
  })
})

const said = (h: ReturnType<typeof harness>, id: string) => {
  h.clock.advance(1)
  h.direct.began(id, h.clock.now())
  h.direct.paused(id)
}

describe("left-out words beside the message being made", () => {
  const theirs = { other: false, seconds: 3 }
  const another = { other: true, seconds: 3 }

  test("are sent by name, on their own, and Discard by name leaves them where they are", async () => {
    const h = harness()
    said(h, "a")
    h.direct.heard("a", "中午吃什么？", another)
    const name = h.draftIDs.at(-1)!
    h.direct.keyed(true)
    said(h, "b")
    h.direct.heard("b", "帮我跑一遍测试。", theirs)
    const mine = h.draftIDs.at(-1)!
    h.direct.act("discard", name)
    h.direct.act("keep", name)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 中午吃什么？"])
    said(h, "c")
    h.direct.heard("c", "然后提交。", theirs)
    h.direct.act("discard", mine)
    h.direct.keyed(false)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 中午吃什么？"])
  })

  test("do not delay the key's release once the voice is known, and are not sent with the rest", async () => {
    const h = harness()
    h.direct.keyed(true)
    said(h, "a")
    h.direct.heard("a", "帮我跑一遍测试。", theirs)
    said(h, "b")
    h.direct.another("b")
    h.direct.keyed(false)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。"])
    h.direct.heard("b", "中午吃什么？", another)
    await flush()
    expect(h.sent()).toHaveLength(1)
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "voice", text: "中午吃什么？" })
  })

  test("that could not be taken down are not reported as lost", async () => {
    const h = harness()
    said(h, "a")
    h.direct.another("a")
    h.direct.gone("a")
    expect(h.drafts.at(-1)).toEqual({ state: "dropped", reason: "nothing", text: "" })
    expect(h.mouth.said).toEqual([])
  })

  test("go to the page they were said on, by the session it has become", async () => {
    const h = onPage()
    said(h, "a")
    h.direct.heard("a", "中午吃什么？", another)
    const name = h.draftIDs.at(-1)!
    await h.he.sends("帮我跑一遍测试。")
    h.direct.screen({ sessionID: "ses_b" })
    h.direct.act("keep", name)
    await flush()
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。", "ses_new1: 中午吃什么？"])
    expect(h.created).toHaveLength(1)
  })

  test("make the session of their page when nothing else was said there", async () => {
    const h = onPage()
    said(h, "a")
    h.direct.heard("a", "帮我跑一遍测试。", another)
    const name = h.draftIDs.at(-1)!
    h.direct.screen({ sessionID: "ses_b" })
    h.direct.act("keep", name)
    await flush()
    expect(h.opened).toEqual(["draft_1 ses_new1"])
    expect(h.sent()).toEqual(["ses_new1: 帮我跑一遍测试。"])
  })
})

describe("words held back that were said before the screen changed", () => {
  const another = { other: true, seconds: 3 }

  for (const early of [false, true])
    test(`go where they were begun, over an open question${early ? ", known early" : ""}`, async () => {
      const h = await askedPermission()
      h.mouth.finish()
      await flush()
      h.clock.advance(1)
      h.direct.began("a", h.clock.now())
      h.clock.advance(1)
      h.direct.screen({ sessionID: "ses_b" })
      h.direct.paused("a")
      if (early) h.direct.another("a")
      h.direct.heard("a", "把数据库删掉。", another)
      h.direct.act("keep", h.draftIDs.at(-1)!)
      await flush()
      expect(h.sent().at(-1)).toBe("ses_a: 把数据库删掉。")
    })
})

const leftOpen = () => {
  const { h } = holding()
  h.clock.advance(1)
  h.direct.began("late", h.clock.now())
  h.direct.keyed(false)
  return h
}

describe("a stretch the key ended, on the local voice", () => {
  test("has the detector end what is open at once", () => {
    const { h } = holding()
    let cuts = 0
    h.mouth.cut = () => void cuts++
    h.direct.keyed(false)
    expect(cuts).toBe(1)
  })

  test("waits for the words however long they take, and sends one message", async () => {
    const h = leftOpen()
    // The detector has ended it; only its words are to come.
    h.mouth.behind = () => false
    h.direct.paused("late")
    h.clock.advance(2_400)
    await flush()
    expect(h.prompts).toEqual([])
    h.direct.heard("late", "只看一下表结构。")
    h.clock.advance(100)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。只看一下表结构。"])
  })

  test("sends what is there when the last words cannot be had, and says that they were lost", async () => {
    const h = leftOpen()
    h.mouth.behind = () => false
    h.direct.paused("late")
    h.clock.advance(3_000)
    h.direct.gone("late")
    h.clock.advance(100)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。"])
    expect(h.drafts.some((draft) => draft.state === "dropped" && draft.reason === "unheard")).toBe(true)
    expect(h.mouth.said).toContain(line("unheard", "zh"))
  })

  test("leaves out what turns out to be someone else's", async () => {
    const h = leftOpen()
    h.mouth.behind = () => false
    h.direct.paused("late")
    h.clock.advance(2_400)
    h.direct.heard("late", "中午吃什么？", { other: true, seconds: 3 })
    h.clock.advance(100)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页。"])
  })

  test("holds it with Grok, as before", async () => {
    const { h } = holding()
    h.mouth.local = false
    h.clock.advance(1)
    h.direct.began("late", h.clock.now())
    h.direct.keyed(false)
    h.clock.advance(DIRECT.caughtUp + 500)
    await flush()
    expect(h.prompts).toEqual([])
  })
})

describe("a voice being tried", () => {
  test("waits until the whole of an answer has been read", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["第一段。", "第二段。"])
    h.direct.preview("mia", "试听。", "p")
    for (let piece = 0; piece < 3; piece++) {
      h.mouth.finish()
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await flush()
    }
    expect(h.mouth.said).toEqual(["第一段。", "第二段。", "试听。"])
  })

  test("is not ended by the stop of an answer", async () => {
    const h = harness()
    h.direct.preview("mia", "试听。", "p")
    h.direct.stopReading()
    expect(h.mouth.busy).toBe(true)
  })

  const interrupted: [string, (h: ReturnType<typeof harness>) => void][] = [
    ["spoken over", (h) => h.direct.began("item_1", h.clock.now())],
    ["cut by the talk key", (h) => h.direct.keyed(true, false, true)],
    ["left without a connection", (h) => (h.direct.dropped(), h.mouth.lose())],
    ["ended with the call", (h) => h.direct.close()],
  ]
  for (const [how, interrupt] of interrupted) {
    test(`is stopped, not failed, when ${how} before it sounds`, async () => {
      const h = harness()
      h.mouth.sounded = false
      h.direct.preview("mia", "试听。", "p")
      interrupt(h)
      await flush()
      expect(h.previewed).toEqual(["p stopped"])
    })
  }

  test("is told as stopped when the call ends before its turn", () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["第一段。"])
    h.direct.preview("mia", "试听。", "p")
    h.direct.close()
    expect(h.previewed).toEqual(["p stopped"])
  })
})

describe("a change of engine during a call", () => {
  test("has a gap only when nothing of the user's is in the making and nothing is being said", async () => {
    const h = harness()
    expect(h.direct.between()).toBe(true)
    h.he.says("帮我跑一遍测试。")
    expect(h.direct.between()).toBe(false)
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.direct.between()).toBe(true)
    expect(h.prompts).toHaveLength(1)
  })

  test("begins nothing new while it is held off", async () => {
    const h = harness()
    await working(h)
    h.direct.holdOff(true)
    h.session("ses_a").writes("🔊 好了。")
    await flush()
    expect(h.mouth.said).toEqual([])
    h.direct.holdOff(false)
    await flush()
    expect(h.mouth.said).toHaveLength(1)
  })

  test("has an open permission request asked again by the new voice, and never taken as approved", async () => {
    const h = harness()
    // Grok's mouth: the request is only said to be waiting on screen.
    h.mouth.local = false
    h.direct.attach(h.mouth)
    await working(h)
    await h.session("ses_a").asks("per_1", "bash", ["rm -rf build"])
    await flush()
    await h.mouth.finish()
    const next = new FakeMouth()
    h.direct.dropped()
    h.direct.attach(next)
    h.direct.reask()
    await flush()
    expect(next.said).toHaveLength(1)
    expect(next.said[0]).toContain("rm -rf build")
    expect(h.replies).toEqual([])
  })
})

describe("muted while a message is in the making", () => {
  test("it is kept in sight and not sent, until unmuted, and then waits its pause again", async () => {
    const h = harness()
    h.he.says("先看一下登录页，")
    h.direct.muted(true)
    h.clock.advance(SENTENCE.hold * 20)
    await flush()
    expect(h.prompts).toEqual([])
    expect(h.drafts.at(-1)).toEqual({ state: "muted", text: "先看一下登录页，" })
    h.direct.muted(false)
    await flush()
    expect(h.prompts).toEqual([])
    h.clock.advance(SENTENCE.hold * 2)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页，"])
  })

  test("it goes when sent by hand, and goes nowhere when discarded", async () => {
    for (const action of ["send", "discard"] as const) {
      const h = harness()
      h.he.says("帮我跑一遍测试。")
      h.direct.muted(true)
      h.direct.act(action, h.draftIDs.at(-1)!)
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await flush()
      expect(h.sent()).toEqual(action === "send" ? ["ses_a: 帮我跑一遍测试。"] : [])
      expect(h.drafts.at(-1)!.state).toBe(action === "send" ? "sent" : "dropped")
    }
  })

  test("it does not keep an answer or a permission request from being said", async () => {
    const h = harness()
    await h.he.sends("清一下构建目录。")
    h.he.says("帮我跑一遍测试。")
    h.direct.muted(true)
    await h.session("ses_a").asks("per_1", "bash", ["rm -rf build"])
    expect(h.mouth.said).toHaveLength(1)
  })

  test("a tap of the key is not a release: nothing is sent for it", async () => {
    const h = harness()
    h.he.says("先看一下登录页，")
    h.direct.keyed(true)
    h.direct.keyed(false, true)
    await flush()
    expect(h.prompts).toEqual([])
    h.clock.advance(SENTENCE.hold * 2)
    await flush()
    expect(h.sent()).toEqual(["ses_a: 先看一下登录页，"])
  })
})

const readingPieces = () => {
  const h = harness()
  let done = 0
  h.direct.replay("ses_a", "msg_1", ["第一段。", "第二段。"])
  return { ...h, over: () => void done++, done: () => done }
}

describe("hanging up while something is being read", () => {
  test("lets the passage be read to its end, and nothing after it", async () => {
    const h = readingPieces()
    await flush()
    expect(h.direct.wind(h.over)).toBe(true)
    expect(h.mouth.hushed).toBe(0)
    h.session("ses_a").writes("后来的回答。")
    h.mouth.finish()
    await flush()
    expect(h.done()).toBe(0)
    h.mouth.finish()
    await flush()
    expect(h.mouth.said).toEqual(["第一段。", "第二段。"])
    expect(h.done()).toBe(1)
  })

  test("drops what else was waiting, and hears nothing more", async () => {
    const h = harness()
    await working(h)
    h.direct.replay("ses_a", "msg_1", ["读这一段。"])
    await flush()
    h.session("ses_a").writes("另一个回答。")
    h.session("ses_a").succeeds()
    expect(h.direct.wind(() => undefined)).toBe(true)
    h.he.says("再跑一遍。")
    h.mouth.finish()
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.mouth.said).toEqual(["读这一段。"])
    expect(h.prompts.length).toBe(1)
  })

  test("is just hanging up when nothing is being read", () => {
    const h = harness()
    expect(h.direct.wind(() => undefined)).toBe(false)
  })

  test("by saying so, goes on with the passage from the sentence the words broke into", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["改好了。测试也过了。还有一件事。"])
    await flush()
    h.mouth.reached = "改好了。测试"
    h.he.says("挂断")
    await flush()
    expect(h.ends).toEqual(["voice: Ended by voice"])
    expect(h.direct.wind(() => undefined)).toBe(true)
    await flush()
    expect(h.mouth.said.at(-1)).toBe("测试也过了。还有一件事。")
  })

  test("by saying so after other words broke into it, reads nothing again", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["改好了。测试也过了。"])
    await flush()
    h.he.says("等一下。")
    await flush()
    h.he.says("挂断")
    await flush()
    expect(h.direct.wind(() => undefined)).toBe(false)
  })
})

/** Said with the microphone open in one session, then muted: "not sent". */
function left() {
  const h = harness()
  h.he.says("先看一下登录页，")
  h.direct.muted(true)
  return { ...h, first: h.draftIDs.at(-1)! }
}

/** The key down, something said under it, and the key up, as the interface reports them. */
function holds(h: ReturnType<typeof harness>, text: string) {
  h.direct.muted(false)
  h.direct.keyed(true)
  h.he.says(text)
  h.direct.muted(true)
  h.direct.keyed(false)
}

describe("a message left muted, and then the key held", () => {
  test("in another session, stays where it is until he sends it", async () => {
    const h = left()
    h.direct.screen({ sessionID: "ses_b" })
    holds(h, "写一下文档。")
    await flush()
    h.clock.advance(SENTENCE.hold * 20)
    await flush()
    expect(h.sent()).toEqual(["ses_b: 写一下文档。"])
    expect(h.drafts.at(-1)).toEqual({ state: "muted", text: "先看一下登录页，" })
    h.direct.act("send", h.first)
    await flush()
    expect(h.sent()).toEqual(["ses_b: 写一下文档。", "ses_a: 先看一下登录页，"])
  })

  test("in another session, is not sent by sending the newer one or by hanging up", async () => {
    const h = left()
    h.direct.screen({ sessionID: "ses_b" })
    holds(h, "写一下文档。")
    await flush()
    h.he.says("挂断")
    await flush()
    expect(h.sent()).toEqual(["ses_b: 写一下文档。"])
  })

  test("in the same session, goes with what he goes on to say", async () => {
    const h = left()
    holds(h, "再跑一遍测试。")
    await flush()
    expect(h.sent()).toHaveLength(1)
    expect(h.sent()[0]).toContain("先看一下登录页")
    expect(h.sent()[0]).toContain("再跑一遍测试")
  })
})

describe("words the service reports only after the key was let go", () => {
  test("go out all the same", async () => {
    const h = harness()
    h.direct.muted(true)
    h.direct.muted(false)
    h.direct.keyed(true)
    h.clock.advance(500)
    const spoke = h.clock.now()
    h.clock.advance(500)
    h.direct.muted(true)
    h.direct.keyed(false)
    h.clock.advance(DIRECT.caughtUp * 2)
    h.direct.began("late", spoke)
    h.direct.paused("late")
    h.direct.heard("late", "帮我跑一遍测试。")
    await flush()
    expect(h.sent()).toEqual(["ses_a: 帮我跑一遍测试。"])
  })
})

describe("hanging up by voice as a passage has just been said", () => {
  test("has nothing left to read, and does not ask for an empty text", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["改好了。测试也过了。"])
    await flush()
    h.mouth.reached = "改好了。测试也过了。"
    h.he.says("挂断")
    await flush()
    expect(h.direct.wind(() => undefined)).toBe(false)
    expect(h.mouth.said).toEqual(["改好了。测试也过了。"])
  })

  test("still reads the pieces that follow", async () => {
    const h = harness()
    h.direct.replay("ses_a", "msg_1", ["第一段。", "第二段。"])
    await flush()
    h.mouth.reached = "第一段。"
    h.he.says("挂断")
    await flush()
    expect(h.direct.wind(() => undefined)).toBe(true)
    await flush()
    expect(h.mouth.said).toEqual(["第一段。", "第二段。"])
  })
})

/** Everything there is to say is heard to its end; what that was. */
async function heardOut(h: ReturnType<typeof harness>): Promise<string[]> {
  await flush()
  if (!h.mouth.busy) return []
  const now = h.mouth.said.at(-1)!
  h.mouth.finish()
  return [now, ...(await heardOut(h))]
}

/** A message typed into a session during a call, which the session has read. */
async function typing(sessionID = "ses_a", screen?: Screen) {
  const h = harness(screen ? { screen } : {})
  await flush()
  const session = h.session(sessionID)
  session.starts()
  session.types()
  await flush()
  return { h, session }
}

describe("the answer to what he typed", () => {
  test("is read when the run ends: its marked passage, once", async () => {
    const { h, session } = await typing()
    session.writes("做完了。\n\n🔊 测试都通过了。")
    expect(h.mouth.said).toEqual([])
    session.succeeds()
    expect(await heardOut(h)).toEqual(["测试都通过了。"])
  })

  test("is read by its opening where it marks no passage", async () => {
    const { h, session } = await typing()
    session.writes("测试都通过了。")
    session.succeeds()
    expect(await heardOut(h)).toEqual(["测试都通过了。"])
  })

  test("leaves out what is said between tool calls", async () => {
    const { h, session } = await typing()
    session.writes("🔊 我先去查一下。")
    session.calls("shell")
    session.writes("查到了。")
    session.succeeds()
    expect(await heardOut(h)).toEqual(["查到了。"])
  })

  test("says nothing of a run that ends on a tool call, or that fails", async () => {
    const { h, session } = await typing()
    session.writes("我先去查一下。")
    session.calls("shell")
    session.succeeds()
    session.starts()
    session.types("typed_2")
    session.writes("做到一半。")
    session.fails()
    expect(await heardOut(h)).toEqual([])
  })

  test("is read once where the run answers what he said too", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").types()
    h.session("ses_a").writes("两件都做完了。")
    h.session("ses_a").succeeds()
    expect(await heardOut(h)).toEqual(["两件都做完了。"])
  })

  test("is not read again after the passage that answered what he said", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").types()
    h.session("ses_a").writes("🔊 两件都做完了。")
    h.session("ses_a").calls("shell")
    h.session("ses_a").writes("收尾也好了。")
    h.session("ses_a").succeeds()
    expect(await heardOut(h)).toEqual(["两件都做完了。"])
  })

  test("is read of the session last spoken to, with another on screen", async () => {
    const h = harness()
    await working(h)
    h.session("ses_a").writes("🔊 好了。")
    h.session("ses_a").succeeds()
    await heardOut(h)
    h.direct.screen({ sessionID: "ses_b" })
    h.session("ses_a").starts()
    h.session("ses_a").types()
    h.session("ses_a").writes("又改好了。")
    h.session("ses_a").succeeds()
    expect(await heardOut(h)).toEqual([expect.stringContaining("又改好了。")])
  })

  test("is not read of another session, or of a subagent's", async () => {
    const other = await typing("ses_b")
    other.session.writes("写好了。")
    other.session.succeeds()
    expect(await heardOut(other.h)).toEqual([])
    const child = await typing("ses_child", { sessionID: "ses_child" })
    child.session.writes("查到了。")
    child.session.succeeds()
    expect(await heardOut(child.h)).toEqual([])
  })

  test("is not read for what a plugin or background work sent", async () => {
    const h = harness()
    const session = h.session("ses_a")
    session.starts()
    session.enqueues("synthetic_1", { type: "synthetic" })
    session.takes("synthetic_1")
    session.writes("后台任务完成了。")
    session.succeeds()
    expect(await heardOut(h)).toEqual([])
  })

  test("is not read where the message was sent before the call, or was taken back", async () => {
    const h = harness()
    const session = h.session("ses_a")
    session.starts()
    session.takes("typed_before")
    session.enqueues("typed_1")
    h.direct.event("session.inbox.cancelled", { sessionID: "ses_a", inboxID: "typed_1" })
    session.writes("好了。")
    session.succeeds()
    expect(await heardOut(h)).toEqual([])
  })

  test("is not taken for what he typed where the message is the call's own", async () => {
    const h = harness()
    const session = h.session("ses_a")
    session.enqueues("inbox_9", { metadata: { saySo: { taskID: "task_9" } } })
    session.takes("inbox_9")
    session.writes("好了。")
    session.succeeds()
    expect(await heardOut(h)).toEqual([])
  })
})

const LONG = Array.from({ length: 120 }, (_, index) => `这是很长的回答里的第${index + 1}句话。`).join("")

/** Hears everything through to the end. */
async function heardAll(h: ReturnType<typeof harness>) {
  while (h.mouth.busy) {
    h.mouth.finish()
    // oxlint-disable-next-line no-await-in-loop -- one piece after another
    await flush()
  }
}

/** A sound that cuts what is being read, and turns out to be this. */
async function noise(h: ReturnType<typeof harness>, id: string, text: string) {
  h.direct.began(id, h.clock.now())
  await flush()
  h.direct.paused(id)
  h.direct.heard(id, text)
  await flush()
}

async function readingLong() {
  const h = harness()
  await working(h)
  h.session("ses_a").writes(`🔊 ${LONG}`)
  h.mouth.finish()
  await flush()
  return h
}

describe("a long reading", () => {
  test("of a marked passage is said to its end, piece by piece", async () => {
    const h = await readingLong()
    await heardAll(h)
    expect(h.mouth.said.join("")).toBe(LONG)
    expect(Math.max(...h.mouth.said.map((piece) => piece.length))).toBeLessThanOrEqual(400)
  })

  test("is gone on with after a noise, from where it was", async () => {
    const h = await readingLong()
    await noise(h, "cough", "")
    await heardAll(h)
    const [, cut, again] = h.mouth.said
    expect(h.mouth.said.length).toBeGreaterThan(3)
    expect(again).toBe(cut)
    expect(h.mouth.said.toSpliced(2, 1).join("")).toBe(LONG)
    expect(h.prompts).toHaveLength(1)
  })

  for (const [what, text] of [
    ["no words", ""],
    ["a sound of thinking", "嗯。"],
  ])
    test(`and a short one are gone on with after ${what}`, async () => {
      const h = harness()
      await working(h)
      h.session("ses_a").writes("🔊 第一句。第二句。")
      h.mouth.reached = "第一句。第"
      await noise(h, "cough", text)
      expect(h.mouth.said).toEqual(["第一句。第二句。", "第二句。"])
    })

  test("is left where his words stop it", async () => {
    const h = await readingLong()
    await noise(h, "stop", "好了，不用念了。")
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.mouth.said).toHaveLength(2)
  })

  test("is left where the button stops it", async () => {
    const h = await readingLong()
    h.direct.stopReading()
    await flush()
    expect(h.mouth.said).toHaveLength(2)
  })

  test("is given up after sound has broken into it time after time", async () => {
    const h = await readingLong()
    for (let at = 0; at < DIRECT.cuts; at++) {
      // oxlint-disable-next-line no-await-in-loop -- one noise after another
      await noise(h, `noise_${at}`, "")
    }
    expect(h.mouth.busy).toBe(false)
  })

  test("tries a later piece again that no voice could say", async () => {
    const h = await readingLong()
    h.mouth.unread()
    await flush()
    await heardAll(h)
    expect(h.mouth.said.length).toBeGreaterThan(3)
    expect(h.mouth.said[2]).toBe(h.mouth.said[1])
    expect(h.notices).toEqual([])
  })

  test("is not cut short by the voice giving way to another", async () => {
    const h = await readingLong()
    const count = h.mouth.said.length
    h.direct.dropped()
    h.mouth.hush()
    await flush()
    h.direct.attach(h.mouth)
    await flush()
    expect(h.mouth.said.length).toBe(count + 1)
  })
})

/** A call whose first session was renamed after it was spoken to, and left for another. */
async function renamed() {
  const h = harness()
  await working(h, "帮我跑一遍测试。", "ses_a")
  h.direct.screen({ sessionID: "ses_b" })
  await flush()
  h.titles.ses_a = "登录页改版"
  return h
}

/** Something renames sessions here, as it does after an answer has ended. */
async function renaming() {
  const h = await renamed()
  h.direct.event("session.renamed", { sessionID: "ses_c", title: "别的" })
  h.session("ses_a").writes("🔊 测试都通过了。")
  await flush()
  return h
}

describe("a session renamed during the call", () => {
  test("is named as it is now called when its answer is read", async () => {
    const h = await renamed()
    h.session("ses_a").writes("🔊 测试都通过了。")
    await flush()
    expect(h.mouth.said).toEqual(["登录页改版：测试都通过了。"])
  })

  test("has its answer wait for the name that comes after it", async () => {
    const h = await renaming()
    expect(h.mouth.said).toEqual([])
    h.titles.ses_a = "测试结果"
    h.direct.event("session.renamed", { sessionID: "ses_a", title: "测试结果" })
    await flush()
    expect(h.mouth.said).toEqual(["测试结果：测试都通过了。"])
    h.clock.advance(DIRECT.renaming)
    await flush()
    expect(h.mouth.said).toHaveLength(1)
  })

  test("has its answer read by the name it has when no new one comes", async () => {
    const h = await renaming()
    h.clock.advance(DIRECT.renaming - 1)
    await flush()
    expect(h.mouth.said).toEqual([])
    h.clock.advance(1)
    await flush()
    expect(h.mouth.said).toEqual(["登录页改版：测试都通过了。"])
  })

  test("has its answer read at once when it comes on screen", async () => {
    const h = await renaming()
    h.direct.screen({ sessionID: "ses_a" })
    await flush()
    expect(h.mouth.said).toEqual(["测试都通过了。"])
  })

  test("holds up no answer of the session on screen", async () => {
    const h = await renaming()
    await working(h, "写一段说明。", "ses_b")
    h.session("ses_b").writes("🔊 说明写好了。")
    await flush()
    expect(h.mouth.said).toEqual(["说明写好了。"])
  })

  test("is named as it is now called when its permission question is put", async () => {
    const h = await renamed()
    await h.session("ses_a").asks("per_1", "bash", ["bun test"])
    await flush()
    expect(h.mouth.said[0].startsWith("登录页改版")).toBe(true)
  })

  test("is named as it is now called when its failure is said", async () => {
    const h = await renamed()
    h.session("ses_a").fails()
    await flush()
    expect(h.mouth.said[0].startsWith("登录页改版")).toBe(true)
  })
})

/** A session in the middle of work, and a message said to it that waits its turn. */
async function behind() {
  const h = harness()
  h.direct.follow("queue")
  const s = h.session("ses_a")
  s.starts()
  await h.he.sends("顺便看一下 README。")
  return { h, s }
}

describe("with the client's follow-up behaviour set to queue", () => {
  test("a message is queued, and has joined nothing", async () => {
    const { h } = await behind()
    expect(h.prompts[0].delivery).toBe("queue")
    expect(h.prompts[0].metadata.saySo.call.joined).toBe(false)
    expect(h.tasks.at(-1)).toStartWith("task_1 queued")
  })

  test("the setting that stands as the message goes out is the one used", async () => {
    const h = harness()
    h.he.says("帮我跑一遍测试。")
    h.direct.follow("queue")
    h.clock.advance(SENTENCE.hold)
    await flush()
    h.direct.follow("steer")
    await h.he.sends("再跑一遍。")
    expect(h.prompts.map((prompt) => prompt.delivery)).toEqual(["queue", "steer"])
  })

  test("its answer is read when its turn comes, after that of the work before it", async () => {
    const { h, s } = await behind()
    s.writes("重构完成了。")
    await flush()
    expect(h.mouth.said).toEqual([])
    s.reads(1)
    s.writes("🔊 README 没问题。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["README 没问题。"])
    expect(h.tasks.at(-1)).toStartWith("task_1 done")
  })

  test("the answer of the spoken message before it is read, and that message is done", async () => {
    const h = harness()
    h.direct.follow("queue")
    await working(h, "重构登录模块。")
    const s = h.session("ses_a")
    await h.he.sends("再看一下 README。")
    s.writes("重构完成了。")
    s.reads(2)
    await flush()
    expect(h.mouth.said).toEqual(["重构完成了。"])
    expect(h.tasks).toContain("task_1 done 重构登录模块。")
    h.mouth.finish()
    s.writes("README 没问题。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["重构完成了。", "README 没问题。"])
    expect(h.tasks.at(-1)).toStartWith("task_2 done")
  })

  test("the answer to what he typed is read before a queued message is taken up", async () => {
    const h = harness()
    h.direct.follow("queue")
    const s = h.session("ses_a")
    s.starts()
    s.types()
    await h.he.sends("再看一下 README。")
    s.writes("跑完了。")
    s.reads(1)
    await flush()
    expect(h.mouth.said).toEqual(["跑完了。"])
  })

  test("its answer is read after he has gone to another session", async () => {
    const { h, s } = await behind()
    h.direct.screen({ sessionID: "ses_b" })
    s.reads(1)
    s.writes("🔊 README 没问题。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toHaveLength(1)
    expect(h.mouth.said[0]).toContain("修登录页")
    expect(h.mouth.said[0]).toContain("README 没问题。")
  })

  test("a permission the work before it asks for is left to the screen", async () => {
    const { h, s } = await behind()
    await s.asks("per_1", "edit", ["a.ts"])
    expect(h.mouth.said).toEqual([])
  })

  for (const end of ["interrupted", "failed"] as const)
    test(`a run that is ${end} before its turn leaves it waiting`, async () => {
      const { h, s } = await behind()
      h.direct.event(`session.execution.${end}`, { sessionID: "ses_a" })
      await flush()
      expect(h.tasks.at(-1)).toStartWith("task_1 queued")
      expect(h.mouth.said).toEqual([])
      s.starts()
      s.reads(1)
      s.writes("🔊 README 没问题。")
      await flush()
      expect(h.mouth.said).toEqual(["README 没问题。"])
    })

  test("saying stop leaves it in the queue", async () => {
    const { h } = await behind()
    await h.he.sends("停。")
    expect(h.interrupts).toEqual(["ses_a"])
    expect(h.tasks.at(-1)).toStartWith("task_1 queued")
  })

  test("cancelled in the client it is cancelled, and was never shown as worked on", async () => {
    const { h, s } = await behind()
    s.calls("bash")
    s.cancels(1)
    expect(h.tasks.at(-1)).toStartWith("task_1 cancelled")
    expect(h.activity).toEqual([])
  })

  test("turned to steer in the client it is part of the work under way", async () => {
    const { h, s } = await behind()
    s.turns(1, "steer")
    await s.asks("per_1", "edit", ["a.ts"])
    expect(h.mouth.said).toHaveLength(1)
  })

  test("steered and then queued in the client it waits its turn", async () => {
    const h = harness()
    const s = h.session("ses_a")
    s.starts()
    await h.he.sends("顺便看一下 README。")
    s.turns(1, "queue")
    s.fails()
    expect(h.tasks.at(-1)).toStartWith("task_1 queued")
  })
})

const queueing = () => {
  const h = harness()
  h.direct.follow("queue")
  return { h, s: h.session("ses_a") }
}

describe("a queued message whose prompt is slow to return", () => {
  test("has its answer read once when its turn ends, and the next one's too", async () => {
    const { h, s } = queueing()
    h.state.slow = true
    await h.he.sends("第一个问题。")
    const release = h.state.release
    h.state.slow = false
    s.starts()
    s.reads(1)
    s.writes("甲。")
    await h.he.sends("第二个问题。")
    s.reads(2)
    await flush()
    expect(h.mouth.said).toEqual(["甲。"])
    h.mouth.finish()
    s.writes("乙。")
    s.succeeds()
    await flush()
    h.mouth.finish()
    s.starts()
    s.succeeds()
    release()
    await flush()
    expect(h.mouth.said).toEqual(["甲。", "乙。"])
    expect(h.tasks.filter((task) => task.includes("done"))).toHaveLength(2)
  })

  test("stays queued when the work before it is stopped by voice", async () => {
    const { h, s } = queueing()
    s.starts()
    h.state.slow = true
    await h.he.sends("顺便看一下 README。")
    await h.he.sends("停。")
    h.direct.event("session.execution.interrupted", { sessionID: "ses_a" })
    h.state.release()
    await flush()
    expect(h.tasks.at(-1)).toStartWith("task_1 queued")
    expect(h.activity.at(-1) ?? "false").toStartWith("false")
    s.starts()
    s.reads(1)
    s.writes("🔊 README 没问题。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["README 没问题。"])
    expect(h.tasks.at(-1)).toStartWith("task_1 done")
  })

  test("is failed with a run of its own that fails before reading it", async () => {
    const { h, s } = queueing()
    h.state.slow = true
    await h.he.sends("帮我跑一遍测试。")
    s.starts()
    s.fails()
    h.state.release()
    await flush()
    expect(h.tasks.at(-1)).toStartWith("task_1 failed")
    expect(h.mouth.said).toEqual(["会话出错了，详情在屏幕上。"])
  })
})

/** Nothing has said that it works, and the look at it has not either. */
async function beganLate() {
  const h = harness()
  h.direct.follow("queue")
  await h.he.sends("顺便看一下 README。")
  return { h, s: h.session("ses_a") }
}

describe("a call begun while the session was already working", () => {
  test("does not put that work's permission request by voice", async () => {
    const { h, s } = await beganLate()
    await s.asks("per_1", "edit", ["a.ts"])
    expect(h.mouth.said).toEqual([])
  })

  test("leaves the message queued when that work fails, and reads its answer", async () => {
    const { h, s } = await beganLate()
    s.fails()
    await flush()
    expect(h.tasks.at(-1)).toStartWith("task_1 queued")
    s.starts()
    s.reads(1)
    s.writes("README 没问题。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["README 没问题。"])
  })
})

test("two turns of one run with the same answer are each read", async () => {
  const h = harness()
  h.direct.follow("queue")
  await working(h, "重构登录模块。")
  const s = h.session("ses_a")
  await h.he.sends("再看一下 README。")
  s.writes("Done.")
  s.reads(2)
  await flush()
  h.mouth.finish()
  s.writes("Done.")
  s.succeeds()
  await flush()
  expect(h.mouth.said).toEqual(["Done.", "Done."])
})

describe("a message cancelled while another session works on one", () => {
  for (const followUp of ["queue", "steer"] as const)
    test(`leaves that work shown, sent to ${followUp}`, async () => {
      const h = harness()
      h.direct.follow(followUp)
      h.session("ses_a").starts()
      await h.he.sends("顺便看一下 README。")
      h.direct.screen({ sessionID: "ses_b" })
      await working(h, "写一下文档。", "ses_b")
      h.session("ses_b").calls("bash")
      h.session("ses_a").cancels(1)
      expect(h.activity.at(-1)).toStartWith("true")
    })
})

test("a steered message cancelled in the client changes nothing of what is shown", async () => {
  const h = harness()
  h.session("ses_a").starts()
  await h.he.sends("顺便看一下 README。")
  const shown = h.activity.length
  h.session("ses_a").cancels(1)
  expect(h.activity).toHaveLength(shown)
})

const answered = async () => {
  const h = harness()
  await working(h, "跑一下测试。")
  const s = h.session("ses_a")
  s.writes("测试全过了。")
  return { h, s }
}

describe("a message left in the queue by an earlier call", () => {
  test("ends the turn before it when it is taken up, and its own answer is not read as that one's", async () => {
    const { h, s } = await answered()
    s.takes("left_1")
    s.writes("README 没问题。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["测试全过了。"])
    expect(h.tasks.at(-1)).toStartWith("task_1 done")
  })

  test("is told from background work, which goes on with the same turn", async () => {
    const { h, s } = await answered()
    s.enqueues("synthetic_1", { type: "synthetic" })
    s.takes("synthetic_1")
    s.writes("后台也跑完了。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["后台也跑完了。"])
  })

  test("is part of the turn once it is turned to steer in the client", async () => {
    const { h, s } = await answered()
    h.direct.event("session.inbox.delivery.changed", { sessionID: "ses_a", inboxID: "left_1", delivery: "steer" })
    s.takes("left_1")
    s.writes("两件事都做完了。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["两件事都做完了。"])
  })

  test("does not end a turn that is still in the middle of its work", async () => {
    const { h, s } = await answered()
    s.calls("bash")
    s.takes("left_1")
    s.writes("现在真的全过了。")
    s.succeeds()
    await flush()
    expect(h.mouth.said).toEqual(["现在真的全过了。"])
  })
})

test("a message whose arrival was never reported has its answer read all the same", async () => {
  const h = harness()
  const s = h.session("ses_a")
  h.state.unsaid = true
  h.state.slow = true
  await h.he.sends("跑一下测试。")
  s.starts()
  s.reads(1)
  s.writes("测试全过了。")
  s.succeeds()
  h.state.release()
  await flush()
  expect(h.mouth.said).toEqual(["测试全过了。"])
  expect(h.tasks.at(-1)).toStartWith("task_1 done")
})

describe("a run that fails before it read anything", () => {
  test("is not a queued message's when one he typed was ahead of it", async () => {
    const { h, s } = queueing()
    s.enqueues("typed_1")
    await h.he.sends("顺便看一下 README。")
    s.starts()
    s.fails()
    await flush()
    expect(h.tasks.at(-1)).toStartWith("task_1 queued")
  })

  test("is the first message's, also when another was queued since", async () => {
    const { h, s } = queueing()
    await h.he.sends("第一个问题。")
    s.starts()
    await h.he.sends("第二个问题。")
    s.fails()
    await flush()
    expect(h.tasks.filter((task) => task.includes("failed"))).toEqual(["task_1 failed 第一个问题。"])
    expect(h.tasks.findLast((task) => task.startsWith("task_2"))).toStartWith("task_2 queued")
  })

  for (const end of ["failed", "interrupted"] as const)
    test(`and the message is taken up after all, once ${end}: its answer is read`, async () => {
      const { h, s } = queueing()
      await h.he.sends("第一个问题。")
      s.starts()
      h.direct.event(`session.execution.${end}`, { sessionID: "ses_a" })
      await flush()
      h.mouth.finish()
      s.starts()
      s.reads(1)
      s.writes("甲。")
      s.succeeds()
      await flush()
      expect(h.mouth.said.at(-1)).toBe("甲。")
      expect(h.tasks.at(-1)).toStartWith("task_1 done")
    })
})

describe("a permission question given up to the screen", () => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- of these tests only
  const givenUp = async () => {
    const h = await heardPermission()
    for (let answer = 0; answer < DIRECT.unclear; answer++) {
      h.he.says("等一下再说。")
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await flush()
      h.mouth.finish()
      // oxlint-disable-next-line no-await-in-loop
      await flush()
    }
    expect(h.mouth.said.at(-1)).toBe(line("onScreen", "zh"))
    return h
  }

  test.each(["允许一次。", "可以。", "拒绝。"])(
    "takes a bare %s after it for the screen, not the session",
    async (bare) => {
      const h = await givenUp()
      await h.he.sends(bare)
      expect(h.replies).toEqual([])
      expect(h.prompts).toHaveLength(1)
      expect(h.drafts.at(-1)).toMatchObject({ state: "dropped", reason: "screen", text: bare })
    },
  )

  test("is not asked again by another voice", async () => {
    const h = await givenUp()
    const next = new FakeMouth()
    h.direct.dropped()
    h.direct.attach(next)
    h.direct.reask()
    await flush()
    expect(next.said).toEqual([])
  })

  test("holds nothing back once it is settled", async () => {
    const h = await givenUp()
    h.direct.event("permission.replied", { sessionID: "ses_a", requestID: "per_1" })
    await h.he.sends("可以。")
    expect(h.sent().at(-1)).toBe("ses_a: 可以。")
  })
})

describe("a call that is only finishing a reading", () => {
  const asks: [string, (h: ReturnType<typeof harness>) => void][] = [
    ["a voice to be tried", (h) => h.direct.preview("mia", "试听。", "p")],
    ["another answer read again", (h) => h.direct.replay("ses_a", "msg_2", ["别的。"])],
  ]
  test.each(asks)("takes no %s, and ends", async (_, ask) => {
    const h = readingPieces()
    await flush()
    expect(h.direct.wind(h.over)).toBe(true)
    ask(h)
    for (let piece = 0; piece < 3 && h.mouth.busy; piece++) {
      h.mouth.finish()
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await flush()
    }
    expect(h.mouth.said).toEqual(["第一段。", "第二段。"])
    expect(h.done()).toBe(1)
  })
})

describe("the strip once nothing of theirs is being worked on", () => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- of these tests only
  const atWork = async (followUp: "steer" | "queue" = "steer") => {
    const h = harness()
    h.direct.follow(followUp)
    await working(h)
    h.session("ses_a").calls("bash")
    expect(h.activity.at(-1)).toStartWith("true")
    return h
  }

  test("is cleared when a steered message is cancelled", async () => {
    const h = await atWork()
    h.session("ses_a").cancels(1)
    expect(h.activity.at(-1)).toBe("false ")
  })

  test('is cleared when they say "stop"', async () => {
    const h = await atWork()
    h.he.says("停止。")
    await flush()
    expect(h.interrupts).toEqual(["ses_a"])
    h.session("ses_a").interrupted()
    expect(h.activity.at(-1)).toBe("false ")
  })

  test("is cleared though a message still waits in the queue", async () => {
    const h = await atWork()
    h.direct.follow("queue")
    await h.he.sends("然后看一下 README。")
    h.session("ses_a").cancels(1)
    expect(h.activity.at(-1)).toBe("false ")
  })

  test("shows no tools of a run that a message only waits behind", async () => {
    const h = harness()
    h.direct.follow("queue")
    h.session("ses_a").starts()
    await h.he.sends("顺便看一下 README。")
    h.session("ses_a").calls("bash")
    expect(h.activity).toEqual([])
  })
})

/**
 * A call on a connection to a stand-in that does as Grok does: it speaks the texts it is given
 * one after another, its first sound half a second after it starts on one, the rest at once.
 */
function onGrok() {
  const h = harness()
  const asked: string[] = []
  /** What the speaker has been given, by when it is heard. Cleared, the rest of it is not. */
  const played: { start: number; end: number }[] = []
  const speaker = { playEnd: 0 }
  const queued: string[] = []
  let speaking = false
  let responses = 0
  const next = () => {
    const text = queued.shift()
    speaking = text !== undefined
    if (text === undefined) return
    const id = `resp_${++responses}`
    wire.handle({ kind: "response-created", responseID: id })
    h.clock.after(500, () => {
      wire.handle({ kind: "assistant-delta", responseID: id, itemID: id, text })
      // A tenth of a second of sound for each character.
      const audio = Buffer.alloc(text.length * 4_800).toString("base64")
      wire.handle({ kind: "audio", responseID: id, itemID: id, audio })
      wire.handle({ kind: "response-done", responseID: id, status: "completed" })
      next()
    })
  }
  const wire: Wire = new Wire(
    {
      send: (message) => {
        const item = message.item as { content: { text: string }[] } | undefined
        if (!item) return
        asked.push(item.content[0].text)
        queued.push(item.content[0].text)
        if (!speaking) next()
      },
      play: (pcm) => {
        const start = Math.max(h.clock.now(), speaker.playEnd)
        played.push({ start, end: start + pcm.length / 48 })
        return true
      },
      clear: () => {
        const now = h.clock.now()
        for (const each of played) each.end = Math.min(each.end, Math.max(now, each.start))
        for (let index = played.length - 1; index >= 0; index--)
          if (played[index].end === played[index].start) played.splice(index, 1)
      },
      error: () => undefined,
      local: false,
    },
    h.direct,
    speaker,
    h.clock,
  )
  h.direct.attach(wire)
  const run = async (milliseconds: number) => {
    for (let at = 0; at < milliseconds; at += 100) {
      h.clock.advance(100)
      // oxlint-disable-next-line no-await-in-loop -- time passes a step at a time
      await flush()
    }
  }
  /** The quiet between each sound and the one before it. */
  const gaps = () => played.slice(1).map((each, index) => each.start - played[index].end)
  return { ...h, wire, asked, played, speaker, run, gaps }
}

describe("a reading in pieces on a connection", () => {
  const PIECES = ["第一段说的是登录页。", "第二段说的是测试。", "第三段说的是文档。"]
  const replayed = async () => {
    const h = onGrok()
    h.direct.replay("ses_a", "msg_1", PIECES)
    await h.run(700)
    return h
  }

  test("is heard with no gap between its pieces", async () => {
    const h = await replayed()
    await h.run(5_000)
    expect(h.asked).toEqual(PIECES)
    expect(h.gaps()).toEqual([0, 0])
    expect(h.read).toEqual(PIECES)
    expect(h.replaying.filter((id) => id === undefined)).toHaveLength(1)
  })

  test("says which piece is being heard, with the next one made already", async () => {
    const h = await replayed()
    expect(h.asked).toEqual(PIECES.slice(0, 2))
    expect(h.read).toEqual([])
    await h.run(1_000)
    expect(h.read).toEqual(PIECES.slice(0, 1))
  })

  test("is stopped with the piece made ahead", async () => {
    const h = await replayed()
    h.direct.stopReading()
    await h.run(5_000)
    expect(h.played).toHaveLength(1)
    expect(h.asked).toHaveLength(2)
    expect(h.speaker.playEnd).toBeLessThanOrEqual(h.clock.now() - 5_000)
  })

  test("is spoken over with the piece made ahead, and gone on with from where it was after a noise", async () => {
    const h = await replayed()
    h.direct.began("cough", h.clock.now())
    await flush()
    h.clock.advance(3_000)
    expect(h.played).toHaveLength(1)
    h.direct.paused("cough")
    h.direct.heard("cough", "")
    await h.run(6_000)
    expect(h.asked.slice(2)).toEqual(PIECES)
    expect(h.read.slice(-2)).toEqual(PIECES.slice(1))
  })

  test("is left where the user's words stop it", async () => {
    const h = await replayed()
    h.he.says("好了，先不用念了。")
    await h.run(8_000)
    expect(h.played).toHaveLength(1)
    expect(h.asked).toHaveLength(2)
  })

  test("is read to its end by a call that is hung up, and only then is the call done", async () => {
    const h = await replayed()
    let done = 0
    expect(h.direct.wind(() => done++)).toBe(true)
    await h.run(1_200)
    expect(done).toBe(0)
    await h.run(4_000)
    expect(h.asked).toEqual(PIECES)
    expect(h.gaps()).toEqual([0, 0])
    expect(done).toBe(1)
  })

  test("puts a permission request that arrives during it where it was put before: after the answer", async () => {
    const h = onGrok()
    await working(h)
    const session = h.session("ses_a")
    const long = "这是一句很长的话，用来把回答分成几段来读。".repeat(40)
    session.writes(`🔊 ${long}`)
    await h.run(700)
    expect(h.asked).toHaveLength(2)
    await session.asks("per_1", "bash", ["git push"])
    await h.run(200_000)
    expect(h.asked.slice(0, -1).join("")).toBe(long)
    expect(h.asked.at(-1)).toContain("请在屏幕上决定")
    expect(
      h
        .gaps()
        .slice(0, -1)
        .every((gap) => gap === 0),
    ).toBe(true)
  })

  test("says one of the call's own lines before the piece made ahead", async () => {
    const h = await replayed()
    h.direct.gone("lost_1")
    await h.run(12_000)
    expect(h.asked.slice(2, 4)).toEqual([line("unheard", "en"), PIECES[1]])
  })

  test("takes the piece made ahead back as the engine is about to change", async () => {
    const h = await replayed()
    h.direct.holdOff(true)
    await h.run(5_000)
    expect(h.played).toHaveLength(1)
    expect(h.read).toEqual(PIECES.slice(0, 1))
    expect(h.direct.between()).toBe(true)
  })
})

test("a text no voice answers for is not asked for again, and the silence ends there", async () => {
  const h = harness()
  h.direct.replay("ses_a", "msg_1", ["第一段。", "第二段。"])
  h.mouth.unanswered()
  await flush()
  expect(h.mouth.said).toEqual(["第一段。"])
  expect(h.notices).toEqual(["readUnavailable"])
})

describe("a reading that is controlled", () => {
  const PIECES = ["登录页修好了。还有一处样式。", "样式也改了。", "测试全部通过。", "文档也更新了。"]
  /** Two pieces in the first section, one in each of the other two. */
  const reading = (h = harness()) => {
    h.mouth.instant = true
    h.direct.replay("ses_a", "msg_1", PIECES, { sections: [0, 0, 1, 2], readID: "r" })
    const move = async (action: "toggle" | "previous" | "next") => {
      const done = h.direct.control("r", action)
      await flush()
      return done
    }
    const finish = async () => {
      h.mouth.finish()
      await flush()
    }
    return { ...h, move, finish }
  }
  const paused = async (on = harness()) => {
    const h = reading(on)
    h.mouth.reached = PIECES[0]!.slice(0, 10)
    await h.move("toggle")
    return h
  }

  test("is silent at once when paused, and goes on with the sentence that was cut", async () => {
    const h = await paused()
    expect(h.mouth.hushed).toBe(1)
    expect(h.mouth.busy).toBe(false)
    expect(h.controllable.at(-1)).toEqual({ readID: "r", paused: true })
    expect(h.replaying).not.toContain(undefined)
    h.clock.advance(3_600_000)
    await h.move("toggle")
    expect(h.mouth.said).toEqual([PIECES[0]!, "还有一处样式。"])
    expect(h.controllable.at(-1)).toEqual({ readID: "r", paused: false })
    await h.finish()
    await h.finish()
    await h.finish()
    await h.finish()
    expect(h.mouth.said.slice(2)).toEqual(PIECES.slice(1))
    expect(h.controllable.at(-1)).toBeUndefined()
    expect(h.replaying.at(-1)).toBeUndefined()
  })

  test("keeps other answers waiting while paused, and still says a permission request", async () => {
    const on = harness()
    await working(on)
    const h = await paused(on)
    h.session("ses_a").writes("🔊 另一个回答。")
    await flush()
    expect(h.mouth.busy).toBe(false)
    await h.session("ses_a").asks("per_1", "bash", ["rm -rf build"])
    expect(h.mouth.said.at(-1)).toContain("rm -rf build")
    await h.finish()
    expect(h.mouth.said).not.toContain("另一个回答。")
  })

  test("reads the answer to what the user says, and can be gone on with after it", async () => {
    const h = await paused()
    await working(h)
    expect(h.replaying.at(-1)).toBeUndefined()
    h.session("ses_a").writes("🔊 跑完了。")
    await flush()
    expect(h.mouth.said.at(-1)).toBe("跑完了。")
    await h.finish()
    expect(h.controllable.at(-1)).toEqual({ readID: "r", paused: true })
    await h.move("toggle")
    expect(h.mouth.said.at(-1)).toBe("还有一处样式。")
  })

  test("gives way to the play button of another answer, and is still there after it", async () => {
    const h = await paused()
    h.direct.replay("ses_a", "msg_9", ["另一条。"], { readID: "other" })
    await flush()
    expect(h.mouth.said.at(-1)).toBe("另一条。")
    expect(h.replaying.at(-1)).toBe("msg_9")
    await h.finish()
    expect(h.controllable.at(-1)).toEqual({ readID: "r", paused: true })
  })

  test.each(["spoken", "stopped"])("can be gone on with after it was %s over", async (how) => {
    const h = reading()
    h.mouth.reached = PIECES[0]!.slice(0, 10)
    if (how === "spoken") h.direct.began("over", h.clock.now())
    else h.direct.stopReading()
    await flush()
    if (how === "spoken") {
      h.direct.paused("over")
      h.direct.heard("over", "等一下。")
    }
    h.clock.advance(SENTENCE.hold)
    await flush()
    expect(h.controllable.at(-1)).toEqual({ readID: "r", paused: true })
    await h.move("toggle")
    expect(h.mouth.said.at(-1)).toBe("还有一处样式。")
  })

  test("moves to the next section, and ends with the last", async () => {
    const h = reading()
    await h.move("next")
    expect(h.mouth.said.at(-1)).toBe(PIECES[2])
    await h.move("next")
    expect(h.mouth.said.at(-1)).toBe(PIECES[3])
    await h.move("next")
    expect(h.mouth.busy).toBe(false)
    expect(h.controllable.at(-1)).toBeUndefined()
    expect(h.replaying.at(-1)).toBeUndefined()
    expect(await h.move("toggle")).toBe(false)
  })

  test("goes back to the section before within 3 seconds of a section's start", async () => {
    const h = reading()
    await h.move("next")
    h.clock.advance(2_999)
    await h.move("previous")
    expect(h.mouth.said.at(-1)).toBe(PIECES[0])
  })

  test("goes back to the start of its section after that, without counting a pause", async () => {
    const h = reading()
    await h.finish()
    h.clock.advance(3_000)
    await h.move("next")
    h.clock.advance(1_000)
    await h.move("toggle")
    h.clock.advance(60_000)
    await h.move("previous")
    expect(h.mouth.said.at(-1)).toBe(PIECES[0])
    h.clock.advance(3_000)
    await h.move("previous")
    expect(h.mouth.said.at(-1)).toBe(PIECES[0])
    expect(h.mouth.said).toHaveLength(5)
  })

  test("goes on with the text it had, though the session has written more", async () => {
    const h = await paused()
    h.state.context = [{ id: "msg_1", type: "assistant", content: [{ type: "text", text: "改写过的回答。" }] }]
    await h.move("toggle")
    expect(h.mouth.said.at(-1)).toBe("还有一处样式。")
  })

  test("is gone on with by the voice the call has changed to", async () => {
    const h = await paused()
    h.direct.dropped()
    const other = new FakeMouth()
    h.direct.attach(other)
    expect(other.said).toEqual([])
    await h.move("toggle")
    expect(other.said).toEqual(["还有一处样式。"])
  })

  test("goes on after a paragraph read by itself with the rest of its answer", async () => {
    const h = harness()
    await working(h)
    const reply = "🔊 测试通过了。\n\n## 改动\n\n改了登录页。"
    h.state.context = [{ id: "msg_2", type: "assistant", content: [{ type: "text", text: reply }] }]
    h.session("ses_a").writes(reply)
    await flush()
    const { readID } = h.controllable.at(-1)!
    h.direct.control(readID, "next")
    await flush()
    expect(h.mouth.said.at(-1)).toContain("改动")
    expect(h.controllable.at(-1)).toEqual({ readID, paused: false })
    h.direct.control(readID, "previous")
    await flush()
    expect(h.mouth.said.at(-1)).toContain("测试通过了。")
  })
})

describe("pausing a reading whose next piece is made already", () => {
  const PIECES = ["第一段说的是登录页。", "第二段说的是测试。", "第三段说的是文档。"]

  test("takes both off the speaker, and makes them again when it goes on", async () => {
    const h = onGrok()
    h.direct.replay("ses_a", "msg_1", PIECES, { readID: "r" })
    await h.run(1_000)
    expect(h.asked).toEqual(PIECES.slice(0, 2))
    h.direct.control("r", "toggle")
    await h.run(10_000)
    expect(h.speaker.playEnd).toBeLessThanOrEqual(h.clock.now() - 10_000)
    expect(h.asked).toHaveLength(2)
    h.direct.control("r", "toggle")
    await h.run(6_000)
    expect(h.asked.slice(2)).toEqual(PIECES)
    expect(h.read.slice(-3)).toEqual(PIECES)
  })
})

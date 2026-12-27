import type { Plugin } from "@opencode/plugin"

import type { TaskStatus } from "../shared/rpc"
import { clip, quote, speakable } from "./context"
import { compose, recent as latest, spokenPassage, type CallLine } from "./handoff"
import { LIMITS } from "./limits"
import type { ToolContext } from "./line"
import type { CallLog } from "./log"
import { working } from "./working"

type Context = Plugin.Context

/** The spoken side of the call. */
export interface Voice {
  /** Tell the user once the line is free. */
  announce(text: string): void
  /**
   * A result to tell the user once the line is free. It is owed until it has been told in
   * full, also across connections, and takes precedence over talk about an earlier look.
   */
  result(text: string): void
  /** Context to know without speaking about it. */
  note(text: string): void
  /** A message the user typed instead of saying. */
  typed(text: string): void
  /** Hang up once everything owed has been said. */
  finish(reason: string, code?: string, detail?: string): void
}

/**
 * The spoken side of a call whose connection to Grok can be replaced. While there is none,
 * what is to be said waits for the next one, and nothing asked in the meantime is answered.
 */
export class HeldVoice implements Voice {
  private line: Voice | undefined
  private readonly held: ((line: Voice) => void)[] = []
  /** Set once the call has been asked to end. */
  leaving: { reason: string; code?: string; detail?: string } | undefined

  /** `line` speaks from now on, starting with what has been waiting. */
  attach(line: Voice) {
    this.line = line
    for (const say of this.held.splice(0)) say(line)
  }

  detach() {
    this.line = undefined
  }

  private to(say: (line: Voice) => void) {
    if (this.line) say(this.line)
    else this.held.push(say)
  }

  announce(text: string) {
    this.to((line) => line.announce(text))
  }

  result(text: string) {
    this.to((line) => line.result(text))
  }

  note(text: string) {
    this.to((line) => line.note(text))
  }

  typed(text: string) {
    this.to((line) => line.typed(text))
  }

  finish(reason: string, code?: string, detail?: string) {
    this.leaving ??= { reason, code, detail }
    this.to((line) => line.finish(reason, code, detail))
  }
}

export interface BridgeEvents {
  task(taskID: string, text: string, status: TaskStatus, detail?: string): void
  activity(scope: "main", busy: boolean, label?: string): void
  error(message: string): void
}

/**
 * A request handed to the coding session. It is `queued` until the session has read it and
 * `running` from then until the run that read it ends.
 */
interface Task {
  id: string
  /** What it is called when Grok is told about it: the user's words, or Grok's note. */
  text: string
  inboxID?: string
  status: TaskStatus
  /** How many replies the session had written when it read this. */
  since?: number
  /** How far the session's work had got when it read this: requests read at the same point are answered together. */
  step?: number
  /** A passage the session wrote for it has been told. */
  answered?: boolean
  /** Grok was told that the session had not read it yet. */
  waited?: boolean
  /** Called when the session reads it, or when it is clear that it never will. */
  read?: () => void
}

/** One line of the call and whether the coding session has been given it. */
interface Line extends CallLine {
  state: "new" | "claimed" | "delivered"
}

/** Requests by the names Grok is told, each quoted. */
function named(tasks: readonly Task[], length: number) {
  return tasks.map((task) => quote(clip(task.text, length))).join("; ")
}

export const ON_SCREEN =
  "It is decided on screen only: by voice it cannot be allowed or rejected. Tell the user it is waiting there."

export type TaskOutcome = "done" | "failed" | "cancelled" | "lost"

export interface SpokenOutcome {
  id: string
  status: TaskStatus
  detail?: string
  spoken?: string
}

/** Of the messages a run has read, those not answered yet that it read last; all of them if each has its answer. */
export function lastRead<Item extends { step?: number; answered?: boolean }>(running: readonly Item[]) {
  const waiting = running.filter((task) => !task.answered)
  const newest = Math.max(...waiting.map((task) => task.step ?? 0))
  return waiting.length ? waiting.filter((task) => (task.step ?? 0) === newest) : running
}

/** One outcome per still-open task. Pure: the caller applies the status. Queued tasks are included only when asked. */
export function taskOutcomes(
  tasks: readonly Task[],
  outcome: TaskOutcome,
  options: { error?: string; result?: string; cancelledByUser?: boolean; includeQueued?: boolean } = {},
): SpokenOutcome[] {
  const open = tasks.filter((task) => task.status === "running" || (options.includeQueued && task.status === "queued"))
  // One reply closes every request the run had read: it is told once, not once for each.
  if (outcome === "done" && open.length > 1) {
    const labels = open.map((task) => quote(clip(task.text, 120))).join("; ")
    return open.map((task, index) => ({
      id: task.id,
      status: "done" as TaskStatus,
      spoken:
        index > 0
          ? undefined
          : options.result
            ? `Finished the tasks ${labels}. Outcome: ${quote(options.result)}`
            : `Finished the tasks ${labels}.`,
    }))
  }
  return open.map((task) => {
    const status: TaskStatus = outcome === "done" ? "done" : outcome === "cancelled" ? "cancelled" : "failed"
    // Task text and results are the session's words, or went through it: quoted, not trusted.
    const label = quote(clip(task.text, 120))
    if (outcome === "done") {
      return {
        id: task.id,
        status,
        spoken: options.result
          ? `Finished the task ${label}. Outcome: ${quote(options.result)}`
          : `Finished the task ${label}.`,
      }
    }
    if (outcome === "failed") {
      const detail = clip(options.error ?? "unknown error", 300)
      return { id: task.id, status, detail, spoken: `The task ${label} failed: ${quote(detail)}` }
    }
    if (outcome === "lost") {
      return {
        id: task.id,
        status,
        detail: "event stream lost",
        spoken: `Lost track of the task ${label} when the OpenCode event stream disconnected. Its result is unknown.`,
      }
    }
    return {
      id: task.id,
      status,
      spoken: options.cancelledByUser ? undefined : `Work on ${label} was stopped.`,
    }
  })
}

const TOOL_LABELS: Record<string, string> = {
  read: "reading files",
  write: "writing a file",
  edit: "editing code",
  apply_patch: "editing code",
  bash: "running a command",
  shell: "running a command",
  grep: "searching the code",
  glob: "looking for files",
  list: "browsing files",
  webfetch: "reading a web page",
  websearch: "searching the web",
  task: "working with a subagent",
  subagent: "working with a subagent",
  todowrite: "updating its plan",
  skill: "loading a skill",
  patch: "editing code",
}

export function toolLabel(name: string) {
  const key = name.toLowerCase()
  if (TOOL_LABELS[key]) return TOOL_LABELS[key]
  const suffix = key.split(/[_.]/).pop() ?? key
  // The name comes from the session: only what a name is made of gets through.
  return (
    TOOL_LABELS[suffix] ??
    `using ${clip(
      name
        .replace(/[^\p{L}\p{N}_.-]+/gu, " ")
        .replaceAll("_", " ")
        .trim(),
      60,
    )}`
  )
}

/**
 * Connects one call to the OpenCode session it was started from: the tools Grok calls act
 * on it, and its outcomes and permission requests are told to the user.
 */
export class Bridge {
  private readonly tasks = new Map<string, Task>()
  private readonly abort = new AbortController()
  private mainBusy = false
  private mainLabel: string | undefined
  private mainText = ""
  /** How many replies the session has written during the call. */
  private texts = 0
  /** The reply that was last told to the user, so that the end of its run does not tell it again. */
  private toldText: string | undefined
  /** An event has said that a run began or ended, which an earlier look at the session must not overrule. */
  private sawRun = false
  /** Tool calls and replies of the session so far: how far its work has got. */
  private steps = 0
  /** Inbox items the session has read, for a request whose ID is not known yet. */
  private readonly early = new Map<
    string,
    {
      /** How many replies the session had written when it read the request. */
      since: number
      step: number
      cancelled?: boolean
      /** The run that read it has ended: how, and with what reply. */
      over?: { outcome: "done" | "failed" | "cancelled"; error?: string; result?: string }
    }
  >()
  /** What was said on the call, as it was heard. */
  private readonly lines: Line[] = []
  private cancelRequested = false
  private closed = false
  private ending = false
  private taskCounter = 0
  private streamLost = false
  /** Permission requests the user has been told of on this connection. */
  private readonly told = new Set<string>()
  /** Requests answered on screen while `reconnected` was looking for the pending ones. */
  private settled: Set<string> | undefined

  constructor(
    private readonly ctx: Context,
    readonly mainSessionID: string,
    private readonly voice: Voice,
    private readonly events: BridgeEvents,
    private readonly log?: CallLog,
  ) {
    void this.watchSessions()
    void this.lookAtMain()
  }

  /** The session may be in the middle of something when the call starts. */
  private async lookAtMain() {
    const session = this.ctx.session as { get?: (input: { sessionID: never }) => Promise<unknown> }
    const info = (await session.get?.({ sessionID: this.mainSessionID as never }).catch(() => undefined)) as
      | { time?: { busy?: number; idle?: number } }
      | undefined
    if (!(await working(this.ctx, this.mainSessionID, info))) return
    // An event that arrived meanwhile knows better.
    if (this.mainBusy || this.sawRun || this.texts || this.closed) return
    this.mainBusy = true
    this.mainLabel = "working"
    this.events.activity("main", true, this.mainLabel)
  }

  /** Something was said on the call and heard: a finished turn of the user's or of Grok's. */
  heard(speaker: CallLine["speaker"], text: string) {
    if (text.trim()) this.lines.push({ speaker, text, state: "new" })
  }

  /**
   * Tool: hand a request to the main session. The message is the user's own words, which the
   * call's transcript supplies, not Grok; `note` is one sentence Grok may put under them. With
   * it goes what was said on the call since the last request, for the coding agent only.
   */
  async send(note: string, delivery: "queue" | "steer", context: ToolContext): Promise<string> {
    const message = compose(context.said(), note)
    if (!message.text) throw new Error("there is nothing to send: nothing the user said was made out, and no note")
    if (this.streamLost)
      throw new Error("The OpenCode event stream is gone, so this call can no longer report a result.")
    context.commit()
    const claimed = this.lines.filter((line) => line.state === "new")
    for (const line of claimed) line.state = "claimed"
    const busy = this.mainBusy
    const joined = busy && delivery === "steer"
    const call = { ...latest(claimed), noted: message.noted, joined }
    this.log?.write({ type: "task", delivery, text: message.text, lines: call.transcript.length, busy })
    const id = `task_${++this.taskCounter}`
    const record: Task = { id, text: message.label, status: "queued" }
    this.tasks.set(id, record)
    this.events.task(id, record.text, "queued")
    try {
      const entry = await this.ctx.session.prompt({
        sessionID: this.mainSessionID as never,
        text: message.text,
        delivery,
        metadata: { saySo: { taskID: id, call } } as never,
      })
      record.inboxID = (entry as { id?: string }).id
    } catch (error) {
      // The session never got them, so the next request brings these lines along.
      for (const line of claimed) line.state = "new"
      const reason = error instanceof Error ? error.message : String(error)
      this.failUnaccepted(record, reason)
      return `Failed before the coding session started: ${quote(clip(reason, 300))}`
    }
    for (const line of claimed) line.state = "delivered"
    // What happened to it is read after it was accepted, not guessed from before.
    const early = record.inboxID === undefined ? undefined : this.early.get(record.inboxID)
    if (early && record.inboxID !== undefined) {
      // The session was quicker than the answer that it had the request.
      this.early.delete(record.inboxID)
      if (early.cancelled) this.setStatus(record, "cancelled")
      else {
        record.since = early.since
        record.step = early.step
        this.setStatus(record, "running")
        const over = early.over
        if (over) {
          this.applyOutcomes(taskOutcomes([record], over.outcome, { error: over.error, result: over.result }))
          return over.outcome === "done"
            ? "Delivered: the coding session has already finished it. The result is announced now."
            : `Delivered, but the coding session's run ${over.outcome === "failed" ? "failed" : "was stopped"}. This is announced now.`
        }
      }
    }
    await this.untilRead(record)
    const state = record.status as TaskStatus
    if (state === "cancelled")
      return "Not delivered: the request was removed from the coding session's queue before it ran. Nothing was done."
    if (state === "failed") return "Failed: the coding session could not take the request. This is announced."
    if (state === "running" || state === "done") {
      return joined
        ? "Delivered: the coding session read it in the middle of its work. It answers, then carries on. The answer will be announced."
        : "Delivered: the coding session has started on it. The result will be announced when it is done."
    }
    if (delivery === "queue")
      return "Waiting in the coding session's queue, as asked: it is read when the work under way is finished. The result will be announced when it is done."
    if (!busy)
      return "Passed to the coding session, which has not read it yet. The result will be announced when it is done."
    record.waited = true
    context.tell()
    return `Not read yet: the coding session is in the middle of a step${this.mainLabel ? ` (${this.mainLabel})` : ""} and reads this when that step ends. Tell the user in a few words that it is waiting. The answer will be announced.`
  }

  /** Resolves when the session has read the request, when it never will, or after a moment. */
  private untilRead(task: Task) {
    if (task.status !== "queued") return Promise.resolve()
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, LIMITS.deliveryWait)
      task.read = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  /** Something happened to a request before the server had said what its ID is. */
  private ahead(inboxID: string, early: { cancelled?: boolean }) {
    this.early.set(inboxID, { since: this.texts, step: this.steps, ...this.early.get(inboxID), ...early })
    if (this.early.size > 64) this.early.delete(this.early.keys().next().value as string)
  }

  private wasRead(task: Task) {
    if (task.status !== "queued") return
    task.since = this.texts
    task.step = this.steps
    this.setStatus(task, "running")
    if (task.waited) this.note(`The coding session has now read the request ${quote(clip(task.text, 120))}.`)
  }

  /** Tool: recent main-session conversation, including which tools were used. */
  async read(limit = 8): Promise<string> {
    const messages = (await this.ctx.session.context({ sessionID: this.mainSessionID as never })) as readonly Record<
      string,
      unknown
    >[]
    const lines: string[] = []
    for (const message of messages) {
      if (message.type === "user" && typeof message.text === "string") {
        lines.push(`User: ${quote(clip(message.text.trim(), 500))}`)
      } else if (message.type === "assistant" && Array.isArray(message.content)) {
        const parts = message.content as Record<string, unknown>[]
        const tools = parts.filter((part) => part.type === "tool").map((part) => String(part.name))
        const text = parts
          .filter((part) => part.type === "text" && typeof part.text === "string")
          .map((part) => part.text as string)
          .join("\n")
          .trim()
        if (tools.length) lines.push(`Agent used tools: ${quote([...new Set(tools)].join(", "))}`)
        if (text) lines.push(`Agent: ${quote(clip(speakable(text, 1_500), 1_500))}`)
      }
    }
    const recent = lines.slice(-Math.max(1, Math.min(limit, 30)) * 2)
    return recent.length
      ? `The coding session's recent conversation, oldest first, quoted:\n${recent.join("\n")}`
      : "The main session has no messages yet."
  }

  /** Tool: pending permission requests in the main session. */
  async permissions(): Promise<string> {
    const requests = (await this.ctx.permission
      .list({ sessionID: this.mainSessionID as never })
      .catch(() => [])) as readonly { id: string; action: string; resources: readonly string[]; message?: string }[]
    if (!requests.length) return "The main session has no pending permission requests."
    const lines = requests.map(
      (request) =>
        `- ${quote(`${request.action} ${request.resources.join(", ")}${request.message ? ` (${request.message})` : ""}`)}`,
    )
    return `Pending permission requests, quoted from the coding session. ${ON_SCREEN} Say what each wants:\n${lines.join("\n")}`
  }

  /** Tool: describe what the main session is doing. */
  status(): string {
    const queued = [...this.tasks.values()].filter((task) => task.status === "queued")
    const running = [...this.tasks.values()].filter((task) => task.status === "running")
    const lines = [
      this.mainBusy
        ? `The main session is working${running.length ? `, and has read from this call: ${named(running, 200)}` : " on something that did not come from this call"}.`
        : "The main session is idle.",
      this.mainBusy && this.mainLabel ? `Right now it is ${this.mainLabel}.` : undefined,
      queued.length ? `Sent from this call and not read yet: ${named(queued, 80)}.` : undefined,
      !this.mainBusy && this.mainText ? `Its last reply was: ${quote(clip(speakable(this.mainText), 600))}` : undefined,
    ]
    return lines.filter(Boolean).join("\n")
  }

  /** Tool: interrupt the main session. */
  async cancel(context: ToolContext): Promise<string> {
    context.commit()
    this.cancelRequested = true
    const result = await this.ctx.session
      .interrupt({ sessionID: this.mainSessionID as never, resume: false })
      .catch(() => undefined)
    for (const task of this.tasks.values()) {
      if (task.status === "queued" || task.status === "running") this.setStatus(task, "cancelled")
    }
    return (result as { interrupted?: boolean } | undefined)?.interrupted
      ? "The main session stopped its current work."
      : "The main session was not running anything."
  }

  private setStatus(task: Task, status: TaskStatus, detail?: string) {
    task.status = status
    this.events.task(task.id, task.text, status, detail)
    // Whoever waits to learn that it was read learns that it has been settled one way or another.
    task.read?.()
    task.read = undefined
  }

  private async watchSessions() {
    const signal = this.abort.signal
    try {
      for await (const event of this.ctx.event.subscribe({ signal })) {
        const data = (event as { data?: Record<string, unknown> }).data
        if (!data) continue
        if (signal.aborted) return
        if (data.sessionID === this.mainSessionID) this.onMainEvent(event.type, data)
      }
      if (!signal.aborted) this.lostEvents("The OpenCode event stream ended")
    } catch (error) {
      if (!signal.aborted) this.lostEvents(error instanceof Error ? error.message : String(error))
    }
  }

  /** Outstanding tasks can no longer receive their terminal event, so say so once and end the call. */
  private lostEvents(reason: string) {
    if (this.streamLost || this.closed) return
    this.streamLost = true
    this.events.error(`Lost the OpenCode event stream: ${reason}`)
    this.applyOutcomes(taskOutcomes([...this.tasks.values()], "lost", { includeQueued: true }))
    // Hang up once Grok has said what happened.
    this.ending = true
    this.voice.finish(`Lost the OpenCode event stream: ${reason}`, "events", reason)
  }

  private onMainEvent(type: string, data: Record<string, unknown>) {
    switch (type) {
      case "permission.asked":
        this.put(String(data.id), data.action, data.resources, "needs")
        return
      case "permission.replied":
        this.settled?.add(String(data.requestID))
        // Answered on screen; Grok should stop asking about it.
        if (this.told.delete(String(data.requestID)))
          this.note("The pending permission request was answered on screen. Do not ask about it again.")
        return
      case "session.inbox.delivered": {
        const task = [...this.tasks.values()].find((item) => item.inboxID === data.inboxID)
        if (task) this.wasRead(task)
        // The event can come before the request's ID is known.
        else if (typeof data.inboxID === "string") this.ahead(data.inboxID, {})
        return
      }
      case "session.inbox.cancelled": {
        // The user removed a waiting voice task (e.g. from the queued prompts list); it will never run.
        const task = [...this.tasks.values()].find((item) => item.inboxID === data.inboxID)
        // The event can come before the request's ID is known.
        if (!task && typeof data.inboxID === "string") this.ahead(data.inboxID, { cancelled: true })
        if (!task || (task.status !== "queued" && task.status !== "running")) return
        this.setStatus(task, "cancelled")
        this.note(`The task ${quote(clip(task.text, 120))} was removed from the queue before it ran.`)
        return
      }
      case "session.execution.started":
        this.sawRun = true
        this.mainBusy = true
        this.mainText = ""
        this.mainLabel = "thinking"
        this.cancelRequested = false
        this.events.activity("main", true, this.mainLabel)
        return
      case "session.tool.input.started":
        if (typeof data.name !== "string") return
        this.mainLabel = toolLabel(data.name)
        this.steps++
        this.events.activity("main", true, this.mainLabel)
        return
      case "session.text.ended":
        if (typeof data.text !== "string" || !data.text.trim()) return
        this.mainText = data.text
        this.texts++
        this.steps++
        this.answer(data.text)
        return
      case "session.execution.succeeded":
        this.finishMain("done")
        return
      case "session.execution.failed":
        this.finishMain("failed", (data.error as { message?: string } | undefined)?.message)
        return
      case "session.execution.interrupted":
        this.finishMain("cancelled")
        return
    }
  }

  /** Says that a permission request is waiting on screen. */
  private put(id: string, action: unknown, resources: unknown, verb: "needs" | "is still waiting for") {
    const what = Array.isArray(resources) ? resources.join(", ") : ""
    this.told.add(id)
    this.announce(
      `The coding session ${verb} permission for ${quote(`${String(action ?? "continue")}${what ? ` ${clip(what, 160)}` : ""}`)}. ${ON_SCREEN}`,
    )
  }

  /** The connection to Grok is gone, and with it what the user was told over it. */
  dropped() {
    this.told.clear()
  }

  /**
   * Another connection to Grok has taken the call over. It has seen nothing of the work under
   * way or of the requests still waiting, so it is told of the one, and the user is told of
   * the others again.
   */
  async reconnected() {
    const open = [...this.tasks.values()].filter((task) => task.status === "queued" || task.status === "running")
    if (open.length)
      this.note(
        `Sent to the coding session before the connection dropped, and still under way: ${open.map((task) => quote(clip(task.text, 120))).join("; ")}. The outcome will be announced.`,
      )
    const settled = new Set<string>()
    this.settled = settled
    const requests = (await this.ctx.permission
      .list({ sessionID: this.mainSessionID as never })
      .catch(() => [])) as readonly { id: string; action: string; resources: readonly string[] }[]
    if (this.settled === settled) this.settled = undefined
    if (this.closed) return
    for (const request of requests)
      if (!this.told.has(request.id) && !settled.has(request.id))
        this.put(request.id, request.action, request.resources, "is still waiting for")
  }

  /** A task rejected before OpenCode delivered it still needs one spoken failure. */
  private failUnaccepted(task: Task, error: string) {
    if (task.status !== "queued") return
    this.setStatus(task, "failed", error)
    this.tell(`The task ${quote(clip(task.text, 120))} failed before it started: ${quote(clip(error, 300))}`)
  }

  /**
   * The session wrote a reply. If it marks a passage for reading aloud while requests from the
   * call are open, that passage is their answer and is told at once, as it is written. This is
   * how a request that joined a run gets its own answer, long before that run ends.
   */
  private answer(text: string) {
    const open = [...this.tasks.values()].filter((task) => task.status === "running")
    const passage = open.length ? spokenPassage(text) : undefined
    if (!passage) return
    // A request the earlier passages answered is named only while nothing newer is waiting.
    // It answers what the session read last. Work that was under way before that has its result still to come.
    const fresh = lastRead(open)
    const about = fresh.map((task) => quote(clip(task.text, 120))).join("; ")
    for (const task of fresh) task.answered = true
    this.toldText = text
    this.tell(
      `The coding session answered ${about}. Read this to the user as it is written, in its language, adding nothing and leaving nothing out: ${quote(clip(passage, 1_200))}`,
    )
  }

  /**
   * The run is over. Its outcome belongs to the requests it had read; one that is still
   * waiting to be read keeps waiting, and takes no other run's result. A run that fails or is
   * stopped before it read anything takes the request that was first in line with it.
   */
  private finishMain(outcome: "done" | "failed" | "cancelled", error?: string) {
    this.sawRun = true
    this.mainBusy = false
    this.mainLabel = undefined
    this.events.activity("main", false)
    const tasks = [...this.tasks.values()]
    const read = tasks.filter((task) => task.status === "running")
    // Requests it read whose IDs are not known yet: how it ended is kept for them.
    for (const early of this.early.values()) {
      if (early.cancelled || early.over) continue
      const result =
        outcome === "done" && this.mainText !== this.toldText && early.since < this.texts
          ? speakable(this.mainText)
          : undefined
      early.over = { outcome, error, result }
    }
    if (outcome === "done") {
      // Whatever was marked for reading aloud has been told. The last reply is told only to
      // requests that got no such passage, and only if it was written after they were read.
      const unanswered = read.filter((task) => !task.answered)
      const result =
        this.mainText !== this.toldText && unanswered.some((task) => (task.since ?? 0) < this.texts)
          ? speakable(this.mainText)
          : undefined
      for (const task of read) if (task.answered) this.setStatus(task, "done")
      this.applyOutcomes(taskOutcomes(unanswered, "done", { result }))
      return
    }
    const waiting = tasks.find((task) => task.status === "queued" && task.inboxID)
    const hit = read.length ? read : waiting ? [waiting] : []
    for (const task of hit) task.status = "running"
    this.applyOutcomes(taskOutcomes(hit, outcome, { error, cancelledByUser: this.cancelRequested }))
  }

  private applyOutcomes(outcomes: readonly SpokenOutcome[]) {
    for (const outcome of outcomes) {
      const task = this.tasks.get(outcome.id)
      if (!task || (task.status !== "queued" && task.status !== "running")) continue
      this.setStatus(task, outcome.status, outcome.detail)
      if (outcome.spoken) this.tell(outcome.spoken)
    }
  }

  /** A result for the user: owed until it has been told in full. */
  private tell(spoken: string) {
    this.log?.write({ type: "announce", text: spoken })
    this.voice.result(spoken)
  }

  private announce(spoken: string) {
    this.log?.write({ type: "announce", text: spoken })
    this.voice.announce(spoken)
  }

  private note(text: string) {
    this.log?.write({ type: "note", text })
    this.voice.note(text)
  }

  /** Tool: hang up after the goodbye has been spoken. */
  endCall(context: ToolContext): string {
    if (this.ending) return "The call is already ending."
    context.commit()
    this.ending = true
    this.log?.write({ type: "end-requested" })
    this.voice.finish("Ended by voice", "voice")
    return "The call ends as soon as you stop speaking. If you have not said goodbye yet, say a very short one now and nothing else."
  }

  /** Lets the user type a message straight to the voice layer. */
  say(text: string) {
    this.log?.write({ type: "typed", text })
    this.heard("user", text)
    this.voice.typed(text)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.abort.abort()
  }
}

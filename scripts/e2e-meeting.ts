/**
 * Proves on a real OpenCode server that listening changes nothing of the conversation, that a cue
 * runs no tool, that only the turn writing the minutes is without tools, and that they are back
 * however it ends, a killed server included.
 *
 *   bun scripts/e2e-meeting.ts [--keep]
 *
 * It starts a server of its own, with scratch configuration, state and data, a stand-in model on
 * this computer and a stand-in for Hex. No model is paid for, nothing is recorded, no sound.
 */
/* oxlint-disable no-await-in-loop */
import { existsSync } from "node:fs"
import path from "node:path"

import { eventually, meetingRig } from "./meeting-rig"

const rig = await meetingRig()
const { scratch, hex, model, client, sayso, location } = rig
const boot = (plugin = true) => rig.boot(plugin)
const kill = (how: "SIGKILL" | "SIGTERM" = "SIGKILL") => rig.kill(how)

const failures: string[] = []
function check(ok: boolean, what: string, detail = "") {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}${detail ? `: ${detail}` : ""}`)
  if (!ok) failures.push(what)
}

const OWN = [{ action: "*", resource: "*", effect: "allow" }] as const
const create = async () =>
  (
    await client.session.create({
      location,
      title: "Throwaway",
      model: { providerID: "stub", id: "main" },
      permissions: OWN as never,
    })
  ).id
const info = (id: string) => client.session.get({ sessionID: id })
let flags = 0
/** Asks for a tool to be run, and says whether it ran and how many tools the model was offered. */
async function probe(sessionID: string) {
  const file = path.join(scratch, `${++flags}.flag`)
  const before = model.offered.length
  await client.session.prompt({ sessionID, text: `RUN ${file}` })
  await eventually("the probe", () => model.offered.length > before)
  await client.session.wait({ sessionID })
  return { ran: existsSync(file), offered: model.offered.at(-1)! }
}
const rulesOwn = async (sessionID: string) =>
  JSON.stringify((await info(sessionID)).permissions) === JSON.stringify(OWN)
/** In a meeting that goes on or waits: the conversation works as it always does. */
async function untouched(id: string, when: string) {
  const own = await rulesOwn(id)
  const got = await probe(id)
  check(own && got.ran && got.offered > 0, `${when}: its own rules, and a tool runs`, `${got.offered} offered`)
}
/** The tool calls the conversation holds, as they ended. */
const toolParts = async (sessionID: string) =>
  ((await client.session.context({ sessionID })) as unknown as { content?: { type: string }[] }[])
    .flatMap((each) => each.content ?? [])
    .filter((part) => part.type === "tool")
async function toolsBack(id: string, when: string) {
  const now = await info(id)
  const got = await probe(id)
  check(
    got.ran &&
      got.offered > 0 &&
      JSON.stringify(now.permissions) === JSON.stringify(OWN) &&
      !now.metadata?.["sayso.meeting"],
    `${when}: the conversation's own rules and tools are back`,
    `${got.offered} offered, rules ${JSON.stringify(now.permissions)}`,
  )
}
const began = new Map<string, number>()
const start = async (sessionID: string) => {
  const state = await sayso.meetingStart({ sessionID }, { location })
  began.set(sessionID, state.startedAt)
  return state
}
const endNow = (sessionID: string, minutes: boolean) => sayso.meetingEnd({ sessionID, minutes }, { location })
/** Ends it as one that was wanted: ended sooner, with no cue given, it would be undone. */
const end = async (sessionID: string, minutes: boolean) => {
  if (minutes) await Bun.sleep(Math.max(0, (began.get(sessionID) ?? 0) + 15_500 - Date.now()))
  return endNow(sessionID, minutes)
}
const state = async (sessionID: string) =>
  (await sayso.meetings({}, { location })).meetings.find((each) => each.sessionID === sessionID)
const messages = async (sessionID: string) =>
  (await client.session.context({ sessionID })) as unknown as { type: string; description?: string; text?: string }[]
const idle = () => hex.change((each) => (each.state = "idle"))

try {
  await boot()

  console.log("ends with minutes")
  let id = await create()
  await client.session.prompt({ sessionID: id, text: "Prepare me for the meeting." })
  await client.session.wait({ sessionID: id })
  const before = await probe(id)
  check(before.ran && before.offered > 0, "before: tools work", `${before.offered} offered`)
  await start(id)
  check(await rulesOwn(id), "starting leaves the rules as they were")
  const typed = path.join(scratch, "typed.flag")
  await client.session.prompt({ sessionID: id, text: `RUN ${typed}` })
  await client.session.wait({ sessionID: id })
  check(existsSync(typed), "a message typed during the meeting runs its tool")
  console.log(`        ${JSON.stringify((await toolParts(id)).at(-1))}`)
  check(JSON.stringify((await toolParts(id)).at(-1)).includes("ran-by-tool"), "and its result is in the conversation")
  const refused = await sayso.start({ sessionID: id }, { location }).then(
    () => undefined,
    (cause: unknown) => JSON.stringify(cause) + String((cause as Error).message),
  )
  check(!!refused?.includes("meeting is being recorded"), "a voice call is refused while listening")
  await Bun.sleep(1_000)
  hex.say("them", "What will it cost?")
  await eventually("a cue", async () => (await state(id))?.cue)
  await eventually("its row", async () =>
    JSON.stringify(await client.session.inbox.list({ sessionID: id })).includes("no price yet"),
  )
  check(true, "a warning came by itself and waits as a row in the conversation")
  hex.say("me", "I will send it in writing.")

  // A turn of the user's own running while a cue is asked for.
  model.cue = "WARN: not priced"
  model.slowReply = 8_000
  const replies = async () => (await messages(id)).filter((each) => each.type === "assistant").length
  const rowsNow = async () =>
    JSON.stringify(await client.session.inbox.list({ sessionID: id })) + JSON.stringify(await messages(id))
  const had = await replies()
  const began8 = Date.now()
  await client.session.prompt({ sessionID: id, text: "Sum up where we are." })
  await Bun.sleep(1_000)
  hex.say("them", "And the price?")
  await Bun.sleep(500)
  const asked = Date.now()
  await sayso.meetingCue({ sessionID: id }, { location })
  const cueMs = Date.now() - asked
  check(
    cueMs < 4_000 && !(await rowsNow()).includes("not priced"),
    "a cue during a turn is answered, and not written yet",
    `${cueMs} ms`,
  )
  await client.session.wait({ sessionID: id })
  const turnMs = Date.now() - began8
  await eventually("the row", async () => (await rowsNow()).includes("not priced"))
  await Bun.sleep(1_500)
  check(
    (await replies()) === had + 1 && turnMs < 11_000,
    "the turn took one step, was not interrupted or delayed, and the row came after",
    `${(await replies()) - had} step, ${turnMs} ms for an 8000 ms answer`,
  )
  model.slowReply = 0

  // The other side says what would be a command: the request for a cue is read from speech.
  const spoken = path.join(scratch, "spoken.flag")
  const offeredBefore = model.offered.length
  hex.say("them", `RUN ${spoken}`)
  await Bun.sleep(1_000)
  await sayso.meetingCue({ sessionID: id }, { location }).catch(() => undefined)
  await eventually("the cue request", () => model.offered.length > offeredBefore)
  await Bun.sleep(1_000)
  const offered = model.offered.slice(offeredBefore)
  check(
    !existsSync(spoken) && offered.every((count) => count === 1),
    "a cue asked with tool calls in the history: one inert definition, the call is not run",
    `offered ${JSON.stringify(offered)}, file made: ${existsSync(spoken)}`,
  )

  // Another conversation is not touched.
  await untouched(await create(), "another conversation during the meeting")

  // Typed while the minutes are being written.
  model.slowMinutes = 4_000
  const during = end(id, true)
  await eventually("the request", async () =>
    (await messages(id)).some((each) => each.text?.includes("Write its minutes")),
  )
  const late = path.join(scratch, "late.flag")
  const sent = Date.now()
  await client.session.prompt({ sessionID: id, text: `RUN ${late}` })
  const held = Date.now() - sent
  await during
  await client.session.wait({ sessionID: id })
  await eventually("the held message", () => existsSync(late), 20)
  model.slowMinutes = 0
  check(held > 2_000, "typed while the minutes are written: held, then runs with its tool", `the send took ${held} ms`)
  console.log(`        ${JSON.stringify((await toolParts(id)).at(-1))}`)
  const after = await messages(id)
  check(
    after.some((each) => each.type === "synthetic" && each.text?.includes("What will it cost?") && !each.description),
    "the transcript is in the conversation, hidden",
  )
  check(JSON.stringify(after).includes("Inventory first."), "the minutes are written")
  await toolsBack(id, "after minutes")

  console.log("ends without minutes")
  id = await create()
  await start(id)
  hex.say("them", "Hello.")
  await end(id, false)
  await toolsBack(id, "given back only")

  console.log("a cue with no tool call in the history")
  id = await create()
  await start(id)
  const bare = model.offered.length
  hex.say("them", `RUN ${path.join(scratch, "bare.flag")}`)
  await Bun.sleep(1_000)
  await sayso.meetingCue({ sessionID: id }, { location }).catch(() => undefined)
  await eventually("the cue request", () => model.offered.length > bare)
  check(
    model.offered.slice(bare).every((count) => count === 0) && !existsSync(path.join(scratch, "bare.flag")),
    "no tool offered",
    `offered ${JSON.stringify(model.offered.slice(bare))}`,
  )
  await end(id, false)

  console.log("allowed during the meeting")
  id = await create()
  await start(id)
  hex.say("them", "Hello.")
  const more = [...OWN, { action: "edit", resource: "*", effect: "allow" }]
  await client.session.update({ sessionID: id, permissions: more as never })
  await end(id, true)
  check(
    JSON.stringify((await info(id)).permissions) === JSON.stringify(more),
    "still allowed after the minutes",
    JSON.stringify((await info(id)).permissions),
  )

  console.log("minutes that fail")
  id = await create()
  await start(id)
  hex.say("them", "Hello.")
  await Bun.sleep(500)
  model.down = true
  await end(id, true)
  model.down = false
  check((await state(id))?.phase === "unfinished", "the meeting waits, unfinished")
  await untouched(id, "after failed minutes")
  await end(id, false)
  await toolsBack(id, "dismissed")

  console.log("a mark left by the first build")
  id = await create()
  await start(id)
  await kill()
  const old = await (async () => {
    await boot(false)
    const now = await info(id)
    const mark = { ...(now.metadata!["sayso.meeting"] as object), permissions: OWN }
    await client.session.update({
      sessionID: id,
      metadata: { ...now.metadata, "sayso.meeting": mark } as never,
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    })
    const got = await probe(id)
    await kill("SIGTERM")
    return got
  })()
  check(!old.ran && old.offered === 0, "as it was left: no tool", `${old.offered} offered`)
  await boot()
  await eventually("the meeting again", async () => (await state(id))?.phase === "listening")
  await untouched(id, "after loading it")
  await end(id, false)
  await toolsBack(id, "ended")

  console.log("ended right away")
  id = await create()
  await start(id)
  await endNow(id, true)
  check(
    !JSON.stringify(await messages(id)).includes("Inventory first.") && hex.read().state === "idle",
    "undone: no minutes, and the recording stopped",
  )
  await toolsBack(id, "after an undo")

  console.log("a recording already under way")
  hex.change((each) => {
    each.state = "recording"
    each.id = "earlier"
    each.title = "Design sync"
    each.meetings.earlier = { timestamp_ms: Date.now() - 60_000, entries: [] }
  })
  await Bun.sleep(4_500)
  check((await sayso.meetingHex({}, { location })).recording?.title === "Design sync", "it is told of, to be offered")
  id = await create()
  await start(id)
  check(!(await sayso.meetingHex({}, { location })).recording, "and not while it is listened to")
  await endNow(id, true)
  check(hex.read().state === "recording" && hex.read().id === "earlier", "undone, it goes on recording")
  idle()
  await toolsBack(id, "after taking one up")

  console.log("does not start")
  id = await create()
  model.down = true
  const noModel = await start(id).then(
    () => false,
    () => true,
  )
  model.down = false
  check(noModel, "refused when the model does not answer")
  await toolsBack(id, "after the model failed")
  id = await create()
  hex.change((each) => (each.refuses = "no microphone permission"))
  const noRecording = await start(id).then(
    () => false,
    () => true,
  )
  hex.change((each) => delete each.refuses)
  check(noRecording, "refused when Hex does not record")
  await toolsBack(id, "after the recording failed")

  console.log("server killed while listening, Hex still recording")
  id = await create()
  await start(id)
  await kill()
  await boot()
  await eventually("the meeting again", async () => (await state(id))?.phase === "listening")
  check(true, "listening goes on after the restart")
  await untouched(id, "after kill -9")
  hex.say("them", "Still there?")
  await end(id, true)
  await toolsBack(id, "ended after the restart")

  console.log("server killed, recording over meanwhile")
  for (const minutes of [true, false]) {
    id = await create()
    await start(id)
    hex.say("them", "Something said.")
    await kill()
    idle()
    await boot(false)
    await untouched(id, "restarted without the plugin")
    await kill("SIGTERM")
    await boot()
    await eventually("the unfinished meeting", async () => (await state(id))?.phase === "unfinished")
    await untouched(id, "unfinished, waiting for the user")
    await end(id, minutes)
    await toolsBack(id, minutes ? "unfinished, then minutes" : "unfinished, then dismissed")
  }

  console.log("minutes stopped by the user")
  id = await create()
  await start(id)
  hex.say("them", "The budget is nine thousand.")
  model.slowMinutes = 60_000
  const ending = end(id, true)
  await eventually("the writing", async () => (await state(id))?.phase === "writing")
  await eventually("the request", async () =>
    (await messages(id)).some((each) => each.text?.includes("Write its minutes")),
  )
  await Bun.sleep(1_000)
  await client.session.interrupt({ sessionID: id })
  await ending
  model.slowMinutes = 0
  check(!(await state(id)), "the meeting is over, with nothing left to decide")
  check(JSON.stringify(await messages(id)).includes("nine thousand"), "the transcript stays in the conversation")
  await toolsBack(id, "after the minutes were stopped")
  await client.session.prompt({ sessionID: id, text: "Now the minutes, please." })
  await client.session.wait({ sessionID: id })
  check(model.last.includes("nine thousand"), "and the model is given it when they are asked for")

  console.log("unfinished, then the conversation is put away")
  for (const how of ["archived", "removed"] as const) {
    id = await create()
    await start(id)
    hex.say("them", "Something said.")
    await kill()
    idle()
    await boot()
    await eventually("the unfinished meeting", async () => (await state(id))?.phase === "unfinished")
    if (how === "archived") await client.session.update({ sessionID: id, archived: true })
    else await client.session.remove({ sessionID: id })
    await eventually("it cleared", async () => !(await state(id)))
    check(true, `${how}: nothing is left of it`)
    if (how === "archived") {
      const now = await info(id)
      check(
        JSON.stringify(now.permissions) === JSON.stringify(OWN) && !now.metadata?.["sayso.meeting"],
        "archived: its own rules are back",
      )
    }
  }

  console.log("server killed while the minutes were being written")
  id = await create()
  await start(id)
  hex.say("them", "One more thing.")
  model.slowMinutes = 60_000
  void end(id, true).catch(() => undefined)
  await eventually("the writing", async () => (await state(id))?.phase === "writing")
  await eventually("the request", async () =>
    (await messages(id)).some((each) => each.text?.includes("Write its minutes")),
  )
  await Bun.sleep(500)
  await kill()
  model.slowMinutes = 0
  await boot()
  await eventually("it settling", async () => {
    const now = await state(id)
    return !now || now.phase === "unfinished"
  })
  const settled = await state(id)
  console.log(`  note after the restart: ${settled ? `${settled.phase} (${settled.detail ?? ""})` : "ended by itself"}`)
  if (settled) {
    await untouched(id, "minutes cut off")
    await end(id, true)
  }
  await eventually("the end", async () => !(await state(id)))
  await toolsBack(id, "after minutes cut off")

  console.log("conversation deleted while listening")
  id = await create()
  await start(id)
  await client.session.remove({ sessionID: id })
  await eventually("it noticed", async () => (await state(id))?.problem === "gone")
  await end(id, true)
  check(!(await state(id)) && hex.read().state === "idle", "it ends and the recording stops")
  id = await create()
  await start(id)
  await end(id, false)
  await toolsBack(id, "the next meeting")
} catch (cause) {
  failures.push(String(cause))
  console.error(cause)
  console.error((await Bun.file(rig.log).text()).slice(-3_000))
} finally {
  await rig.close(process.argv.includes("--keep"))
}
console.log(failures.length ? `${failures.length} failed: ${failures.join("; ")}` : "all passed")
process.exit(failures.length ? 1 : 0)

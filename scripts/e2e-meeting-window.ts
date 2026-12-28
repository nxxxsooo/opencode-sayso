/**
 * The whole of meeting mode as the user meets it, in the installed desktop app: headless, on a
 * private server with a stand-in model and a stand-in for Hex, driven by clicks. It takes a
 * picture of every state. Nothing is recorded and no model is paid for.
 *
 *   bun scripts/e2e-meeting-window.ts [--out <dir>] [--language zh|en] [--keep]
 */
/* oxlint-disable no-await-in-loop */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { parseArgs } from "node:util"

import { launchDesktop, type Desktop } from "./desktop-app"
import { eventually, meetingRig } from "./meeting-rig"

const ROOT = path.resolve(import.meta.dir, "..")
const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    out: { type: "string", default: path.join(ROOT, "e2e-output", "meeting-window") },
    language: { type: "string", default: "zh" },
    keep: { type: "boolean", default: false },
  },
})
const out = path.resolve(values.out)
mkdirSync(out, { recursive: true })

const rig = await meetingRig({ calls: true })
const { hex, model, client, location } = rig
model.cue = "WARN: 总工期和报价别当场答应"
model.minutes = "## 会议纪要\n\n- 库存先上，财务晚一个月切。"

const failures: string[] = []
function check(ok: boolean, what: string) {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`)
  if (!ok) failures.push(what)
}

/**
 * A minute of the faintest hiss as the microphone, so that a call hears nothing of this computer.
 * With no sound at all it would warn of a dead microphone, in place of the strip's buttons.
 */
const silence = path.join(rig.scratch, "silence.wav")
{
  const data = 48_000 * 2 * 60
  const wav = Buffer.alloc(44 + data)
  wav.write("RIFF", 0, "latin1")
  wav.writeUInt32LE(36 + data, 4)
  wav.write("WAVEfmt ", 8, "latin1")
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(48_000, 24)
  wav.writeUInt32LE(96_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36, "latin1")
  wav.writeUInt32LE(data, 40)
  for (let at = 44; at < wav.length; at += 2) wav.writeInt16LE(Math.round(Math.random() * 16 - 8), at)
  writeFileSync(silence, wav)
}

let desktop: Desktop | undefined
let apps = 0
let appHome = ""
async function open(sessionID: string) {
  const home = (appHome = rig.dir(`app-${apps++}`))
  desktop = await launchDesktop({
    scratch: home,
    server: rig.server,
    plugin: path.join(ROOT, "gui"),
    language: values.language,
    size: "1000x720",
    args: [
      "--directory",
      rig.project,
      "--session",
      sessionID,
      "--opencode-sayso-input",
      silence,
      "--opencode-sayso-output",
      "none",
    ],
  })
  return desktop
}
const shot = async (name: string) => {
  await Bun.sleep(500)
  // The app writes only inside its own directory: the picture is copied out of it.
  const taken = path.join(appHome, `${name}.png`)
  await desktop!.snap(taken)
  copyFileSync(taken, path.join(out, `${name}.png`))
}
const key = (name: string) => ({ key: `opencode-sayso-${name}` })
const click = async (name: string) => {
  await desktop!.wait(key(name))
  // A button that is still disabled declines the click.
  await eventually(`a click on ${name}`, () => desktop!.click(key(name)).then(() => true), 15)
}
/** A text somewhere in the plugin's strip. */
const says = (words: string) =>
  eventually(
    `"${words}" on the strip`,
    async () => (await desktop!.texts("composer.before:strip")).some((text) => text.includes(words)),
    20,
  )
const listed = async (sessionID: string) =>
  (await rig.sayso.meetings({}, { location })).meetings.find((each) => each.sessionID === sessionID)

const zh = values.language === "zh"
const words = zh
  ? {
      listening: "旁听中",
      writing: "正在写纪要",
      unfinished: "另一场旁听没正常结束",
      elsewhere: "在另一个对话里",
      recording: "录音停了",
      noModel: "模型没回答",
      sentTo: "文字发给 Main",
      offer: "Hex 正在录《仓储周会》",
      after: "正在写纪要，写完接通",
    }
  : {
      listening: "Sitting in",
      writing: "Writing the minutes",
      unfinished: "Another meeting did not finish",
      elsewhere: "in another chat",
      recording: "Recording stopped",
      noModel: "The model did not answer",
      sentTo: "Text goes to Main",
      offer: "Hex is recording “仓储周会”",
      after: "Writing minutes, call follows",
    }

async function session(title: string) {
  const { id } = await client.session.create({ location, title, model: { providerID: "stub", id: "main" } })
  await client.session.prompt({ sessionID: id, text: "下午两点的仓储系统咨询，帮我准备一下。" })
  await client.session.wait({ sessionID: id })
  return id
}

/** Types a slash command into the composer and runs it. */
async function slash(command: string) {
  await desktop!.type({ key: "prompt" }, `/${command}`)
  await Bun.sleep(600)
  await desktop!.key("Enter")
}

try {
  await rig.boot()
  const main = await session("仓储系统咨询")
  const other = await session("别的事")
  await open(main)
  await Bun.sleep(4_000)
  await shot("0-conversation")
  await slash("listen")
  await desktop!.wait(key("meeting-start"))
  await Bun.sleep(1_000)
  await shot("1-start")
  await click("meeting-start")
  await says(words.sentTo)
  await shot("2-first-seconds")
  await says(words.listening)
  await eventually("the meeting", async () => (await listed(main))?.phase === "listening")
  check(true, "started from /listen and the explanation sheet; its first seconds say where the words go")
  await shot("2-listening")

  await Bun.sleep(1_200)
  hex.say("them", "两个月能把库存和财务一起换掉吗？总价多少？")
  await says("总工期和报价别当场答应")
  check(true, "a warning came by itself onto the strip")
  await Bun.sleep(1_500)
  await shot("3-cue")

  model.cue = "ASK: 现在的期初库存有人盘过吗？"
  await click("meeting-cue")
  await says("期初库存")
  check(true, "the button brought a cue")
  await shot("3a-cues-in-conversation")

  // A new session's page is not the meeting's conversation.
  await desktop!.click({ key: "new" })
  await eventually(
    "the other conversation",
    async () => (await desktop!.texts("composer.before:strip")).some((each) => each.includes(words.elsewhere)),
    10,
  )
    .then(() => check(true, "another conversation says where the cues go"))
    .catch(async () => {
      check(false, "another conversation says where the cues go")
    })
  await shot("4-elsewhere")
  await click("meeting-go")
  await says(words.listening)

  model.slowMinutes = 5_000
  await click("meeting-end")
  await says(words.writing)
  await shot("5-writing")
  await eventually("the end", async () => !(await listed(main)))
  model.slowMinutes = 0
  check(true, "ended into minutes")
  await Bun.sleep(1_500)
  await shot("6-minutes")

  // From now on there is no sheet. A start that fails says why and leaves the tools on.
  model.down = true
  await slash("listen")
  await eventually(
    "why it did not start",
    async () => (await desktop!.texts("")).some((each) => each.includes(words.noModel)),
    30,
  )
  check(true, "a model that does not answer is said, with no sheet")
  await shot("6d-model-down")
  model.down = false

  // What Hex records by itself is offered, and nothing is sent until the press.
  const hexRecords = (id: string) =>
    hex.change((each) => {
      each.state = "recording"
      each.id = id
      each.title = "仓储周会"
      each.meetings[id] = { timestamp_ms: Date.now() - 60_000, entries: [] }
    })
  const offered = async () => !!(await desktop!.get(key("meeting-sitIn")))
  const asked = model.last
  hexRecords("own-1")
  await says(words.offer)
  await shot("9-offer")
  check(model.last === asked && !(await listed(main)), "Hex's own recording is offered, with nothing started or sent")
  await click("meeting-quiet")
  await Bun.sleep(7_000)
  check(!(await offered()), "turned down, it is not offered again")
  hexRecords("own-2")
  await eventually("the offer", offered, 15)
  const before = hex.read().ran.length
  await click("meeting-sitIn")
  await says(words.listening)
  await click("meeting-end")
  await eventually("the end", async () => !(await listed(main)))
  check(hex.read().ran.length === before && hex.read().state === "recording", "taken up and undone, it goes on")
  await eventually("the offer again", offered, 15)
  hex.change((each) => (each.state = "idle"))
  await eventually("no offer", async () => !(await offered()), 15)

  // A call and a meeting, each switched into the other.
  const callStrip = async () => !!(await desktop!.get(key("mute")))
  await desktop!.click({ key: "js:opencode-sayso:slot:composer.toolbar:call" })
  await eventually("the call", callStrip, 45)
  await Bun.sleep(7_000)
  const switchShown = async () => !!(await desktop!.get(key("meeting")))
  check(!(await switchShown()), "with nothing recorded the call offers no switch")
  hexRecords("own-3")
  await eventually("the switch", switchShown, 15)
  check(!(await offered()), "during a call it is the switch alone, not the offer row too")
  await shot("10-call")
  await click("meeting")
  await says(words.listening)
  check((await rig.sayso.status({}, { location })).callID === undefined, "call to meeting: the call ended")
  await shot("11-after-switch")
  await Bun.sleep(1_200)
  hex.say("them", "两个月能上线吗？")
  await says("期初库存")
  model.slowMinutes = 5_000
  await click("meeting-call")
  await says(words.after)
  await shot("12-to-call")
  await eventually("the call after the minutes", callStrip, 45)
  model.slowMinutes = 0
  check(!(await listed(main)), "meeting to call: minutes written, then connected")

  // Again, giving the call up while the minutes are written.
  await eventually("no switch once the recording ended", async () => !(await switchShown()), 15)
  hexRecords("own-4")
  await click("meeting")
  await says(words.listening)
  await Bun.sleep(1_200)
  hex.say("them", "那价格呢？")
  await says("期初库存")
  model.slowMinutes = 5_000
  await click("meeting-call")
  await says(words.after)
  await click("meeting-cancel")
  await eventually("the end", async () => !(await listed(main)))
  model.slowMinutes = 0
  await Bun.sleep(3_000)
  check(!(await callStrip()), "given up, no call connects")

  // A conversation at work is not waited for.
  model.slowReply = 12_000
  await client.session.prompt({ sessionID: main, text: "再整理一下要点。" })
  await Bun.sleep(1_000)
  // Only that answer is slow: the start's own trial of the model is not.
  model.slowReply = 0
  await slash("listen")
  await eventually("the meeting", async () => (await listed(main))?.phase === "listening", 8)
  const { time } = await client.session.get({ sessionID: main })
  check((time.busy ?? 0) > (time.idle ?? 0), "it starts while an answer is still being worked on")
  await click("meeting-end")
  await eventually("the end", async () => !(await listed(main)))

  // Problems, on a meeting of their own.
  await slash("listen")
  await says(words.listening)
  hex.change((each) => (each.state = "idle"))
  await says(words.recording)
  await shot("7-recording-stopped")
  await click("meeting-record")
  await says(words.listening)
  check(true, "a recording that stopped was taken up again")
  hex.say("them", "好的。")

  // The window goes, the server dies, the recording ends: told when the app next shows the project.
  await desktop!.quit()
  desktop = undefined
  await rig.kill()
  hex.change((each) => (each.state = "idle"))
  await rig.boot()
  await open(other)
  await says(words.unfinished)
  check(true, "an unfinished meeting is told at the first window of its project")
  await shot("8-unfinished")
  await click("meeting-close")
  await eventually("the end", async () => !(await listed(main)))
  const info = await client.session.get({ sessionID: main })
  check(!info.metadata?.["sayso.meeting"], "closed from another conversation: nothing is left of it")
} catch (cause) {
  failures.push(String(cause))
  console.error(cause)
  await shot("failure").catch(() => undefined)
} finally {
  await desktop?.quit()
  await rig.close(values.keep)
}
console.log(failures.length ? `${failures.length} failed` : "all passed")
process.exit(failures.length ? 1 : 0)

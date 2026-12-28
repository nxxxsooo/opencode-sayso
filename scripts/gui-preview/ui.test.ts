import { describe, expect, test } from "bun:test"

import type { CallState, Entry, Stage } from "../../gui/call/core"
import { MESSAGES, fill } from "../../gui/call/messages"
import de from "../../gui/locales/de.json"
import en from "../../gui/locales/en.json"
import zh from "../../gui/locales/zh.json"
import zht from "../../gui/locales/zht.json"
import { buddy, poseOf, type Look } from "../../gui/ui/buddy"
import {
  ACTIVITIES,
  INTRO_MS,
  SENT_MS,
  activityText,
  buttonView,
  entryMenu,
  lastMarked,
  mineMenu,
  moreMenu,
  offersFresh,
  smooth,
  stripLines,
  stripView,
  LEFT_MS,
  transcriptItems,
  type StripInput,
} from "../../gui/ui/model"
import { passage } from "../../gui/ui/passage"

const catalogs: Record<string, Record<string, string>> = { en, zh, zht, de }
const t = (key: string, variables?: Record<string, string | number>) => fill(catalogs.en[key] ?? key, variables)

const state = (patch: Partial<CallState> = {}): CallState => ({
  phase: "live",
  sessionID: "a",
  muted: false,
  startedAt: 1,
  liveAt: 2,
  inputLevel: 0,
  micLevel: 0,
  speakerLevel: 0,
  queued: 0,
  entries: [],
  revision: 0,
  ...patch,
})

const strip = (patch: Partial<CallState> = {}, stage: Stage = "listening", input: Partial<StripInput> = {}) =>
  stripView({
    state: state(patch),
    stage,
    sessionID: "a",
    sessionTitle: "Fix the stream",
    can: { ok: true },
    now: 100_000,
    dismissed: false,
    t,
    ...input,
  })

const places = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).toSorted()

const hearing = () => strip({ mode: "direct", draft: { id: "d", state: "speaking", text: "run the tests" } })!

describe("the user's words in a narrow window", () => {
  test("take a line of their own with what is done with them, so the title's line stays as it was", () => {
    const listening = strip({ mode: "direct" })!
    const lines = stripLines(hearing(), true)
    expect(lines.above).toBe("run the tests")
    expect(lines.words).toEqual(["send", "discard"])
    expect(lines.actions).toEqual(stripLines(listening, true).actions)
  })

  test("stay beside the title in a wide window", () => {
    expect(stripLines(hearing(), false)).toEqual({ words: [], actions: hearing().actions, menued: false })
  })
})

const offered = (patch: Partial<CallState>, stage: Stage = "listening") =>
  strip({ mode: "direct", ...patch }, stage, { switchable: true })!.actions

describe("the way to a meeting on a call's strip", () => {
  test("is first while the call is calm, so that no other button moves", () => {
    for (const patch of [{}, { muted: true }] as const) {
      expect(offered(patch)).toEqual(["meeting", "more", "mute", "hangUp"])
      expect(offered(patch).slice(1)).toEqual(strip({ mode: "direct", ...patch })!.actions)
    }
    expect(offered({}, "thinking")[0]).toBe("meeting")
    expect(offered({ hungUp: true })).toEqual(["meeting", "stop"])
  })

  test("is left out while words are on their way, or something is wrong", () => {
    const draft = { id: "d", state: "speaking" as const, text: "" }
    expect(offered({ draft })).not.toContain("meeting")
    expect(offered({ draft: { ...draft, text: "run the tests" } })).not.toContain("meeting")
    expect(offered({ phase: "connecting" })).not.toContain("meeting")
    expect(offered({ phase: "error", error: "no" })).not.toContain("meeting")
  })

  test("is in the More menu of a narrow window", () => {
    const shown = strip({ mode: "direct" }, "listening", { switchable: true })!
    expect(stripLines(shown, true)).toEqual({ words: [], actions: ["more", "mute", "hangUp"], menued: true })
    expect(stripLines(shown, false).actions).toContain("meeting")
    expect(moreMenu({ again: false, direct: true, start: true, meeting: true }, t)[0]!.id).toBe("meeting")
  })
})

describe("locales", () => {
  const keys = Object.keys(en).toSorted()

  test("English repeats every message of the call logic", () => {
    for (const [key, message] of Object.entries(MESSAGES)) expect(catalogs.en[key]).toBe(message)
  })

  for (const [language, catalog] of Object.entries(catalogs)) {
    test(`${language} has the same keys and placeholders`, () => {
      expect(Object.keys(catalog).toSorted()).toEqual(keys)
      for (const key of keys) {
        expect(catalog[key].trim()).not.toBe("")
        expect([key, places(catalog[key])]).toEqual([key, places(catalogs.en[key])])
      }
    })
  }

  test("every key the views ask for exists", async () => {
    const source = await Promise.all(
      ["ui/index.ts", "ui/model.ts", "ui/voicepanel.ts", "ui/cards.ts", "ui/page.ts", "page.ts", "settings.ts"].map(
        (file) => Bun.file(`${import.meta.dir}/../../gui/${file}`).text(),
      ),
    )
    const used = [...source.join("\n").matchAll(/"((?:ui|page)\.[\w.]*\w)"/g)].map((match) => match[1])
    expect(used.filter((key) => !(key in en))).toEqual([])
    for (const stage of ["listening", "thinking", "speaking"]) expect(en).toHaveProperty([`ui.${stage}`])
  })
})

const button = (patch: Partial<CallState>, ok = true, elsewhere?: string) =>
  buttonView(state(patch), ok ? { ok: true } : { ok: false, reason: "Open a session" }, t, elsewhere)

describe("button", () => {
  test("follows the call", () => {
    expect(button({ phase: "idle" }).kind).toBe("idle")
    expect(button({ phase: "error" }).kind).toBe("idle")
    expect(button({ phase: "connecting" }).kind).toBe("connecting")
    expect(button({ phase: "live" }).kind).toBe("live")
    expect(button({ phase: "closing" })).toMatchObject({ kind: "closing", disabled: true })
  })

  test("says why a call cannot start", () => {
    expect(button({ phase: "idle" }, false)).toMatchObject({ kind: "unavailable", disabled: true })
    expect(button({ phase: "idle" }, false).help).toContain("Open a session")
  })

  test("still hangs up a call that runs in another session", () => {
    expect(button({ phase: "live" }, false, "Docs")).toMatchObject({ kind: "live", disabled: false })
    expect(button({ phase: "live" }, false, "Docs").label).toContain("Docs")
  })
})

describe("strip", () => {
  test("is absent without a call", () => {
    expect(strip({ phase: "idle" }, "idle")).toBeNull()
    expect(strip({ phase: "error", error: "x" }, "error", { dismissed: true })).toBeNull()
  })

  test("makes it plain that the user can speak once connected", () => {
    expect(strip()).toMatchObject({ title: "You can speak now", tone: "success", indicator: "mic" })
    expect(strip({}, "thinking")?.title).toBe("Thinking…")
    expect(strip({ speakerLevel: 0.5 }, "speaking")).toMatchObject({ indicator: "voice" })
  })

  test("shows connecting and the permission prompt", () => {
    expect(strip({ phase: "connecting" }, "connecting")).toMatchObject({ indicator: "busy", actions: ["cancel"] })
    const asking = strip({ phase: "connecting", asking: "OpenCode" }, "connecting")
    expect(asking).toMatchObject({ tone: "warning", important: true })
    expect(asking?.detail).toContain("OpenCode")
  })

  test("says that a dropped connection is being made again, and still lets the user hang up", () => {
    const view = strip({ phase: "connecting", reconnecting: true }, "connecting")
    expect(view).toMatchObject({
      title: "Reconnecting…",
      detail: "The connection to Grok dropped. Grok can't hear you until it is back.",
      tone: "warning",
      indicator: "busy",
      actions: ["more", "mute", "hangUp"],
    })
    // The system's question about the microphone still comes first.
    expect(strip({ phase: "connecting", reconnecting: true, asking: "OpenCode" }, "connecting")?.title).toBe(
      "Waiting for microphone access",
    )
    expect(button({ phase: "connecting", reconnecting: true })).toMatchObject({
      kind: "connecting",
      label: "End the voice call",
    })
    for (const catalog of Object.values(catalogs)) expect(catalog["ui.reconnecting"]).toBeTruthy()
  })

  test("shows a silent microphone, muting and a failure", () => {
    expect(strip({ noInput: "USB Mic" })).toMatchObject({ tone: "warning", important: true })
    expect(strip({ noInput: "USB Mic" })?.detail).toContain("USB Mic")
    expect(strip({ muted: true })).toMatchObject({ title: "Muted", indicator: "flat", muted: true })
    expect(strip({ muted: true }, "speaking")).toMatchObject({ indicator: "voice", muted: true })
    const failed = strip({ phase: "error", error: "Dropped" }, "error")
    expect(failed).toMatchObject({ tone: "danger", detail: "Dropped", actions: ["retry", "transcript", "dismiss"] })
    expect(strip({ phase: "error" }, "error", { can: { ok: false, reason: "no" } })?.actions).not.toContain("retry")
  })

  test("says what the session is doing and what is queued", () => {
    expect(strip({ mainActivity: "reading files", queued: 2 })?.detail).toBe("OpenCode: reading files · 2 queued")
    expect(strip({ voiceActivity: "handing work to OpenCode" }, "thinking")?.detail).toBe("Handing work to OpenCode")
  })

  test("names the call's session and offers the way back from another one", () => {
    for (const sessionID of ["b", undefined]) {
      const view = strip({}, "listening", { sessionID })
      expect(view?.detail).toContain("Fix the stream")
      expect(view?.actions[0]).toBe("goToCall")
    }
    expect(strip()?.actions).not.toContain("goToCall")
  })
})

test("activity labels are translated, unknown ones kept", () => {
  for (const [label, key] of Object.entries(ACTIVITIES)) {
    expect(en).toHaveProperty([key])
    expect(activityText(label, t)).toBe(catalogs.en[key])
  }
  expect(activityText("using jira search", t)).toBe("using jira search")
  expect(activityText("Reading package.json", t)).toBe("Reading package.json")
  expect(activityText("constructor", t)).toBe("constructor")
})

const look = (pose: Look["pose"], more: Partial<Look> = {}): Look => ({ pose, muted: false, dark: true, ...more })

/** The height of a shape, from the points of its path. */
const tall = (d: string) => {
  const ys = (d.match(/-?[\d.]+/g) ?? []).map(Number).filter((_, index) => index % 2)
  return Math.max(...ys) - Math.min(...ys)
}

/** The bars beside the character, which are the last shapes while it listens. */
const voice = (level: number, frame = 0) => buddy(look("listen"), level, frame).slice(-4)
/** Its mouth, while it reads. */
const mouth = (level: number) => buddy(look("read"), level, 0).slice(-5)

test("the level is still in silence and rises with what is heard or read", () => {
  expect(smooth(0, 0.8)).toBe(0.8)
  expect(smooth(0.8, 0)).toBeLessThan(0.8)
  expect(smooth(0.005, 0)).toBe(0)
  for (const bars of [voice, mouth]) {
    const heights = (level: number) => bars(level).map((shape) => tall(shape.d))
    expect(Math.max(...heights(1))).toBeGreaterThan(Math.max(...heights(0.1)))
    expect(Math.max(...heights(5))).toBe(Math.max(...heights(1)))
    expect(Math.max(...heights(1))).toBeLessThanOrEqual(16)
    expect(new Set(heights(0)).size).toBe(1)
  }
})

test("in silence nothing but a blink or a look around changes the picture", () => {
  const frames = (pose: Look["pose"], more?: Partial<Look>) =>
    new Set(Array.from({ length: 41 }, (_, frame) => JSON.stringify(buddy(look(pose, more), 0, frame)))).size
  expect(frames("listen")).toBe(1)
  expect(frames("rest")).toBe(1)
  expect(frames("work")).toBe(3)
  expect(buddy(look("rest"), 0, 42)).not.toEqual(buddy(look("rest"), 0, 0))
  // Muted, its eyes are lines already.
  expect(buddy(look("rest", { muted: true }), 0, 42)).toEqual(buddy(look("rest", { muted: true }), 0, 0))
})

test("what it does is told by its shape, not by colour alone", () => {
  const shape = (pose: Look["pose"], muted = false) => buddy(look(pose, { muted }), 0, 0).map((each) => each.d)
  const all = [shape("listen"), shape("read"), shape("rest"), shape("rest", true)]
  expect(new Set(all.map((each) => each.join())).size).toBe(all.length)
  expect(buddy(look("listen", { dark: false }), 0, 0).at(-1)?.fill).toBe("#14103a")
  expect(voice(0).at(-1)?.fill).toBe("#c9f13d")
})

const pose = (patch: Partial<CallState> = {}, stage: Stage = "listening") => poseOf(strip(patch, stage)!)

test("the pose follows what the strip shows, and muted only a reading moves it", () => {
  expect(pose()).toBe("listen")
  expect(pose({}, "speaking")).toBe("read")
  expect(pose({ muted: true }, "speaking")).toBe("read")
  expect(pose({}, "thinking")).toBe("work")
  expect(pose({ mode: "direct", mainActivity: "running a command" })).toBe("work")
  const draft = { id: "d", state: "speaking", text: "跑" } as const
  expect(pose({ mode: "direct", mainActivity: "running a command", draft })).toBe("listen")
  expect(pose({ muted: true })).toBe("rest")
  expect(pose({ mode: "direct", muted: true, draft: { ...draft, state: "holding" } })).toBe("rest")
  expect(pose({ noInput: "USB" })).toBe("rest")
})

test("the transcript sets earlier calls apart and labels tasks", () => {
  const turn = { kind: "user" as const, text: "hi", arrivals: [] as number[], final: true, at: 0 }
  const entries: Entry[] = [
    { ...turn, id: "1", past: true },
    { id: "2", kind: "notice", text: "Connected", tone: "info", at: 0 },
    { id: "3", kind: "task", taskID: "t", text: "Run tests", status: "failed", detail: "exit 1", at: 0 },
  ]
  const items = transcriptItems(entries, t)
  expect(items.map((item) => item.type)).toEqual(["divider", "user", "divider", "notice", "task"])
  expect(items[1].dim).toBe(true)
  expect(items[4]).toMatchObject({ statusLabel: "Failed", detail: "exit 1", dim: false })
  expect(transcriptItems([], t)).toEqual([])
})

test("a live strip has the menu leftmost, then the microphone, and hang up last", () => {
  expect(strip()?.actions).toEqual(["more", "mute", "hangUp"])
  expect(strip({ muted: true })?.actions).toEqual(["more", "mute", "hangUp"])
})

test("what waits or was left out stays left of the menu", () => {
  const waiting = { id: "d1", text: "跑测试。", state: "holding" as const, until: 1_000 }
  expect(strip({ mode: "direct", draft: waiting })?.actions).toEqual(["send", "discard", "more", "mute", "hangUp"])
  const leftOut = { id: "d2", text: "下午开会。", at: 100_000 }
  expect(strip({ mode: "direct", leftOut })?.actions).toEqual(["keep", "more", "mute", "hangUp"])
})

test("stop reading appears only while a direct call reads something", () => {
  const direct = { mode: "direct" } as const
  const can = { canStop: true }
  // Left of the microphone, so that the microphone and hang up keep their places.
  expect(strip(direct, "speaking", can)?.actions).toEqual(["more", "stop", "mute", "hangUp"])
  expect(strip({ ...direct, replaying: "m1" }, "listening", can)?.actions[1]).toBe("stop")
  expect(strip(direct, "listening", can)?.actions).not.toContain("stop")
  expect(strip({}, "speaking", can)?.actions).not.toContain("stop")
  expect(strip(direct, "speaking")?.actions).not.toContain("stop")
})

const reply = (messageId: string, text: string) => ({ role: "assistant", messageId, text })

const ids = (can: Parameters<typeof moreMenu>[0]) => moreMenu(can, t).map((item) => item.id)

test("the menu offers reading again only when there is something to read", () => {
  expect(ids({ again: false, direct: true, start: true })).toEqual(["voice", "transcript", "settings"])
  expect(ids({ again: true, direct: true, start: true })).toEqual(["again", "voice", "transcript", "settings"])
})

test("only a conversation can be started over, without its history", () => {
  expect(moreMenu({ again: false, direct: false, start: false }, t)[2]).toMatchObject({
    id: "restart",
    title: "Start the call over",
    enabled: false,
  })
})

test("the transcript offers a call without history only in a conversation", () => {
  expect(offersFresh({ mode: "conversation" })).toBe(true)
  expect(offersFresh({ mode: "direct" })).toBe(false)
  expect(offersFresh({})).toBe(false)
})

test("a new session's page says that speaking starts a session", () => {
  const call = { mode: "direct" } as const
  expect(strip(call, "listening", { sessionID: undefined, page: true })?.detail).toBe("Speaking starts a new session")
  expect(strip(call, "listening", { sessionID: undefined })?.detail).toBe("Open a session to speak to it")
})

test("words that could not get a session stay with the reason, to be sent again, muted or not", () => {
  const draft = { id: "one", state: "parked", text: "Run the tests.", reason: "failed", detail: "No model" } as const
  for (const muted of [false, true]) {
    const view = strip({ mode: "direct", muted, draft }, "listening", { sessionID: undefined, page: true })
    expect(view).toMatchObject({ title: "Couldn't start a new session", important: true })
    expect(view?.detail).toContain("No model")
    expect(view?.detail).toContain("Run the tests.")
    expect(view?.actions.slice(0, 2)).toEqual(["send", "discard"])
  }
})

test("a message that went to a session not on screen has its session named", () => {
  const call = { mode: "direct", sent: { sessionID: "b", at: 1_000 } } as const
  const line = (input: Partial<StripInput>) => strip(call, "listening", { sentTitle: "Docs", ...input })?.detail
  expect(line({ now: 2_000 })).toBe("Sent to “Docs”")
  expect(line({ now: 2_000, sessionID: undefined, page: true })).toBe("Sent to “Docs”")
  expect(line({ now: 2_000, sessionID: "b" })).not.toContain("Docs")
  expect(line({ now: 1_000 + SENT_MS })).not.toContain("Docs")
})

test("a direct call says where the words go at first, then who is on it", () => {
  const call = { mode: "direct", liveAt: 1_000, using: { engine: "Local", voice: "Aria" } } as const
  const line = (now: number, stage: Stage = "listening") => strip(call, stage, { now })?.detail
  expect(line(1_000)).toBe("What you say goes to this session")
  expect(line(1_000 + INTRO_MS)).toBe("Local · Aria")
  expect(line(1_000 + INTRO_MS, "speaking")).toBe("Speak to interrupt")
  expect(strip({ ...call, queued: 1 }, "listening", { now: 60_000 })?.detail).toBe("Local · Aria · 1 queued")
})

test("the answer to read again is the last one marked", () => {
  expect(lastMarked([reply("a", "🔊 done"), reply("b", "🔊 again"), reply("c", "no mark")])).toBe("b")
  expect(lastMarked([{ role: "user", messageId: "u", text: "🔊" }])).toBeUndefined()
})

test("a direct call names the voice that reads, not Grok", () => {
  const direct = { mode: "direct", voice: "luna" } as const
  expect(strip(direct, "speaking")?.title).toBe("Luna is reading")
  expect(strip({ ...direct, muted: true })?.detail).toBe("Luna can't hear you")
  expect(strip({ muted: true })?.detail).toBe("Grok can't hear you")
  const answer: Entry = { id: "1", kind: "assistant", text: "Done.", arrivals: [], final: true, at: 0 }
  expect(transcriptItems([answer], t, "Luna")[0]).toMatchObject({ speaker: "Luna" })
  expect(transcriptItems([answer], t)[0]).toMatchObject({ speaker: "Grok" })
})

test("left-out words pass by on the strip's one line, and keep their button in the transcript", () => {
  const left = { id: "draft_1", text: "中午吃什么？", at: 10_000 }
  const shown = strip({ mode: "direct", leftOut: left }, "listening", { now: left.at + 1 })
  expect(shown).toMatchObject({ detail: left.text, tone: "neutral", important: false })
  expect(shown?.actions[0]).toBe("keep")
  const after = strip({ mode: "direct", leftOut: left }, "listening", { now: left.at + LEFT_MS })
  expect(after?.actions).not.toContain("keep")

  const entry = {
    id: "n",
    kind: "notice",
    text: "…",
    tone: "info",
    at: 0,
    keep: { callID: "call", id: "draft_1" },
  } as const
  expect(transcriptItems([entry], t, undefined, "call")[0]).toMatchObject({ keep: "draft_1" })
  // Another call has its own names: it cannot send this.
  expect(transcriptItems([entry], t, undefined, "next")[0]).not.toHaveProperty("keep")
  expect(transcriptItems([entry], t)[0]).not.toHaveProperty("keep")
})

test("an entry's menu offers edit and remove", () => {
  expect(entryMenu({}, t).map((item) => item.id)).toEqual(["edit", "remove"])
  expect(entryMenu({ kept: true }, t).map((item) => item.id)).toEqual(["edit"])
})

test("the passage to read mixes Chinese and English for whoever speaks them so", () => {
  const mixed = passage("zh", "auto", false)
  expect(mixed).toContain("OpenCode")
  expect(mixed).toMatch(/\p{Script=Han}/u)
  expect(passage("en", "auto", true)).toBe(mixed)
  expect(passage("de", "zh", false)).toBe(mixed)
  expect(passage("zht", "auto", false)).not.toBe(mixed)
  expect(passage("en", "auto", false)).not.toMatch(/\p{Script=Han}/u)
  expect(passage("en", "en", true)).not.toMatch(/\p{Script=Han}/u)
  expect(passage("de", "auto", false)).toContain("Tests")
  expect(passage("de", "auto", false)).not.toBe(passage("en", "auto", false))
})

test("a voice that is read in can be read again, tried and removed", () => {
  expect(mineMenu(t).map((item) => item.id)).toEqual(["again", "try", "remove"])
})

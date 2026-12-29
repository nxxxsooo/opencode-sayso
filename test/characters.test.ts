import { describe, expect, test } from "bun:test"

import type { CallState, Stage } from "../gui/call/core"
import de from "../gui/locales/de.json"
import en from "../gui/locales/en.json"
import zh from "../gui/locales/zh.json"
import zht from "../gui/locales/zht.json"
import { PAIR_W, assistantPose, pair, type Talk } from "../gui/ui/buddy"
import { stripView, tipLines, type StripInput } from "../gui/ui/model"
import { callState } from "./support/terminal"
import { callStrip, every, type Shown } from "./support/views"

const draft = (state: "speaking" | "holding" | "muted" | "parked", text = "run the tests") => ({
  id: "d",
  state,
  text,
})
const reading = (text: string) => ({ id: "a", kind: "assistant" as const, text, arrivals: [], final: false, at: 0 })
const view = (patch: Partial<CallState> = {}, stage: Stage = "listening", input: Partial<StripInput> = {}) =>
  stripView({
    state: callState(patch),
    stage,
    sessionID: callState(patch).sessionID,
    sessionTitle: undefined,
    can: { ok: true },
    now: Date.now(),
    dismissed: false,
    characters: true,
    t: (key) => key,
    ...input,
  })!

const talk = (more: Partial<Talk> = {}): Talk => ({
  pose: "rest",
  talking: false,
  muted: false,
  dark: false,
  ...more,
})
const xs = (d: string) => (d.match(/-?[\d.]+/g) ?? []).map(Number).filter((_, index) => index % 2 === 0)
const poses = (patch: Partial<CallState>, stage: Stage = "listening") => {
  const shown = view(patch, stage)
  return [assistantPose(shown), shown.talking, shown.muted]
}
const halves = (more: Partial<Talk>, said = 0.9, heard = 0.9, frame = 0) => {
  const shapes = pair(talk(more), said, heard, frame)
  // Each starts with its bubble.
  const second = shapes.findIndex((shape, index) => index > 0 && shape.d.length > 200)
  return { it: shapes.slice(0, second), you: shapes.slice(second) }
}

describe("the two characters", () => {
  test("stand side by side, the user's mirrored, within their width", () => {
    const { it, you } = halves({})
    const box = PAIR_W / (28 / 32)
    const right = Math.max(...xs(it[0].d))
    expect(Math.min(...xs(you[0].d))).toBeGreaterThan(right)
    expect(Math.min(...xs(you[0].d))).toBeCloseTo(box - right, 1)
    expect(Math.max(...xs(you[0].d))).toBeLessThanOrEqual(box)
  })

  test.each([
    [false, "#4a1fd6", "#fff6ea"],
    [true, "#c9f13d", "#14103a"],
  ])("are orange and, for the user, a colour of the theme (dark %p)", (dark, body, face) => {
    const { it, you } = halves({ dark })
    expect(it[0].fill).toBe("#ff6a3d")
    expect(it[1].fill).toBe("#14103a")
    expect(you[0].fill).toBe(body as `#${string}`)
    expect(you[1].fill).toBe(face as `#${string}`)
  })

  test("move the mouth of whoever speaks, with their own level", () => {
    const still = halves({}, 0, 0)
    expect(halves({})).toEqual(still)
    const user = halves({ talking: true })
    expect(user.it).toEqual(still.it)
    expect(user.you).not.toEqual(halves({ talking: true }, 0.9, 0).you)
    const reply = halves({ pose: "read" })
    expect(reply.you).toEqual(still.you)
    expect(reply.it).not.toEqual(halves({ pose: "read" }, 0, 0.9).it)
  })

  test("close the user's eyes when muted, and leave the assistant as it is", () => {
    for (const pose of ["rest", "read", "work"] as const) {
      const muted = halves({ pose, muted: true })
      expect(muted.it).toEqual(halves({ pose }).it)
      // Two lines in place of eyes.
      expect(muted.you.filter((shape) => shape.stroke)).toHaveLength(2)
    }
  })

  test("have no waves beside them", () => {
    // A bubble, two eyes with their glints and a mouth of five bars, each.
    expect(pair(talk(), 0, 0, 0)).toHaveLength(20)
  })

  test("never blink together", () => {
    let blinks = [0, 0]
    for (let frame = 0; frame < 43 * 3; frame++) {
      const { it, you } = halves({}, 0, 0, frame)
      // With its eyes shut a character has no glints: two shapes fewer.
      const shut = [it, you].map((shapes) => shapes.length === 8)
      expect(shut).not.toEqual([true, true])
      blinks = blinks.map((count, index) => count + Number(shut[index]))
    }
    expect(blinks).toEqual([6, 6])
  })

  test("follow what the call is doing", () => {
    expect(poses({})).toEqual(["rest", false, false])
    expect(poses({ draft: draft("speaking", "") })).toEqual(["rest", true, false])
    expect(poses({ draft: draft("holding") })).toEqual(["rest", false, false])
    expect(poses({}, "speaking")).toEqual(["read", false, false])
    expect(poses({ draft: draft("speaking") }, "speaking")).toEqual(["rest", true, false])
    expect(poses({ mainActivity: "running a command" })).toEqual(["work", false, false])
    expect(poses({ mainActivity: "running a command", muted: true })).toEqual(["work", false, true])
    expect(poses({ muted: true, draft: draft("muted") })).toEqual(["rest", false, true])
  })
})

const buttons = (patch: Partial<CallState>, narrow = false) => {
  const strip = callStrip({ state: callState(patch), catalog: en, narrow })
  const nodes = every(strip.draw())
  strip.dispose()
  const button = (action: string) => nodes.find((node) => node.key === `opencode-sayso-${action}`)
  return { nodes, send: button("send"), discard: button("discard") }
}

const marks = (node: ReturnType<typeof buttons>["send"]) =>
  every(node)
    .filter((each) => each.type === "text")
    .map((each) => each.value)

const wordsLine = (patch: Partial<CallState>) =>
  every(buttons(patch, true).nodes.find((node) => node.key === "opencode-sayso-words"))
    .filter((node) => node.type === "frame")
    .map((node) => node.key)

const activity = (key: string, variables?: Record<string, string | number>) =>
  key === "ui.opencode" ? `OpenCode: ${variables!.activity}` : "running a command"

describe("what is done with the words", () => {
  test("is two icon buttons as large as the others, the one that sends raised off the strip", () => {
    const { nodes, send, discard } = buttons({ draft: draft("speaking") })
    for (const [node, icon, label] of [
      [send, "arrow-up", "Send now"],
      [discard, "outline-trash", "Discard"],
    ] as const) {
      expect(node).toMatchObject({ type: "frame", w: 32, h: 32, label, help: label })
      expect(every(node).find((each) => each.type === "icon")!.value).toBe(icon)
    }
    expect(nodes.find((node) => node.children.includes(send!))).toMatchObject({ shadow: "raised" })
    expect(nodes.find((node) => node.children.includes(discard!))!.shadow).toBeUndefined()
    expect(nodes.filter((node) => node.type === "button")).toEqual([])
    expect(marks(send)).toEqual([])
  })

  test("counts down on the send button, in place of the title", () => {
    const held = { ...draft("holding"), until: Date.now() + 4_500 }
    const { nodes, send } = buttons({ draft: held })
    expect(marks(send)).toEqual(["5"])
    expect(nodes.some((node) => node.value === en["ui.holding"])).toBe(false)
    expect(nodes.find((node) => node.role === "status")!.label).toBe(en["ui.holding"])
  })

  test("says that they are on their way where no time is known", () => {
    expect(marks(buttons({ draft: draft("holding") }).send)).toEqual(["…"])
  })

  test("joins the other buttons in a narrow window, unless a title is written there", () => {
    expect(wordsLine({ draft: draft("speaking") })).toEqual([])
    expect(wordsLine({ muted: true, draft: draft("muted") })).toEqual(["opencode-sayso-send", "opencode-sayso-discard"])
  })
})

describe("the work of the session", () => {
  test("is named without OpenCode beside the characters, and with it in the terminal", () => {
    const patch = { mainActivity: "running a command" }
    expect(view(patch, "listening", { t: activity }).detail).toBe("Running a command")
    expect(view(patch, "listening", { t: activity, characters: false }).detail).toBe("OpenCode: running a command")
  })
})

describe("a long tooltip", () => {
  test.each([
    ["English, between words", "add the toggle to the settings page and then run the whole test suite again"],
    ["Chinese, between characters", "帮我把设置页的深色模式开关加上，然后把整个测试跑一遍。".repeat(3)],
  ])("is broken into lines: %s", (_, text) => {
    const lines = tipLines(text).split("\n")
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(56)
    // Nothing is lost: only spaces at the breaks.
    expect(lines.join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""))
  })

  test("leaves a short text as it is", () => {
    expect(tipLines("run the tests")).toBe("run the tests")
  })
})

describe("the titles", () => {
  test.each([
    ["listening", {}, "listening"],
    ["hearing", { draft: draft("speaking") }, "listening"],
    ["reading", {}, "speaking"],
    ["muted", { muted: true }, "listening"],
  ] as const)("of %s are told by the characters", (_, patch, stage) => {
    expect(view(patch, stage).quiet).toBe(true)
  })

  test.each([
    ["ui.holding", { draft: draft("holding", "") }],
    ["ui.heldMuted", { muted: true, draft: draft("muted") }],
    ["ui.parked", { draft: draft("parked") }],
    ["ui.createFailed", { draft: { ...draft("parked"), reason: "failed" as const } }],
    ["ui.noInput", { noInput: "USB" }],
    ["ui.leftOut", { leftOut: { id: "l", text: "lunch?", at: Date.now() } }],
    ["ui.connecting", { phase: "connecting" }],
    ["ui.permission", { phase: "connecting", asking: "OpenCode" }],
    ["ui.reconnecting", { phase: "reconnecting" }],
    ["ui.finishingReading", { phase: "reading" }],
    ["ui.ending", { phase: "closing" }],
    ["failed", { phase: "error", error: "closed" }],
  ] as const)("%s stays written", (title, patch) => {
    const shown = view(patch)
    expect(shown.title).toBe(title)
    expect(shown.quiet).toBeFalsy()
  })

  test("that asks for the space bar stays written", () => {
    const shown = view({ muted: true }, "listening", { talkKey: true })
    expect(shown).toMatchObject({ title: "ui.pushWaiting" })
    expect(shown.quiet).toBe(false)
  })

  test("and the notes beside them are the terminal's as they were", () => {
    const terminal = view({}, "speaking", { characters: false })
    expect([terminal.quiet, terminal.detail]).toEqual([false, "ui.speakingDetail"])
  })

  test("leave nothing where there is nothing to read out, but that speech goes to xAI", () => {
    const using = { engine: "Local", voice: "Aria" }
    expect(view({ using }).detail).toBeUndefined()
    expect(view({ muted: true }).detail).toBeUndefined()
    expect(view({ using: { ...using, toXai: true } }).detail).toBe("ui.toXai")
  })

  test("leave the room to the passage being read", () => {
    expect(view({ entries: [reading("Done.\n\nAll tests pass.")] }, "speaking").detail).toBe("Done. All tests pass.")
    expect(view({ entries: [{ ...reading("Done."), final: true }] }, "speaking").detail).toBeUndefined()
  })
})

describe.each([
  ["en", en],
  ["zh", zh],
  ["zht", zht],
  ["de", de],
] as [string, Record<string, string>][])("the strip on screen in %s", (_, catalog) => {
  const drawn = (patch: Partial<CallState> = {}, more: Partial<Shown> = {}) => {
    const strip = callStrip({ state: callState(patch), catalog, ...more })
    const nodes = every(strip.draw())
    strip.dispose()
    return {
      written: nodes.filter((node) => node.type === "text").map((node) => node.value),
      status: nodes.find((node) => node.role === "status")!,
      canvas: nodes.find((node) => node.type === "canvas"),
    }
  }

  test("keeps a title that is not written as its label and the characters' tooltip", () => {
    const { written, status, canvas } = drawn()
    expect(written).toEqual([])
    expect(status.label).toBe(catalog["ui.listening"])
    expect(canvas).toMatchObject({ w: PAIR_W, label: catalog["ui.listening"], help: catalog["ui.listening"] })
  })

  test("keeps the newest of the user's words in sight, and all of them in the tooltip", () => {
    const text = "add the toggle, then\nrun the tests"
    for (const narrow of [false, true]) {
      const strip = callStrip({ state: callState({ draft: draft("speaking", text) }), catalog, narrow })
      const line = every(strip.draw()).find((node) => node.clip)!
      strip.dispose()
      expect(line).toMatchObject({ type: "row", justify: "end", minW: 0, help: "add the toggle, then run the tests" })
      expect(line.helpSide).toBe("top")
      // Shorter than the row, the box around the words fills it; longer, it sticks out at the start.
      expect(line.children[0]).toMatchObject({ grow: 1, shrink: false })
      expect(line.children[0]!.children[0]).toMatchObject({ noWrap: true, value: "add the toggle, then run the tests" })
      expect(line.children[0]!.children[0]!.truncate).toBeUndefined()
    }
  })

  test("cuts what is read at its end", () => {
    const strip = callStrip({ state: callState({ spokeAt: Date.now(), entries: [reading("Done.")] }), catalog })
    const nodes = every(strip.draw())
    strip.dispose()
    expect(nodes.find((node) => node.value === "Done.")).toMatchObject({ truncate: true })
    expect(nodes.some((node) => node.clip)).toBe(false)
  })

  test("writes a title the characters cannot tell, with no tooltip to repeat it", () => {
    const { written, canvas } = drawn({ muted: true, draft: draft("muted") })
    expect(written).toContain(catalog["ui.heldMuted"])
    expect(written).toContain("run the tests")
    expect(canvas!.help).toBeUndefined()
  })
})

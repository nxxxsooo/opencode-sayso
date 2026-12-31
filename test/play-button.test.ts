import { describe, expect, mock, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"

import root from "../package.json" with { type: "json" }

type Node = { kind: string; props: Record<string, unknown>; children: Node[] }
const node = (kind: string, props: Record<string, unknown>, children: Node[] = []) => ({ kind, props, children })
mock.module("@opencode/ui", () => ({
  default: {
    box: (props: Record<string, unknown>, children: Node[]) => node("box", props, children),
    row: (props: Record<string, unknown>, children: Node[]) => node("row", props, children),
    icon: (name: string, props: Record<string, unknown>) => node("icon", { name, ...props }),
    iconButton: (props: Record<string, unknown>) => node("iconButton", props),
  },
}))
// Not followed by the type check: the file is written against the desktop app's own types.
const source: string = "../gui/replay"
const { addReplay, GAPS } = (await import(source)) as {
  addReplay(ctx: never, input: Record<string, unknown>): unknown
  GAPS: readonly (readonly [string, unknown])[]
}

/** The desktop app, where this computer has one. */
const APP = "/Applications/OpenCode.app/Contents/Info.plist"

const turns = [
  { role: "user", messageId: "u1", text: "why is the sea salty" },
  { role: "assistant", messageId: "a1", text: "Rain." },
  { role: "user", messageId: "u2", text: "why is the sky blue" },
  { role: "assistant", messageId: "a2", text: "Scattering." },
]

/** The slot's drawing for one message, and the button and glyph in it. */
function drawn(messageId: string, playing?: string, version = "2.6.7", answer?: unknown, picked?: string, copied = "") {
  let render: ((view: unknown, props: unknown) => Node | null) | undefined
  const entries: Record<string, unknown>[] = []
  const menus: { anchorKey: string; items: Item[] }[] = []
  const toggled: unknown[][] = []
  const asked: unknown[][] = []
  let refused = 0
  let reads = 0
  const services: Record<string, unknown> = {
    I18n: { T: (key: string) => key, Locale: () => ({ id: "en" }), Changed: { Connect: () => ({ Disconnect() {} }) } },
    Timeline: { Turns: () => turns },
    App: { Version: version },
    System: { ClipboardTextAsync: async () => (reads++, copied) },
    Menu: {
      OpenAsync: async (spec: (typeof menus)[number]) => (menus.push(spec), picked ? idOf(spec.items, picked) : null),
    },
  }
  const replay = addReplay(
    {
      GetService: (name: string) => services[name],
      AddSlot: (spec: { render: typeof render }) => ((render = spec.render), { Withdraw() {} }),
      AddMenuItem: (spec: Record<string, unknown>) => (entries.push(spec), { Withdraw() {} }),
    } as never,
    {
      playing: () => playing,
      reading: () => undefined,
      control: () => {},
      local: () => true,
      toggle: (...args: unknown[]) => void toggled.push(args.slice(1)),
      passages: async (...args: unknown[]) => (asked.push(args), answer),
      notCopied: () => void refused++,
      onChange: () => () => {},
    },
  )
  const row = render!({ Handler: (run: unknown) => run }, { sessionId: "s", messageId, completed: true })!
  const button = row.children[0]
  return {
    row: row.props,
    button: button.props,
    glyph: button.children[0].props,
    entry: entries[0]!,
    entries,
    menus,
    toggled,
    asked,
    replay,
    refused: () => refused,
    reads: () => reads,
  }
}

type Item = { kind?: string; id?: string; title?: string; detail?: string; children?: Item[] }

/** The id of the entry at this path of titles, as "Play one section only/It is fine.". */
function idOf(items: Item[], path: string): string {
  const [first, ...rest] = path.split("/")
  const item = items.find((each) => each.title === first)!
  return rest.length ? idOf(item.children!, rest.join("/")) : item.id!
}

/** A menu's titles, a submenu as a list under its parent's. */
const shown = (items: Item[]): unknown[] =>
  items.map((item) =>
    item.kind === "separator" ? "-" : item.children ? [item.title, shown(item.children)] : item.title,
  )

const settle = () => new Promise((resolve) => setTimeout(resolve))

/** An answer of passages, each with sections of one stretch. */
const answered = (passages: string[][], holding = [0], next?: unknown) => ({
  turn: "a2",
  revision: "r1",
  passages: passages.map((titles) => ({ sections: titles.map((title, at) => ({ title, at, to: at })) })),
  holding,
  next,
})
const one = answered([["Scattering."]])
const short = answered([["Light scatters.", "Blue most of all."]], [0], { passage: 0, at: 1 })
const three = answered([["I'll check the file."], ["It is fine.", "Nothing to change."], ["Done."]], [1])
const at = (passage: number, from: number, to?: number) => ({
  from: { passage, at: from },
  ...(to === undefined ? {} : { to: { passage, at: to } }),
  revision: "r1",
})

/** The button under `a2` is pressed. */
async function pressed(answer: unknown, picked?: string, playing?: string) {
  const it = drawn("a2", playing, "2.7.0", answer, picked)
  ;(it.button.onPress as () => void)()
  await settle()
  return it
}

/** The entry of the message's menu is chosen on this step of the answer. */
async function clicked(answer: unknown, picked?: string, playing?: string) {
  const it = drawn("a2", playing, "2.7.0", answer, picked)
  ;(it.entry.run as (id: string, message: unknown) => void)("step", { sessionId: "s", messageId: "step" })
  await settle()
  return it
}

describe("an answer to choose from", () => {
  test("with one section is read at one press, without a menu", async () => {
    const { menus, toggled } = await pressed(one)
    expect([menus, toggled]).toEqual([[], [["a2"]]])
  })

  test("offers going on after the marked paragraph first, all of it, and each section", async () => {
    const { menus } = await pressed(short)
    expect(menus[0]!.anchorKey).toBe("opencode-sayso-replay-a2")
    expect(shown(menus[0]!.items)).toEqual([
      "ui.playAfter",
      "ui.playAll",
      "-",
      "Light scatters.",
      "Blue most of all.",
      "-",
      ["ui.playOnly", ["Light scatters.", "Blue most of all."]],
    ])
    expect((await pressed(short, "ui.playAfter")).toggled).toEqual([["a2", at(0, 1)]])
    expect((await pressed(short, "ui.playAll")).toggled).toEqual([["a2", undefined]])
    expect((await pressed(short, "Blue most of all.")).toggled).toEqual([["a2", at(0, 1)]])
    expect((await pressed(short, "ui.playOnly/Light scatters.")).toggled).toEqual([["a2", at(0, 0, 0)]])
    expect((await pressed(short)).toggled).toEqual([])
  })

  test("nests the sections of a passage under it", async () => {
    const { menus } = await pressed(three)
    expect(shown(menus[0]!.items)).toEqual([
      "ui.playAll",
      "-",
      "I'll check the file.",
      ["It is fine.", ["It is fine.", "Nothing to change."]],
      "Done.",
      "-",
      [
        "ui.playOnly",
        ["I'll check the file.", ["It is fine.", ["ui.playPart", "-", "It is fine.", "Nothing to change."]], "Done."],
      ],
    ])
    expect((await pressed(three, "Done.")).toggled).toEqual([["a2", at(2, 0)]])
    expect((await pressed(three, "ui.playOnly/It is fine./ui.playPart")).toggled).toEqual([["a2", at(1, 0, 1)]])
  })

  test("keeps a long menu short by grouping", async () => {
    const { menus } = await pressed(answered(Array.from({ length: 30 }, (_, index) => [`Step ${index}.`])))
    const items = menus[0]!.items
    expect(items.map((item) => [item.title, item.detail])).toEqual([
      ["ui.playAll", undefined],
      [undefined, undefined],
      ["Step 0.", "1–12"],
      ["Step 12.", "13–24"],
      ["Step 24.", "25–30"],
      [undefined, undefined],
      ["ui.playOnly", undefined],
    ])
    expect(items[2]!.children).toHaveLength(12)
  })

  test("is stopped by the button while it is read, with no menu", async () => {
    const { menus, toggled } = await pressed(three, undefined, "a2")
    expect([menus, toggled]).toEqual([[], [["a2"]]])
  })

  test("is read by the passage of the step whose menu was used, and stopped there too", async () => {
    const { menus, toggled } = await clicked(three)
    expect([menus, toggled]).toEqual([[], [["a2", at(1, 0, 1)]]])
    expect((await clicked(three, undefined, "a2")).toggled).toEqual([["a2"]])
  })
})

describe("reading what was copied", () => {
  const units = [
    { passage: 0, at: 0, message: "a2", source: "Light **scatters**." },
    { passage: 0, at: 1, message: "a2", source: "Blue most of all." },
  ]
  const answers = { passages: [], holding: [], answers: [{ turn: "a2", revision: "r1", units }] }

  async function chosen(entry: number, copied: string) {
    const it = drawn("a2", undefined, "2.7.0", answers, undefined, copied)
    expect(it.reads()).toBe(0)
    ;(it.entries[entry]!.run as (id: string, message: unknown) => void)("a2", { sessionId: "s", messageId: "a2" })
    await settle()
    return it
  }

  test("has two entries in the message's menu: from there on, and only that", async () => {
    const on = await chosen(1, "scatters.")
    expect(on.entries.map((entry) => entry.title)).toEqual(["ui.play", "ui.readCopied", "ui.readCopiedOnly"])
    expect(on.toggled).toEqual([["a2", at(0, 0)]])
    expect((await chosen(2, "Blue most")).toggled).toEqual([["a2", at(0, 1, 1)]])
  })

  test("says so of what is in no answer, and sends none of it", async () => {
    const it = await chosen(1, "hunter2-s3cret")
    expect([it.refused(), it.toggled]).toEqual([1, []])
    expect(JSON.stringify(it.asked)).not.toContain("hunter2")
  })

  test("asks the server nothing with an empty clipboard", async () => {
    const it = await chosen(1, "")
    expect([it.refused(), it.asked]).toEqual([1, []])
  })
})

describe("the play button under an answer", () => {
  test("is the size of the app's copy button and stands at the right end of its row", () => {
    const { row, button, glyph } = drawn("a2")
    expect(row).toMatchObject({ w: "full", justify: "end" })
    expect(button).toMatchObject({ w: 20, h: 20, ml: 0, role: "button", label: "ui.play" })
    expect(glyph).toMatchObject({ name: "speaker", size: 15, color: "icon-weak" })
  })

  test("is drawn up onto the app's row, which stands further off under the latest answer", () => {
    expect(drawn("a2").row.mt).toBe(-38)
    expect(drawn("a1").row.mt).toBe(-24)
  })

  test("is always there: in full under the latest answer, faint under an earlier one until the pointer is on it", () => {
    expect(drawn("a2").glyph.color).toBe("icon-weak")
    const { button, glyph } = drawn("a1")
    expect(button.revealOnHover).toBeUndefined()
    expect(button.hoverGroup).toBe(true)
    expect(glyph).toMatchObject({ color: "#80808080", hoverGroupColor: "icon-weak" })
  })

  test("keeps the last measured spacing on a newer version of the app", () => {
    for (const version of ["2.7.1", "2.10.0", "3.0.0"]) expect(drawn("a1", undefined, version).row.mt).toBe(-24)
  })

  test("is left where the slot is on a version older than any measured", () => {
    for (const id of ["a1", "a2"]) {
      const { row, button } = drawn(id, undefined, "2.6.6")
      expect([row.mt, row.justify, button.ml]).toEqual([undefined, undefined, -2])
    }
  })

  test("has the speaker on its entry in the message's menu, as the app's own entries have an icon", () => {
    expect(drawn("a2").entry).toMatchObject({ menu: "session.message", icon: "speaker" })
  })

  test("stays while its answer is being read, in the accent colour", () => {
    const { button, glyph } = drawn("a1", "a1")
    expect(button).toMatchObject({ label: "ui.stopPlay" })
    expect(glyph.color).toBe("accent")
  })
})

describe("the spacing has been measured", () => {
  const measured = GAPS.map(([version]) => version)

  test("on the version of OpenCode the plugin is built against", () => {
    expect(measured).toContain(root.devDependencies["@opencode/plugin"])
  })

  test.skipIf(!existsSync(APP))("on the version of the desktop app installed here", () => {
    const plist = readFileSync(APP, "utf8")
    expect(measured).toContain(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)</.exec(plist)![1]!)
  })
})

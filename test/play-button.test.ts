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
  addReplay(ctx: never, input: Record<string, unknown>): void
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
function drawn(messageId: string, playing?: string, version = "2.6.7", answer?: unknown, picked?: string) {
  let render: ((view: unknown, props: unknown) => Node | null) | undefined
  let entry: Record<string, unknown> = {}
  const services: Record<string, unknown> = {
    I18n: { T: (key: string) => key, Locale: () => ({ id: "en" }), Changed: { Connect: () => ({ Disconnect() {} }) } },
    Timeline: { Turns: () => turns },
    App: { Version: version },
    Menu: { OpenAsync: async (spec: unknown) => (menus.push(spec), picked ?? null) },
  }
  const menus: unknown[] = []
  const toggled: unknown[][] = []
  addReplay(
    {
      GetService: (name: string) => services[name],
      AddSlot: (spec: { render: typeof render }) => ((render = spec.render), { Withdraw() {} }),
      AddMenuItem: (spec: Record<string, unknown>) => ((entry = spec), { Withdraw() {} }),
    } as never,
    {
      playing: () => playing,
      local: () => true,
      toggle: (...args: unknown[]) => void toggled.push(args.slice(1)),
      passages: async () => answer,
      onChange: () => () => {},
    },
  )
  const row = render!({ Handler: (run: unknown) => run }, { sessionId: "s", messageId, completed: true })!
  const button = row.children[0]
  return { row: row.props, button: button.props, glyph: button.children[0].props, entry, menus, toggled }
}

const settle = () => new Promise((resolve) => setTimeout(resolve))
const one = { turn: "a2", passages: ["Scattering."], holding: [0] }
const three = { turn: "a2", passages: ["I'll check the file.", "It is fine.", "Done."], holding: [1] }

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

describe("an answer in passages", () => {
  test("of one is read as a whole, without a menu", async () => {
    const { menus, toggled } = await pressed(one)
    expect([menus, toggled]).toEqual([[], [["a2"]]])
  })

  test("of several offers all of it and each by its first words", async () => {
    const { menus, toggled } = await pressed(three, "2")
    expect(menus).toMatchObject([
      {
        anchorKey: "opencode-sayso-replay-a2",
        items: [
          { id: "all", title: "ui.playAll" },
          { kind: "separator" },
          { id: "0", title: "I'll check the file." },
          { id: "1", title: "It is fine." },
          { id: "2", title: "Done." },
        ],
      },
    ])
    expect(toggled).toEqual([["a2", 2]])
    expect((await pressed(three, "all")).toggled).toEqual([["a2", undefined]])
    expect((await pressed(three)).toggled).toEqual([])
  })

  test("is stopped by the button while it is read, with no menu", async () => {
    const { menus, toggled } = await pressed(three, undefined, "a2")
    expect([menus, toggled]).toEqual([[], [["a2"]]])
  })

  test("is read by the passage of the step whose menu was used, and stopped there too", async () => {
    const { menus, toggled } = await clicked(three)
    expect([menus, toggled]).toEqual([[], [["a2", 1]]])
    expect((await clicked(three, undefined, "a2")).toggled).toEqual([["a2"]])
  })

  test("is offered where the step's message holds more than one passage", async () => {
    const { menus, toggled } = await clicked({ ...three, holding: [0, 1] }, "0")
    expect(menus).toHaveLength(1)
    expect(toggled).toEqual([["a2", 0]])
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

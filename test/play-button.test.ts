import { describe, expect, mock, test } from "bun:test"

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
const { addReplay } = (await import(source)) as { addReplay(ctx: never, input: Record<string, unknown>): void }

const turns = [
  { role: "user", messageId: "u1", text: "why is the sea salty" },
  { role: "assistant", messageId: "a1", text: "Rain." },
  { role: "user", messageId: "u2", text: "why is the sky blue" },
  { role: "assistant", messageId: "a2", text: "Scattering." },
]

/** The slot's drawing for one message, and the button and glyph in it. */
function drawn(messageId: string, playing?: string, version = "2.6.7") {
  let render: ((view: unknown, props: unknown) => Node | null) | undefined
  let entry: Record<string, unknown> = {}
  const services: Record<string, unknown> = {
    I18n: { T: (key: string) => key, Locale: () => ({ id: "en" }), Changed: { Connect: () => ({ Disconnect() {} }) } },
    Timeline: { Turns: () => turns },
    App: { Version: version },
  }
  addReplay(
    {
      GetService: (name: string) => services[name],
      AddSlot: (spec: { render: typeof render }) => ((render = spec.render), { Withdraw() {} }),
      AddMenuItem: (spec: Record<string, unknown>) => ((entry = spec), { Withdraw() {} }),
    } as never,
    { playing: () => playing, local: () => true, toggle() {}, onChange: () => () => {} },
  )
  const row = render!({ Handler: (run: unknown) => run }, { sessionId: "s", messageId, completed: true })!
  const button = row.children[0]
  return { row: row.props, button: button.props, glyph: button.children[0].props, entry }
}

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

  test("is left where the slot is on a version of the app whose spacing has not been measured", () => {
    for (const id of ["a1", "a2"]) {
      const { row, button } = drawn(id, undefined, "2.7.0")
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

import { expect, mock, test } from "bun:test"

mock.module("@opencode/ui", () => ({ default: {} }))
// Not followed by the type check: the file is written against the desktop app's own types.
const source: string = "../gui/ui/page"
const { createPage } = (await import(source)) as {
  createPage(ctx: never, source: unknown): { contribute(): void }
}

test("the settings page is drawn anew when one of its text fields changes, focus included", () => {
  let render: ((view: unknown, props: unknown) => unknown) | undefined
  const editors: { version: number }[] = []
  const services: Record<string, unknown> = { I18n: { T: (key: string) => key, Locale: () => ({ id: "en" }) } }
  createPage(
    {
      GetService: (name: string) => services[name] ?? {},
      CreateSignal: () => ({ Fire() {}, Version: () => 0 }),
      CreateEditor: () => {
        const editor = { version: 0 }
        editors.push(editor)
        return { Changed: { Connect() {} }, Version: () => editor.version, SetText() {} }
      },
      AddSettingsPage: (page: { render: typeof render }) => (render = page.render),
    } as never,
    {
      now: () => 0,
      call: () => new Promise(() => {}),
      voice: { refresh: async () => {} },
      settings: () => ({}),
      setup: () => null,
      fallbacks: () => [],
      voices: () => [],
      polishedBy: () => "",
    },
  ).contribute()

  const version = () => {
    let drawn = ""
    render!({ Memo: (_: string, key: string) => (drawn = key) }, {})
    return drawn
  }
  for (const editor of editors) {
    const before = version()
    editor.version += 1
    expect(version()).not.toBe(before)
  }
})

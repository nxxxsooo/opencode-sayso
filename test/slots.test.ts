import { afterEach, expect, mock, test } from "bun:test"

import type { Renderable } from "@opentui/core"

import { terminal } from "./support/plugin"
import { screen } from "./support/terminal"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  // The plugin lets go of its views before the screen under them goes.
  await cleanups.pop()?.()
  await cleanups.pop()?.()
  mock.restore()
})

test.each([
  ["session.composer.top", { sessionID: "main" }],
  ["session.panel", { name: "sayso.transcript", sessionID: "main" }],
  ["sidebar.content", { sessionID: "main" }],
  ["prompt.footer.status", {}],
  ["home.footer.status", {}],
])("%s has a view again after the terminal has destroyed the last one", async (slot, input) => {
  const host = terminal()
  const setup = await screen(120, 30)
  cleanups.push(() => setup.renderer.destroy())
  const { ui, keymap, ...rest } = host.context as unknown as Record<string, object>
  const context = { ...rest, ...(setup.context as object), data: rest.data, ui, keymap }
  const plugin = await host.load(context)
  cleanups.push(plugin.dispose)
  const render = () => host.renders.get(slot)!(input) as Renderable

  const first = render()
  setup.renderer.root.add(first)
  await setup.renderOnce()
  first.destroyRecursively()

  const second = render()
  expect(second.isDestroyed).toBe(false)
  setup.renderer.root.add(second)
  await setup.renderOnce()
  expect(second.parent).toBe(setup.renderer.root)
})

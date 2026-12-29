/** A terminal to run the plugin in: its host, the server's RPC and the audio helper, all stood in for. */
import { jest, spyOn } from "bun:test"

import * as core from "@opentui/core"

import type { MicrophoneAccess } from "../../gui/call/helper"
import * as helpers from "../../src/tui/helper"
import { terminalPlugin } from "../../src/tui/plugin"

export function deferred<T = void>() {
  return Promise.withResolvers<T>()
}

const editor = () => ({ isDestroyed: false })

function runCommand(commands: { id: string; run: () => unknown }[], id: string) {
  const command = commands.find((each) => each.id === id)
  if (!command) throw new Error(`No command ${id}`)
  return command.run() as Promise<void>
}

export function terminal(options: { home?: boolean; plugin?: Record<string, unknown> } = {}) {
  const location = { directory: "/project" }
  const call = {
    callID: "call",
    url: "ws://127.0.0.1:1/",
    token: "one-time",
    voice: "claudia",
    model: "grok-voice-latest",
    call: 1,
  }
  const events: Record<string, (event: { data: Record<string, unknown> }) => void> = {}
  const rpc = {
    events: {
      on: (name: string, handler: (event: { data: Record<string, unknown> }) => void) => {
        events[name] = handler
        return () => {}
      },
    },
    start: jest.fn(async (_input: unknown, _where: unknown) => call),
    stop: jest.fn(async () => ({ stopped: true })),
    alive: jest.fn(async () => ({ active: true })),
    screen: jest.fn(async () => {}),
    mute: jest.fn(async () => {}),
    draft: jest.fn(async () => {}),
  }
  const session = { create: jest.fn(async () => ({ id: "created" })), switchModel: jest.fn(async () => {}) }
  const helper = {
    access: jest.fn(async (): Promise<MicrophoneAccess> => ({ microphone: "allowed", app: "Terminal" })),
    start: jest.fn(async () => {}),
    connect: jest.fn(async () => {}),
    close: jest.fn(async () => {}),
    kill: jest.fn(),
    mute: jest.fn(),
    deafen: jest.fn(),
  }
  const find = spyOn(helpers, "findHelper").mockReturnValue("helper")
  const constructors = helpers as unknown as { HelperProcess: (binary: string) => helpers.HelperProcess }
  const spawn = spyOn(constructors, "HelperProcess").mockImplementation(function () {
    return { ...helper } as unknown as helpers.HelperProcess
  })

  let route: { type: string; sessionID?: string } = options.home
    ? { type: "home" }
    : { type: "session", sessionID: "main" }
  const renderer = { terminalWidth: 200, currentFocusedEditor: editor(), focusRenderable: jest.fn() }
  const navigate = jest.fn((next: typeof route) => {
    route = next
    renderer.currentFocusedEditor = editor()
  })
  let panelName: string | undefined
  const panel = {
    current: () => (panelName ? { name: panelName } : undefined),
    open: jest.fn((name: string) => ((panelName = name), true)),
    close: jest.fn(() => void (panelName = undefined)),
  }
  const toast = jest.fn()
  const select = jest.fn(async (): Promise<string | undefined> => undefined)
  const commands: { id: string; run: () => unknown }[] = []
  const slots: string[] = []
  const renders = new Map<string, (input: object) => unknown>()
  const model = { providerID: "openai", id: "reasoner", variant: "high" }
  const selected = jest.fn((): object | undefined => ({ providerID: "openai", modelID: "reasoner", variant: "high" }))
  const context = {
    options: options.plugin ?? {},
    location: undefined,
    themeMode: "dark",
    data: { session: { get: () => ({ location }) }, location: { default: () => location } },
    renderer,
    keymap: {
      shortcuts: () => [],
      layer: (read: () => { commands: typeof commands }) => commands.push(...read().commands),
    },
    ui: {
      model: { current: selected },
      router: { current: () => route, navigate },
      panel,
      toast: { show: toast },
      dialog: { select },
      slot: (slot: { append?: string; prepend?: string; render: (input: object) => unknown }) => {
        const name = (slot.append ?? slot.prepend)!
        slots.push(name)
        renders.set(name, slot.render)
        if (name === "app") slot.render({})
        return () => {}
      },
    },
    client: { session, rpc: () => rpc },
  }

  /** `shown` is a context with a screen to draw on. */
  const load = async (shown: object = context) => {
    const cleanup = await terminalPlugin(core).setup(shown as never)
    if (typeof cleanup !== "function") throw new Error("The plugin gave no cleanup")
    return { run: (id: string) => runCommand(commands, id), dispose: cleanup }
  }

  return {
    context: context as never,
    location,
    call,
    events,
    rpc,
    session,
    helper,
    find,
    spawn,
    renderer,
    navigate,
    panel,
    toast,
    select,
    slots,
    renders,
    model,
    selected,
    load,
    go: (next: typeof route) => void (route = next),
  }
}

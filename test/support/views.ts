/** The desktop call strip as the app would be handed it, with the app stood in for. */
import { mock } from "bun:test"

import type { CallState } from "../../gui/call/core"
import { stageOf } from "../../gui/call/core"
import { fill } from "../../gui/call/messages"

/** A node of the strip: what was asked of the host, and what is in it. */
export interface Node {
  type: string
  [prop: string]: any
  children: (Node | null)[]
}

mock.module("@opencode/ui", () => ({
  default: new Proxy(
    {},
    {
      get: (_, type: string) =>
        type === "icon" || type === "text"
          ? (value: string, props: object = {}) => ({ type, value, ...props, children: [] })
          : (props: object, children: Node[] = []) => ({ type, ...props, children }),
    },
  ),
}))

// Not a literal: the window half is typed by the app's own declarations. The query makes it a
// module of its own, which another test's stand-in for the views does not replace.
const source: string = "../../gui/ui/index?strip"
const { createViews } = await import(source)

export function every(node: Node | null | undefined): Node[] {
  return node ? [node, ...node.children.flatMap(every)] : []
}

export interface Shown {
  state: CallState
  catalog: Record<string, string>
  dark?: boolean
  narrow?: boolean
  reducedMotion?: boolean
}

const addPopover = () => ({ Invalidate: () => {}, Withdraw: () => {} })

export function callStrip(shown: Shown) {
  const { state, catalog } = shown
  const waiting: (() => void)[] = []
  let loop: (() => Promise<void>) | undefined
  Object.assign(globalThis, {
    task: {
      defer: (run: () => Promise<void>) => (loop = run),
      wait: () => new Promise<void>((resolve) => waiting.push(resolve)),
      spawn: () => {},
    },
  })
  const signal = { Version: () => 0, Fire: () => {} }
  const nothing = { Disconnect: () => {} }
  const services: Record<string, unknown> = {
    I18n: {
      T: (key: string, variables?: Record<string, string>) => fill(catalog[key] ?? key, variables),
      Changed: { Connect: () => nothing },
    },
    Layout: { Narrow: () => !!shown.narrow, Focus: () => {} },
    Timeline: { Turns: () => [] },
  }
  const views = createViews(
    { CreateSignal: () => signal, AddPopover: addPopover, GetService: (name: string) => services[name] ?? {} },
    {
      state: () => state,
      stage: () => stageOf(state, Date.now()),
      currentSession: () => state.sessionID,
      sessionTitle: () => "Session",
      remote: () => false,
      canCall: () => ({ ok: true }),
      settings: () => ({}) as never,
      switchable: () => false,
      switched: () => false,
      setup: () => null,
      voices: () => [],
      talk: () => false,
      onChange: () => () => {},
    } as never,
    { stopReading: () => {} } as never,
  )
  const view = {
    dark: !!shown.dark,
    reducedMotion: !!shown.reducedMotion,
    Memo: (_key: string, _deps: string, make: () => unknown) => make(),
    Handler: (run: unknown) => run,
  }
  const draw = () => views.strip(view as never, { sessionId: state.sessionID }) as unknown as Node
  return {
    draw,
    /** One frame of the loop that moves the characters. */
    async step() {
      const run = loop
      loop = undefined
      if (run) void run()
      else waiting.shift()?.()
      await Promise.resolve()
      return draw()
    },
    dispose() {
      views.dispose()
      for (const resolve of waiting.splice(0)) resolve()
    },
  }
}

/** The window's way from a meeting back to a call, with the app and the views stood in for. */
import { expect, mock, test } from "bun:test"

// Not a literal: the window half is typed by the app's own declarations.
const source: string = "../gui/init"
const toasts: string[] = []
const methods: [string, string | undefined][] = []
let switchToCall: (() => void) | undefined

// The server half's part of the module is kept, for the tests that run after this one.
const Plugin = await import("../node_modules/@opencode/plugin/dist/promise/plugin.js")
mock.module("@opencode/plugin", () => ({ Plugin, default: { defineWindow: (run: unknown) => run } }))
mock.module("@opencode/ui", () => ({ default: anything() }))
mock.module("../gui/ui/index", () => ({ createViews: () => anything() }))
mock.module("../gui/ui/meeting", () => ({
  createMeetingViews: (_ctx: unknown, _meetings: unknown, actions: { switchToCall(): void }) => {
    switchToCall = actions.switchToCall
    return anything()
  },
}))

/** Answers to whatever is asked of it with nothing. */
function anything(known: Record<string, unknown> = {}): any {
  return new Proxy(function () {}, {
    get: (_, key: string) => (key in known ? known[key] : key === "then" ? undefined : (known[key] = anything())),
    apply: () => anything(),
  })
}

const meeting = { sessionID: "ses_a", directory: "/project", title: "", phase: "listening", startedAt: 0 }

test.each([
  ["Settings or Home", undefined],
  ["a remote session", { id: "ses_r", serverId: "far", directory: "/far" }],
])("switches to a call with %s on screen", async (_, routed) => {
  toasts.length = 0
  methods.length = 0
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- replaced below
  let event: (event: unknown) => void = () => {}
  const services: Record<string, unknown> = {
    Server: anything({
      RpcAsync: async (_id: string, method: string, _input: unknown, options: { directory?: string }) => {
        methods.push([method, options.directory])
        if (method === "meetingEnd") event({ type: "rpc.sayso.meeting", data: { ...meeting, phase: "done" } })
        const output = method === "meetings" ? { meetings: [meeting] } : {}
        return { ok: true, status: 200, json: { output } }
      },
      OnEvent: () => ({
        Connect(listener: (event: unknown) => void) {
          const before = event
          event = (each) => (before(each), listener(each))
          return { Disconnect() {} }
        },
      }),
    }),
    Servers: anything({ List: () => [] }),
    Sessions: anything({ Routed: () => routed, Get: () => undefined }),
    Tabs: anything({ List: () => [{ active: true, kind: "session", server: "local", directory: "/project" }] }),
    Toast: anything({ Show: (toast: { description: string }) => toasts.push(toast.description) }),
    Store: anything({ Value: (_key: string, initial: unknown) => anything({ Get: () => initial }) }),
    I18n: anything({ Has: () => false, T: (key: string) => key, Locale: () => ({ id: "en" }) }),
    App: anything({ Version: "2.7.0", Arg: () => undefined, Route: () => ({ kind: "home" }) }),
    Composer: anything({ Delivery: () => "steer", Agent: () => undefined, Model: () => undefined }),
  }
  const made: Record<string, unknown> = {}
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- replaced below
  let dispose = () => {}
  const ctx = anything({
    GetService: (name: string) => (made[name] ??= services[name] ?? anything()),
    Disposing: anything({ Connect: (run: () => void) => (dispose = run) }),
  })
  const run = (await import(source)).default as (ctx: unknown) => void
  run(ctx)
  await Bun.sleep(20)
  switchToCall!()
  await Bun.sleep(50)
  dispose()
  // The call is being made in the meeting's project.
  expect(methods.filter(([method]) => method === "status" || method === "start").map(([, at]) => at)).toContain(
    "/project",
  )
  expect(toasts.join()).not.toMatch(/session/i)
})

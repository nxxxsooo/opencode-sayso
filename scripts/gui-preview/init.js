/**
 * Mock preview of the desktop views: canned call states, no server, helper or microphone.
 * `run.ts` puts this beside copies of gui/ui, gui/call and gui/locales and picks the state
 * through `scenario.json` in the plugin's data folder.
 */
// oxlint-disable no-await-in-loop -- the command loop reads one file after another
const plugin = require("@opencode/plugin").default || require("@opencode/plugin")
const { createViews } = require("./ui/index")
const { stageOf } = require("./call/core")
const { DEFAULTS } = require("./settings")
const { fill, MESSAGES } = require("./call/messages")

function blank() {
  return {
    phase: "idle",
    muted: false,
    startedAt: 0,
    liveAt: 0,
    inputLevel: 0,
    micLevel: 0,
    speakerLevel: 0,
    queued: 0,
    entries: [],
    revision: 0,
  }
}

const turn = (id, kind, text, past) => ({ id, kind, text, arrivals: [], final: true, at: 0, past })

module.exports = plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions")
  const Tabs = ctx.GetService("Tabs")
  const Layout = ctx.GetService("Layout")
  const App = ctx.GetService("App")
  const I18n = ctx.GetService("I18n")

  const listeners = new Set()
  const changed = () => listeners.forEach((listener) => listener())
  const message = (key, variables) => (I18n.Has(key) ? I18n.T(key, variables) : fill(MESSAGES[key], variables))

  let name = "idle"
  let shown = blank()
  let settings = { ...DEFAULTS }

  function transcript() {
    return [
      turn("1", "user", "昨天那个 README 改完了吗？", true),
      turn("2", "assistant", "改完了，已经提交。", true),
      { id: "3", kind: "notice", text: message("connected"), tone: "info", at: 0 },
      turn("4", "user", "帮我给重连的退避逻辑加一个测试。"),
      turn("5", "assistant", "好的，我交给 OpenCode 去做。"),
      { id: "6", kind: "task", taskID: "a", text: "为退避重置添加测试", status: "done", at: 0 },
      {
        id: "7",
        kind: "task",
        taskID: "b",
        text: "运行 src/net 的全部测试",
        status: "failed",
        detail: "1 test failed",
        at: 0,
      },
      turn("8", "assistant", "测试写好了，但整组测试里有一个没通过。要我让它继续修吗？"),
      turn("9", "user", "修吧，顺便看一下看门狗的超时时间是不是太短了，二十五秒在弱网下可能会误判。"),
      { id: "10", kind: "task", taskID: "c", text: "修复失败的测试并检查看门狗超时", status: "running", at: 0 },
      { id: "11", kind: "task", taskID: "d", text: "更新 CHANGELOG", status: "queued", at: 0 },
    ]
  }

  /** The first session is on screen; `elsewhere` puts the call in the second. */
  function build(scenario) {
    const sessions = Sessions.List()
    const base = {
      ...blank(),
      sessionID: sessions[0] && sessions[0].id,
      phase: "live",
      startedAt: 1,
      liveAt: 2,
      entries: transcript(),
    }
    const connecting = { phase: "connecting", liveAt: 0, entries: [] }
    const states = {
      idle: blank(),
      unavailable: blank(),
      empty: blank(),
      connecting: { ...base, ...connecting },
      asking: { ...base, ...connecting, asking: "OpenCode" },
      listening: { ...base, inputLevel: 0.3 },
      thinking: { ...base, voiceActivity: "handing work to OpenCode" },
      speaking: { ...base, speakerLevel: 0.6, mainActivity: "running a command", queued: 1 },
      muted: { ...base, muted: true, mainActivity: "editing code" },
      noinput: { ...base, noInput: "USB Microphone" },
      reconnecting: { ...base, phase: "connecting", reconnecting: true },
      error: {
        ...base,
        phase: "error",
        error: message("failureDropped", { detail: "closed (1006)" }),
      },
      elsewhere: { ...base, sessionID: sessions[1] && sessions[1].id, inputLevel: 0.2 },
    }
    return { ...(states[scenario] || states.listening), revision: shown.revision + 1 }
  }

  function apply(scenario) {
    name = scenario
    shown = build(scenario)
    changed()
  }

  const patch = (next) => {
    shown = { ...shown, ...next, revision: shown.revision + 1 }
    changed()
  }

  const views = createViews(
    ctx,
    {
      state: () => shown,
      stage: () => stageOf(shown),
      sessionTitle: (id) => Sessions.Get(id, "local")?.title,
      currentSession: () => Sessions.Routed()?.id,
      canCall: () =>
        name === "unavailable"
          ? {
              ok: false,
              reason: message("notSignedIn"),
            }
          : { ok: true },
      settings: () => settings,
      onChange(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    {
      toggle: () => apply("connecting"),
      hangUp: () => apply("idle"),
      toggleMute: () => patch({ muted: !shown.muted }),
      openTranscript: () => Layout.TogglePanel("transcript"),
      goToCall: () => Tabs.Open({ server: "local", sessionId: shown.sessionID, focus: true }),
      startFresh: () => apply("connecting"),
      onSettings: (next) => (settings = next),
    },
  )

  // As gui/init.ts does: the app draws the composer's toolbar once, so the button is added again.
  const addButton = () =>
    ctx.AddSlot({ id: "call", at: "composer.toolbar", render: (view, props) => views.button(view, props) })
  let button = addButton()
  listeners.add(() => {
    button.Withdraw()
    button = addButton()
  })
  ctx.AddSlot({ id: "strip", at: "composer.before", render: (view, props) => views.strip(view, props) })
  ctx.AddPanel({
    id: "transcript",
    title: message("panelTitle"),
    icon: "outline-wave-audio",
    launcher: false,
    transient: true,
    mobile: { title: message("panelTitle"), order: 50, kind: "tab" },
    render: (view, props) => views.transcript(view, props),
  })
  ctx.Disposing.Connect(() => views.dispose())

  // run.ts writes `{ "seq", "scenario", "open" }` and this follows it.
  let seen = -1
  task.spawn(async () => {
    await App.WriteDataFileAsync("ready", "1")
    for (;;) {
      const raw = await App.ReadDataFileAsync("scenario.json").catch(() => null)
      if (raw) {
        const command = JSON.parse(raw)
        if (command.seq !== seen) {
          seen = command.seq
          if (command.open === "session") Tabs.Open({ server: "local", sessionId: Sessions.List()[0].id })
          if (command.open === "settings") ctx.GetService("Commands").Run("settings")
          if (command.open === "panel") Layout.OpenPanel("transcript")
          if (command.open === "close-panel") Layout.ClosePanel("transcript")
          if (command.scenario) apply(command.scenario)
        }
      }
      await task.wait(0.15)
    }
  })
})

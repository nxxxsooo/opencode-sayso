/**
 * Mock preview of the desktop views: canned call states, no server, helper or microphone.
 * `run.ts` puts this beside copies of gui/ui, gui/call and gui/locales and picks the state
 * through `scenario.json` in the plugin's data folder.
 */
// oxlint-disable no-await-in-loop -- the command loop reads one file after another
const plugin = require("@opencode/plugin").default || require("@opencode/plugin")
const { createViews } = require("./ui/index")
const { addReplay } = require("./replay")
const { stageOf } = require("./call/core")
const { DEFAULTS } = require("./settings")
const { fill, MESSAGES } = require("./call/messages")

function blank() {
  return {
    phase: "idle",
    startedAt: 0,
    liveAt: 0,
    muted: false,
    levels: { input: 0, sent: 0, speaker: 0 },
    entries: [],
    revision: 0,
  }
}

const turn = (id, kind, text) => ({ id, kind, text, arrivals: [], final: true, at: 0 })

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
      { id: "3", kind: "notice", text: message("connectedDirect"), tone: "info", at: 0 },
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
      { id: "10", kind: "task", taskID: "c", text: "修复失败的测试并检查看门狗超时", status: "running", at: 0 },
      { id: "11", kind: "task", taskID: "d", text: "更新 CHANGELOG", status: "queued", at: 0 },
    ]
  }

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
      listening: { ...base, levels: { input: 0.3, sent: 0, speaker: 0 } },
      speaking: { ...base, levels: { input: 0, sent: 0, speaker: 0.6 }, mainActivity: "running a command" },
      muted: { ...base, muted: true, mainActivity: "editing code" },
      noinput: { ...base, noInput: "USB Microphone" },
      reconnecting: { ...base, phase: "reconnecting" },
      "reading-aloud": {
        ...base,
        levels: { input: 0, sent: 0, speaker: 0.6 },
        replaying: "read",
        controls: { readID: "r", paused: false },
      },
      "reading-paused": { ...base, replaying: "read", controls: { readID: "r", paused: true } },
      "play-reading": blank(),
      "play-paused": blank(),
      error: {
        ...base,
        phase: "error",
        error: message("failureDropped", { detail: "closed (1006)" }),
      },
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
      remote: () => false,
      meeting: () => false,
      switchable: () => false,
      switched: () => false,
      polishedBy: () => "",
      setup: () => null,
      voices: () => [],
      talk: () => false,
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
      stopReading: () => {},
      control: () => patch({ controls: { readID: "r", paused: !shown.controls?.paused } }),
      onSettings: (next) => (settings = next),
    },
  )

  // As gui/init.ts does: the app draws the composer's toolbar once, so the button is added again.
  const addButton = () =>
    views.buttonShown() &&
    ctx.AddSlot({ id: "call", at: "composer.toolbar", render: (view, props) => views.button(view, props) })
  let button = addButton()
  listeners.add(() => {
    button?.Withdraw?.()
    button = addButton()
  })
  // The play row, as it is with no call on and the latest answer being read, or paused.
  const latest = () => {
    const sessionID = Sessions.Routed()?.id
    return sessionID && ctx.GetService("Timeline").Turns(sessionID).at(-1)?.messageId
  }
  const reading = () => (name.startsWith("play-") ? { messageID: latest(), paused: name === "play-paused" } : undefined)
  const replay = addReplay(ctx, {
    playing: () => reading()?.messageID,
    reading,
    control: () => {},
    local: () => true,
    toggle: () => {},
    passages: async () => undefined,
    notCopied: () => {},
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  ctx.Disposing.Connect(() => replay.dispose())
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

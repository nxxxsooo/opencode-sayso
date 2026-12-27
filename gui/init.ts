import plugin from "@opencode/plugin"

import { CallCore, stageOf, type Location, type Setup, onLocal, type Fallback } from "./call/core"
import { describeError } from "./call/core"
import { Enrol, guard, onPage, type VoiceAnswer } from "./call/enrol"
import { spaceTalks } from "./call/mickey"
import { Player } from "./call/player"
import { demoPage, demoVoices, demoSetup, demoState } from "./demo"
import { LOCAL, callable, createHost } from "./host"
import { localCards } from "./page"
import { Promotions } from "./promoted"
import { addReplay } from "./replay"
import { RESTARTS, callPatch, callSettings, engineStart, isVoiceID, settingsStore, firstEngine } from "./settings"
import type { Settings, SettingsKey } from "./settings"
import { createViews } from "./ui/index"
import { grokCards, type VoiceCard } from "./ui/model"
import { SETTINGS_PAGE, createPage } from "./ui/page"
import { TONES, VOICES, voiceName } from "./voices"

const PANEL = "transcript"
/** The strip is drawn by then, and can take the keyboard. */
const ARM_AFTER = 150

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Sessions = ctx.GetService("Sessions")
  const Process = ctx.GetService("Process")
  const Store = ctx.GetService("Store")
  const I18n = ctx.GetService("I18n")
  const Toast = ctx.GetService("Toast")
  const Tabs = ctx.GetService("Tabs")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const App = ctx.GetService("App")
  const Composer = ctx.GetService("Composer")

  /** The new session's page on screen, with what is chosen there: it has no session to route. */
  const newPage = () => {
    if (Sessions.Routed()) return undefined
    const tab = Tabs.List().find((each) => each.active && each.kind === "draft")
    if (!tab) return undefined
    const agent = Composer.Agent()
    const model = Composer.Model()
    return {
      id: tab.id,
      server: tab.server,
      directory: tab.directory,
      ...(agent ? { agent } : {}),
      ...(model
        ? {
            model: {
              providerID: model.providerId,
              id: model.modelId,
              ...(model.variant ? { variant: model.variant } : {}),
            },
          }
        : {}),
    }
  }

  const saved = Store.Value<Partial<Settings> | null>("settings", null)
  const settings = settingsStore(saved)
  // Developer overrides for headless testing, as in the terminal: `--opencode-sayso-input` is a
  // WAV file to use as the microphone, `--opencode-sayso-output` is "none" or a WAV file to record
  // the speaker to.
  const inputFile = App.Arg("opencode-sayso-input")
  const output = App.Arg("opencode-sayso-output")

  // Whose model polishes, as the server last said: "none", or "" before it has.
  const polisher = Store.Value<string>("polisher", "")
  // What the server last said of the engines and the voice, kept for the settings before the next call.
  const setup = Store.Value<Setup | null>("setup", null)
  const desk = createHost({
    setup(said) {
      setup.Set(said ?? null)
      changed()
    },
    polisher(family) {
      polisher.Set(family ?? "none")
      changed()
    },
    rpc: (method, input, directory, timeout) =>
      Server.RpcAsync("sayso", method, input, { server: LOCAL, directory, timeout }),
    events(prefix, listener) {
      const connection = Server.OnEvent(prefix, { server: LOCAL }).Connect((event) => listener(event.type, event.data))
      return () => connection.Disconnect()
    },
    spawn(program) {
      const handle = Process.Spawn({ program, keepStdin: true, env: { RUST_BACKTRACE: "0" } })
      return {
        write: (text) => handle.Write(text),
        kill: () => handle.Kill(),
        onOutput: (listener) => void handle.Output.Connect(listener),
        onExit: (listener) => void handle.Exited.Connect(listener),
      }
    },
    translate: (key, variables) => (I18n.Has(key) ? I18n.T(key, variables) : undefined),
    // A direct call's strip is above every composer.
    watching: () =>
      core.state.mode === "direct"
        ? !!(Sessions.Routed() ?? newPage())
        : core.state.sessionID === Sessions.Routed()?.id,
    // The page turns into the session: it is left open only when something was typed or attached there.
    opened(sessionID, page) {
      const here = newPage()?.id === page
      const empty = here && Composer.IsEmpty()
      Tabs.Open({ server: LOCAL, sessionId: sessionID, focus: here })
      if (empty) Tabs.Close(page)
    },
    toast(message, kind) {
      Toast.Show({
        title: desk.text("name"),
        description: message,
        variant: kind === "ended" ? "default" : "error",
        duration: kind === "ended" ? 4 : 8,
      })
    },
    audio: {
      input: inputFile ? { file: inputFile } : undefined,
      output: output ? (output === "none" ? "none" : { file: output }) : undefined,
      // Other apps' audio is turned down during a call and restored afterwards.
      duck: !inputFile && !output,
    },
    timers: {
      now: () => Date.now(),
      after(ms, run) {
        const timer = setTimeout(run, ms)
        return () => clearTimeout(timer)
      },
      every(ms, run) {
        const timer = setInterval(run, ms)
        return () => clearInterval(timer)
      },
    },
  })
  desk.host.speed = () => settings.get().speed
  desk.host.engine = () => firstEngine(settings.get(), shownSetup())?.id
  desk.host.autoGain = () => settings.get().autoGain
  desk.host.pushToTalk = () => settings.get().pushToTalk
  const core = new CallCore(desk.host)
  const player = new Player(
    desk.host,
    core,
    (location) => desk.prepareReading(location),
    (message) => complain(message),
  )
  // `--opencode-sayso-demo <state>` shows a canned call, for looking at the interface without one.
  const demo = demoState(
    App.Arg("opencode-sayso-demo"),
    () => Sessions.Routed()?.id,
    desk.text,
    I18n.T("page.name.local"),
  )
  const state = () => (demo ? demo() : core.state)
  const shownSetup = () => demoSetup(App.Arg("opencode-sayso-demo"), I18n.T("page.name.local")) ?? setup.Get()
  const cannedVoices = demoVoices(App.Arg("opencode-sayso-demo"), (key, variables) => I18n.T(key, variables))
  const t = (key: string, variables?: Record<string, string | number>) => I18n.T(key, variables)
  /** The engine a call is on, or would be. */
  const shownEngine = () => {
    const current = state()
    if (["live", "connecting"].includes(current.phase) && current.engine) return onLocal(current) ? "local" : "grok"
    return firstEngine(settings.get(), shownSetup())?.kind ?? "grok"
  }
  /** Its voices. */
  const shownVoices = (): VoiceCard[] => {
    if (cannedVoices) return cannedVoices.cards()
    if (shownEngine() === "grok") return grokCards(state().voice ?? shownSetup()?.voice ?? VOICES[0], t)
    const data = page.model.data
    const { phase, using } = state()
    return data ? localCards(data, t, player.previewing, phase === "live" ? using?.loadingID : undefined) : []
  }
  /** Where the app's own server is to be asked from: the session on screen's, when there is one. */
  const here = (): Location | undefined => {
    const session = Sessions.Routed()
    if (session) return session.serverId === LOCAL ? { directory: session.directory } : undefined
    const page = newPage()
    return page && page.server === LOCAL ? { directory: page.directory } : undefined
  }
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((listener) => listener())
  // On a direct call what is said goes to the session on screen, so the call is told which that is.
  const pages = new Promotions()
  const showing = () => {
    const session = Sessions.Routed()
    const page = newPage()
    pages.showing(page?.server === LOCAL ? page.id : undefined, Tabs.List())
    if (session) return core.screen({ sessionID: session.id, remote: session.serverId !== LOCAL })
    if (!page) return core.screen({})
    const { server, ...rest } = page
    core.screen(server === LOCAL ? { page: rest } : { remote: true })
  }
  showing()
  // Typed on a new session's page and sent: what was said there goes to the same session.
  const submitted = Composer.Submitted.Connect((event) => {
    const from = event.sessionId ? pages.submitted(event.sessionId, Tabs.List()) : undefined
    if (from) core.screen({ sessionID: event.sessionId, from })
  })
  const stopWatching = [
    () => submitted.Disconnect(),
    core.onChange(changed),
    ...[Sessions.RoutedChanged, Sessions.Changed, Servers.Changed, I18n.Changed].map((signal) => {
      const connection = signal.Connect(() => changed())
      return () => connection.Disconnect()
    }),
    // A new session's page routes no session, and its agent and model can change: what is on
    // screen is looked at again on every change, and the call tells only what differs.
    core.onChange(showing),
    ...[Sessions.RoutedChanged, Tabs.Changed, Composer.PickerChanged].map((signal) => {
      const connection = signal.Connect(() => {
        showing()
        changed()
      })
      return () => connection.Disconnect()
    }),
  ]

  const serverName = (key: string) => Servers.List().find((server) => server.key === key)?.name ?? key
  const sessionTitle = (sessionID: string) => Sessions.Get(sessionID, LOCAL)?.title || undefined

  /** Where a call can be started: the session on screen, or a new session's page. */
  const target = () => {
    const page = newPage()
    return Sessions.Routed() ?? (page && { id: "", serverId: page.server, directory: page.directory })
  }
  const canCall = () => callable(target(), state(), { text: desk.text, serverName, sessionTitle })

  const complain = (message: string) =>
    Toast.Show({ title: desk.text("name"), description: message, variant: "error", duration: 8 })

  async function start(fresh = false) {
    const able = canCall()
    if (!able.ok) return complain(able.reason)
    const session = target()
    if (!session) return
    // Whatever is being read aloud gives way to the call.
    player.stop()
    const page = session.id ? undefined : newPage()
    const location: Location = { directory: session.directory }
    const engine = engineStart(settings.get(), setup.Get())
    const starting = core.start({
      ...(page ? { page: { id: page.id, directory: page.directory, agent: page.agent, model: page.model } } : {}),
      sessionID: session.id || undefined,
      location,
      settings: callSettings(settings.get()),
      ...engine,
      fresh,
      prepare: () => desk.prepare(location),
    })
    // Starting a call leaves the keyboard on its strip, once that is drawn.
    setTimeout(() => views.arm(), ARM_AFTER)
    await starting
  }

  /** The space bar talks: in a push-to-talk call, and never where it could be typing or pressing. */
  const talking = () => settings.get().pushToTalk && core.active && !core.state.hungUp

  /** A running call starts again in its own session, which need not be the one on screen. */
  function restart() {
    return core.restart({
      settings: callSettings(settings.get()),
      ...engineStart(settings.get(), setup.Get()),
      prepare: (location) => desk.prepare(location),
    })
  }

  const actions = {
    /** Starts a call in the session on screen, or ends the one that is running, wherever it is. */
    toggle: () => (core.active ? core.hangUp() : start()),
    hangUp: () => core.hangUp(),
    toggleMute: () => core.toggleMute(),
    talkKey: () => core.micKey(),
    micKey: () => core.micKey(),
    sendDraft: (id?: string) => core.draft("send", id),
    discardDraft: (id?: string) => core.draft("discard", id),
    openTranscript: () => Layout.TogglePanel(PANEL),
    goToCall() {
      const sessionID = state().sessionID
      if (sessionID) Tabs.Open({ server: LOCAL, sessionId: sessionID, focus: true })
    },
    async startFresh() {
      if (core.active) await core.stop()
      await start(true)
    },
    /** Every change of the settings comes through here. */
    async onSettings(next: Settings, keys: SettingsKey[]) {
      settings.set(next)
      changed()
      if (keys.includes("pushToTalk")) {
        if (next.pushToTalk) core.muteForTalk()
        if (keys.length === 1) return
      }
      // The engine belongs to the connection, so a running call starts again with it.
      if (keys.some((key) => RESTARTS.includes(key))) return restart()
      if ((await core.settings(callPatch(next, keys))) === false)
        Toast.Show({ title: desk.text("name"), description: desk.text("settingsNotApplied"), duration: 4 })
    },
    /** The voice is the first cloud engine's, so it is stored with the engine, by the server. */
    async onVoice(voice: string) {
      const known = setup.Get()
      if (known) setup.Set({ ...known, voice })
      changed()
      const answer = await desk.call<{ saved: boolean; reason?: string }>(
        "voice",
        { voice },
        state().location ?? here(),
      )
      if (answer.reason) {
        setup.Set(known)
        changed()
        throw new Error(answer.reason)
      }
      await restart()
    },
    openPage: () => Layout.OpenSettings(SETTINGS_PAGE),
    async pickVoice(named?: string) {
      const wanted = named?.trim().toLowerCase()
      const picked =
        wanted ||
        (await Dialog.SelectAsync({
          title: desk.text("voiceTitle"),
          body: desk.text("voiceBody"),
          value: state().voice ?? setup.Get()?.voice,
          options: VOICES.map((name) => ({
            value: name,
            label: `${voiceName(name)} — ${I18n.Has(`ui.tone.${name}`) ? I18n.T(`ui.tone.${name}`) : TONES[name]}`,
          })),
        }))
      if (!picked) return
      if (!isVoiceID(picked)) return complain(desk.text("voiceUnknown", { voice: picked, voices: VOICES.join(", ") }))
      await actions.onVoice(picked)
    },
  }

  const guarded = (run: () => unknown) => async () => {
    try {
      await run()
    } catch (error) {
      complain(describeError(error))
    }
  }

  const views = createViews(
    ctx,
    {
      state,
      stage: () => stageOf(state(), Date.now()),
      sessionTitle,
      currentSession: () => Sessions.Routed()?.id,
      remote: () => {
        const session = target()
        return !!session && session.serverId !== LOCAL
      },
      canCall,
      settings: settings.get,
      talk: talking,
      polishedBy: () => polisher.Get(),
      setup: shownSetup,
      voices: shownVoices,
      onChange(listener) {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
    },
    {
      toggle: guarded(actions.toggle),
      hangUp: guarded(actions.hangUp),
      talkKey: actions.talkKey,
      toggleMute: guarded(actions.toggleMute),
      openTranscript: guarded(actions.openTranscript),
      goToCall: guarded(actions.goToCall),
      startFresh: guarded(actions.startFresh),
      stopReading: () => player.stopReading(),
      readAgain: (sessionID, messageID) =>
        void guarded(async () => {
          if (!(await core.replay(sessionID, messageID))) complain(desk.text("replayFailed"))
        })(),
      onSettings: (next, keys) => void guarded(() => actions.onSettings(next, keys))(),
      sendDraft: (id) => void guarded(() => actions.sendDraft(id))(),
      discardDraft: (id) => void guarded(() => actions.discardDraft(id))(),
      keepLeftOut: (id) => void guarded(() => core.keep(id))(),
      chooseVoice: (id) => chooseVoice(id),
      previewVoice: (id) => previewVoice(id),
      openPage: guarded(actions.openPage),
      openSettings() {
        // Whatever is wrong with the server part is said when a call is made, not here.
        if (!here()) return
        void desk.status(here()).catch(() => undefined)
        if (!canned) void page.model.refresh(true)
      },
    },
  )

  // A voice that did not load has had the choice put back: the lists are read again.
  let notLoaded: Fallback | undefined
  stopWatching.push(
    core.onChange(() => {
      const failed = state().fallbacks?.find((each) => each.code === "notLoaded")
      if (failed === notLoaded) return
      notLoaded = failed
      if (failed && !canned) void page.model.refresh(true)
    }),
  )

  function chooseVoice(id: string) {
    if (cannedVoices) {
      cannedVoices.choose(id)
      return changed()
    }
    if (shownEngine() === "grok") return void guarded(() => actions.onVoice(id))()
    void guarded(async () => {
      if (!(await page.model.use("speech", id))) return complain(page.model.error?.detail || desk.text("replayFailed"))
      await desk.status(state().location ?? here())
    })()
  }

  function previewVoice(id: string) {
    if (cannedVoices) {
      cannedVoices.preview(id)
      return changed()
    }
    void guarded(() => player.preview(id, I18n.T("ui.voice.sample"), state().location ?? here()))()
  }

  // `--opencode-sayso-demo page-…` shows the settings page with canned lists.
  const canned = demoPage(App.Arg("opencode-sayso-demo"), {
    local: I18n.T("page.name.local"),
    remote: I18n.T("page.name.remote"),
  })
  const enrol = new Enrol(
    desk.host,
    {
      call: (action, location) =>
        canned
          ? canned.voice(action)
          : desk.call<VoiceAnswer>("mine", { action }, location, action === "state" ? 10 : 120),
      location: () => state().location ?? here(),
      prepare: (location) => (canned ? Promise.resolve() : desk.prepareReading(location)),
      calling: () => core.active,
      showing: () => onPage(App.Route()),
    },
    () => page.redraw(),
  )
  stopWatching.push(
    guard(enrol, core, () => App.Route(), desk.host.timers),
    () => enrol.dispose(),
  )
  const page = createPage(ctx, {
    voice: enrol,
    call: (method, input, timeout) =>
      canned
        ? canned.call(method)
        : desk.call(
            method,
            method === "lists" ? { ...input, ...desk.names() } : input,
            state().location ?? here(),
            timeout,
          ),
    now: () => Date.now(),
    later(ms, run) {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
    settings: settings.get,
    polishedBy: () => polisher.Get(),
    onSettings: (next, keys) => void guarded(() => actions.onSettings(next, keys))(),
    setup: shownSetup,
    fallbacks: () => canned?.fallbacks ?? (["idle", "error"].includes(state().phase) ? undefined : state().fallbacks),
    engine: shownEngine,
    voices: shownVoices,
    chooseVoice,
    previewVoice,
  })
  // The strip and the panel show what the page's lists say, and which engine those lead to is
  // the server's to say: it is asked whenever they are read anew.
  stopWatching.push(
    page.onData(() => {
      changed()
      if (!canned) void desk.status(state().location ?? here()).catch(() => undefined)
    }),
  )
  listeners.add(() => page.redraw())

  const offReplay = addReplay(ctx, {
    playing: () => player.playing,
    local: () => Sessions.Routed()?.serverId === LOCAL,
    toggle: (sessionID, messageID) => {
      const session = Sessions.Get(sessionID, LOCAL)
      if (session) void guarded(() => player.toggle(sessionID, messageID, { directory: session.directory }))()
    },
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  })
  stopWatching.push(offReplay, player.onChange(changed))

  // The app draws a composer's toolbar once and keeps it: a signal that fires redraws the strip
  // but not the button. A slot added anew is drawn again, so the button is taken out and put
  // back whenever it has to look different.
  const addButton = () =>
    ctx.AddSlot({ id: "call", at: "composer.toolbar", render: (view, props) => views.button(view, props) })
  let button = addButton()
  const lookOf = () => {
    const current = state()
    const able = canCall()
    // It names the call's session where that is not the composer's.
    const title = current.sessionID && sessionTitle(current.sessionID)
    return [current.phase, current.sessionID, title, current.mode, able.ok || able.reason, I18n.Locale().id].join("\n")
  }
  let look = lookOf()
  listeners.add(() => {
    const next = lookOf()
    if (next === look) return
    look = next
    button.Withdraw()
    button = addButton()
  })
  ctx.AddSlot({ id: "strip", at: "composer.before", render: (view, props) => views.strip(view, props) })
  if (cannedVoices)
    task.spawn(async () => {
      await task.wait(2)
      views.openVoices()
    })
  if (canned)
    task.spawn(async () => {
      await task.wait(2)
      Layout.OpenSettings(SETTINGS_PAGE)
      await task.wait(1)
      page.model.show(canned.tab)
      if (canned.mine === "help") page.help()
      if (canned.tested) void page.model.test(canned.tested.list, canned.tested.id)
      if (canned.form) page.open(canned.form.list, canned.form.kind, canned.form.id)
      // Put back again and again: leaving the page gives a reading up, as setting a picture's font does.
      while (canned.mine && canned.mine !== "help") {
        enrol.picture(canned.mine)
        // oxlint-disable-next-line no-await-in-loop
        await task.wait(1)
      }
    })
  const live = () => core.active
  // A key let go in another window is never reported to this one.
  const focus = ctx.FocusChanged.Connect((focused) => {
    if (!focused) core.micKeyLost()
  })
  stopWatching.push(() => focus.Disconnect())
  // Connected or removed in OpenCode's own dialog: the settings page says so at once.
  for (const prefix of ["integration.", "credential."]) {
    const connections = Server.OnEvent(prefix, { server: LOCAL }).Connect(() => page.connected())
    stopWatching.push(() => connections.Disconnect())
  }
  // Titles are handed over as text, so they are registered again when the app's language changes.
  const register = () => [
    page.contribute(),
    // It opens only when asked for: the strip is the call's view, and the conversation stays whole.
    ctx.AddPanel({
      id: PANEL,
      title: desk.text("panelTitle"),
      icon: "outline-wave-audio",
      launcher: false,
      transient: true,
      // A window narrower than 768 points has no side region: there the transcript is a view
      // of its own in the switcher, still shown only when asked for.
      mobile: { title: desk.text("panelTitle"), order: 50, kind: "tab" },
      render: (view, props) => views.transcript(view, props),
    }),

    ctx.AddCommand({
      id: "toggle",
      title: desk.text("commandToggle"),
      keywords: "say so grok voice call talk speak microphone",
      section: "session",
      bind: "mod+alt+v",
      editable: true,
      slash: { name: "voice" },
      run: guarded(actions.toggle),
    }),
    ctx.AddCommand({
      id: "stop",
      title: desk.text("commandStop"),
      section: "session",
      slash: { name: "voice-stop" },
      enabled: live,
      run: guarded(actions.hangUp),
    }),
    ctx.AddCommand({
      id: "fresh",
      title: desk.text("commandFresh"),
      section: "session",
      slash: { name: "voice-new" },
      run: guarded(actions.startFresh),
    }),
    ctx.AddCommand({
      id: "mute",
      title: desk.text("commandMute"),
      section: "session",
      bind: "mod+alt+shift+v",
      editable: true,
      slash: { name: "voice-mute" },
      enabled: live,
      // Tapped it mutes or unmutes; held, only for as long as it is held.
      run: guarded(actions.micKey),
    }),
    // Where nothing else takes the space bar. It is handed back everywhere it could be meant.
    ctx.AddCommand({
      id: "talk",
      title: desk.text("commandTalk"),
      section: "session",
      bind: "space",
      hidden: true,
      run: () => {
        const now = {
          talking: talking(),
          route: App.Route().kind,
          typing: Composer.Focused(),
          dialog: Dialog.AnyOpen(),
        }
        if (!spaceTalks(now)) return false
        actions.talkKey()
        return true
      },
    }),
    ctx.AddCommand({
      id: "panel",
      title: desk.text("commandPanel"),
      section: "session",
      slash: { name: "voice-panel" },
      requiresSession: true,
      run: guarded(actions.openTranscript),
    }),
    ctx.AddCommand({
      id: "send",
      title: desk.text("commandSend"),
      section: "session",
      slash: { name: "voice-send" },
      enabled: () => !!state().draft,
      run: guarded(() => actions.sendDraft()),
    }),
    ctx.AddCommand({
      id: "discard",
      title: desk.text("commandDiscard"),
      section: "session",
      slash: { name: "voice-discard" },
      enabled: () => !!state().draft,
      run: guarded(() => actions.discardDraft()),
    }),
    ctx.AddCommand({
      id: "voice",
      title: desk.text("commandVoice"),
      section: "session",
      slash: { name: "voice-pick", arguments: true },
      run: (input) => guarded(() => actions.pickVoice(input))(),
    }),
  ]
  let titled = register()
  stopWatching.push(
    (() => {
      const connection = I18n.Changed.Connect(() => {
        for (const contribution of titled) contribution.Withdraw()
        titled = register()
      })
      return () => connection.Disconnect()
    })(),
  )

  // Closing the window, disabling or reloading the plugin and quitting the app all come here.
  // The app ends the helper process itself as this half goes; asking the server to stop the
  // call says so at once instead of leaving it to find out.
  ctx.Disposing.Connect(() => {
    for (const stop of stopWatching) stop()
    views.dispose()
    player.dispose()
    void core.dispose()
  })
})

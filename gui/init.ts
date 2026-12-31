import plugin from "@opencode/plugin"

import { CallCore, stageOf, type Location, type Setup, onLocal, type Fallback, type FollowUp } from "./call/core"
import { audible, connecting, describeError } from "./call/core"
import { Enrol, guard, onPage, type VoiceAnswer } from "./call/enrol"
import { spaceTalks } from "./call/mickey"
import { Player } from "./call/player"
import { demoPage, demoVoices, demoSetup, demoState } from "./demo"
import { LOCAL, callable, createHost } from "./host"
import { createMeetings } from "./meeting"
import { localCards } from "./page"
import { Promotions } from "./promoted"
import { addReplay, type Passages } from "./replay"
import {
  RESTARTS,
  callPatch,
  callSettings,
  engineStart,
  isVoiceID,
  settingsStore,
  firstEngine,
  watchFollowUp,
} from "./settings"
import type { Settings, SettingsKey } from "./settings"
import { createViews } from "./ui/index"
import { createMeetingViews } from "./ui/meeting"
import { grokCards, type VoiceCard } from "./ui/model"
import { SETTINGS_PAGE, createPage } from "./ui/page"
import { TONES, VOICES, voiceName } from "./voices"

const PANEL = "transcript"
/** The strip is drawn by then, and can take the keyboard. */
const ARM_AFTER = 150
/** How often Hex is asked what it records. */
const LOOK_EVERY = 5_000
/** How long a switch waits for held words to go. */
const SEND_WAIT = 5_000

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
  /** What a meeting is has been explained on this machine. */
  const explained = Store.Value<boolean>("meetingExplained", false)
  /** The recording of Hex that is not to be offered again, in any window. */
  const dismissedRecording = Store.Value<string>("quietRecording", "")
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
    // A call's strip is above every composer.
    watching: () => !!(Sessions.Routed() ?? newPage()),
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
  desk.host.meeting = () => !!meetings.live()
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
    if ((audible(current) || connecting(current)) && current.engine) return onLocal(current) ? "local" : "grok"
    return firstEngine(settings.get(), shownSetup())?.kind ?? "grok"
  }
  /** Its voices. */
  const shownVoices = (): VoiceCard[] => {
    if (cannedVoices) return cannedVoices.cards()
    if (shownEngine() === "grok") return grokCards(state().voice ?? shownSetup()?.voice ?? VOICES[0], t)
    const data = page.model.data
    const { using, ...call } = state()
    return data ? localCards(data, t, player.previewing, audible(call) ? using?.loadingID : undefined) : []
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
  // The app's follow-up behaviour, which spoken messages go by as typed ones do.
  const following = watchFollowUp(
    () => Composer.Delivery(),
    Store.Value<FollowUp>("followUp", "steer"),
    (known) => core.followUp(known),
    (run, ms) => {
      const timer = setInterval(run, ms)
      return () => clearInterval(timer)
    },
  )
  // On a call what is said goes to the session on screen, so the call is told which that is.
  const pages = new Promotions()
  const showing = () => {
    following.look()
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
    following.stop,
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
  // Meeting mode. The server keeps the meeting going with or without this window.
  const meetings = createMeetings({
    rpc: (method, input, directory, timeout) =>
      Server.RpcAsync("sayso", method, input, { server: LOCAL, directory, timeout }),
    events(prefix, listener) {
      const connection = Server.OnEvent(prefix, { server: LOCAL }).Connect((event) => listener(event.type, event.data))
      return () => connection.Disconnect()
    },
    now: () => Date.now(),
  })
  /** The call that is connecting or on took a meeting's place. */
  let switched: number | undefined
  const opening = () => {
    const moving = meetings.moving()
    return moving?.to === "meeting"
  }
  const canCall = (at = target()) =>
    meetings.live() || opening()
      ? { ok: false as const, reason: I18n.T("meeting.callRefused") }
      : callable(at, { text: desk.text, serverName })

  const complain = (message: string) =>
    Toast.Show({ title: desk.text("name"), description: message, variant: "error", duration: 8 })

  async function start(at?: ReturnType<typeof target>) {
    const able = canCall(at)
    if (!able.ok) return complain(able.reason)
    const session = at ?? target()
    if (!session) return
    // Whatever is being read aloud gives way to the call.
    player.stop()
    const page = session.id ? undefined : newPage()
    switched = undefined
    const location: Location = { directory: session.directory }
    const engine = engineStart(settings.get(), setup.Get())
    const starting = core.start({
      ...(page ? { page: { id: page.id, directory: page.directory, agent: page.agent, model: page.model } } : {}),
      sessionID: session.id || undefined,
      location,
      settings: callSettings(settings.get()),
      ...engine,
      prepare: () => desk.prepare(location),
    })
    if (at) switched = core.state.startedAt
    // The strip has been saying that the call was on its way: the call says so itself now.
    meetings.arrived()
    // Starting a call leaves the keyboard on its strip, once that is drawn.
    setTimeout(() => views.arm(), ARM_AFTER)
    await starting
  }

  /** The space bar talks: in a push-to-talk call, and never where it could be typing or pressing. */
  const talking = () => settings.get().pushToTalk && core.active && core.state.phase !== "reading"

  /** A running call starts again in its own session, which need not be the one on screen. */
  function restart() {
    return core.restart({
      settings: callSettings(settings.get()),
      ...engineStart(settings.get(), setup.Get()),
      prepare: (location) => desk.prepare(location),
    })
  }

  /** The conversation the call that is on would leave a meeting in. */
  function callSession() {
    const session = Sessions.Routed()
    return session?.serverId === LOCAL ? { sessionID: session.id, directory: session.directory } : undefined
  }

  /** What the call holds back goes, as words said to it do, before it ends. */
  async function sendWaiting() {
    const { draft } = core.state
    if (!draft || draft.state === "parked") return
    await core.draft("send", draft.id)
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(late)
        off()
        resolve()
      }
      const late = setTimeout(done, SEND_WAIT)
      const off = core.onChange(() => {
        if (core.state.draft?.id !== draft.id) done()
      })
      if (core.state.draft?.id !== draft.id) done()
    })
  }

  async function switchToMeeting() {
    const at = callSession()
    if (!at) return complain(I18n.T("meeting.needSession"))
    const go = async () => {
      // It may have ended since the button was shown: the call goes on then, and nothing is recorded.
      await meetings.look(at.directory)
      if (!meetings.hex().recording) return complain(I18n.T("meeting.switch.noRecording"))
      // Said by the strip before the call goes, so that there is no moment without one.
      const mine = meetings.move("meeting", at.sessionID, at.directory)
      await sendWaiting()
      // Not a hang-up: what is being read stops with it.
      await core.stop()
      await meetingViews.start(at.sessionID, at.directory, mine)
    }
    if (explained.Get()) return go()
    meetingViews.ask(at.sessionID, at.directory, () => {
      explained.Set(true)
      void guarded(go)()
    })
  }

  async function switchToCall() {
    const meeting = meetings.live()
    if (!meeting) return
    const { sessionID, directory } = meeting
    const mine = meetings.move("call", sessionID, directory)
    try {
      await meetings.end(sessionID, true)
    } catch (error) {
      // It goes on where the server never heard of this.
      if (meetings.of(sessionID)?.phase === "listening") {
        meetings.arrived(mine)
        throw error
      }
    }
    await meetings.settled(sessionID)
    if (meetings.moving() !== mine) return
    if (meetings.of(sessionID)) complain(I18n.T("meeting.switch.noMinutes"))
    if (Sessions.Routed()?.id !== sessionID) Tabs.Open({ server: LOCAL, sessionId: sessionID, focus: true })
    try {
      await start({ id: sessionID, serverId: LOCAL, directory } as ReturnType<typeof target>)
    } finally {
      meetings.arrived(mine)
    }
  }

  const actions = {
    /** Starts a call in the session on screen, or ends the one that is running, wherever it is. */
    toggle: () => core.toggle(() => start()),
    hangUp: () => core.hangUp(),
    toggleMute: () => core.toggleMute(),
    talkKey: () => core.micKey(),
    micKey: () => core.micKey(),
    sendDraft: (id?: string) => core.draft("send", id),
    discardDraft: (id?: string) => core.draft("discard", id),
    openTranscript: () => Layout.TogglePanel(PANEL),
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

  const meetingViews = createMeetingViews(ctx, meetings, {
    switchable: () => !core.active,
    switchToCall: () => void guarded(switchToCall)(),
    sitIn: () => void guarded(sitIn)(),
    offer(sessionID) {
      const { recording, calling } = meetings.hex()
      if (!recording || calling || !settings.get().offerMeeting || recording.id === dismissedRecording.Get())
        return undefined
      // Only where there is neither a call nor a meeting, above a conversation of this computer.
      if (!sessionID || Sessions.Routed()?.serverId !== LOCAL || core.active || state().phase === "error")
        return undefined
      return meetings.live() ? undefined : recording
    },
    dismissOffer: (id) => dismissedRecording.Set(id),
    // Before Hex records: it would hear what is being read as the other side.
    quiet: () => player.stop(),
    goTo: (sessionID) => void Tabs.Open({ server: LOCAL, sessionId: sessionID, focus: true }),
    complain,
  })
  stopWatching.push(
    meetings.onChange(changed),
    // A meeting begun from another window: what this one is reading stops.
    meetings.onChange(() => {
      if (meetings.live()) player.stop()
    }),
  )
  /** Sits in on a meeting in the conversation on screen, at once but for the first time ever. */
  async function sitIn() {
    const session = Sessions.Routed()
    if (!session) return complain(I18n.T("meeting.needSession"))
    if (session.serverId !== LOCAL) return complain(I18n.T("meeting.remote"))
    if (meetings.live() || meetings.moving()) return complain(I18n.T("meeting.refused.meeting"))
    // A call that was hung up and is only finishing a reading gives way, as a reading does.
    if (core.state.phase === "reading") await core.stop()
    if (core.active) return complain(I18n.T("meeting.refused.call"))
    const go = () => meetingViews.start(session.id, session.directory)
    if (explained.Get()) return go()
    meetingViews.ask(session.id, session.directory, () => {
      explained.Set(true)
      void go()
    })
  }
  // Every project this window shows is asked, so that a meeting left unfinished in any of them
  // is told of at once: the server part for a project starts with its first question.
  const asked = new Set<string>()
  const survey = (again = false) => {
    if (again) asked.clear()
    const directories = [
      Sessions.Routed()?.serverId === LOCAL ? Sessions.Routed()?.directory : undefined,
      ...Tabs.List().map((tab) => (tab.server === LOCAL ? tab.directory : undefined)),
    ]
    for (const directory of directories) {
      if (!directory || asked.has(directory)) continue
      asked.add(directory)
      // Where the server part cannot be had, asking again is for the next look.
      void meetings.refresh(directory).catch(() => asked.delete(directory))
    }
  }
  survey()
  for (const signal of [Sessions.RoutedChanged, Sessions.Changed, Tabs.Changed]) {
    const connection = signal.Connect(() => survey())
    stopWatching.push(() => connection.Disconnect())
  }
  // What Hex records is looked at only while the window can be seen. It starts nothing.
  let visible = true
  const lookAtHex = () => {
    const directory = here()?.directory ?? [...asked][0]
    if (visible && directory) void meetings.look(directory)
  }
  const looking = setInterval(() => {
    // With the offer turned off, only a call still wants to know whether Hex records.
    if (settings.get().offerMeeting || core.active) lookAtHex()
  }, LOOK_EVERY)
  lookAtHex()
  const visibility = App.VisibilityChanged.Connect((now) => {
    visible = now
    if (now) lookAtHex()
  })
  // Another window can turn an offer down.
  const offOffer = dismissedRecording.Changed.Connect(() => changed())
  stopWatching.push(
    () => clearInterval(looking),
    () => visibility.Disconnect(),
    () => offOffer.Disconnect(),
    core.onChange(() => {
      if (state().phase === "connecting" && !meetings.hex().available) lookAtHex()
    }),
  )
  // A server that was away may have restarted meanwhile.
  const reconnected = Server.Connected.Connect(() => survey(true))
  stopWatching.push(() => reconnected.Disconnect())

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
      meeting: () => !!meetings.live() || !!meetings.moving(),
      settings: settings.get,
      // Without a meeting under way there is nothing to go over to: `/listen` is what begins one.
      switchable: () => !!meetings.hex().recording && !!callSession(),
      switched: () => switched !== undefined && switched === state().startedAt,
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
      switchToMeeting: () => void guarded(switchToMeeting)(),
      talkKey: actions.talkKey,
      toggleMute: guarded(actions.toggleMute),
      openTranscript: guarded(actions.openTranscript),
      stopReading: () => player.stopReading(),
      control: (move) => void guarded(() => player.control(move))(),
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

  const replay = addReplay(ctx, {
    playing: () => player.playing,
    // In a call the strip has these.
    reading: () => (core.active ? undefined : player.reading),
    control: (move) => void guarded(() => player.control(move))(),
    local: () => Sessions.Routed()?.serverId === LOCAL,
    toggle: (sessionID, messageID, part) => {
      const session = Sessions.Get(sessionID, LOCAL)
      if (session) void guarded(() => player.toggle(sessionID, messageID, { directory: session.directory }, part))()
    },
    notCopied: () => complain(desk.text("notCopied")),
    async passages(sessionID, messageID, copied) {
      const session = Sessions.Get(sessionID, LOCAL)
      if (!session) return
      const found = await desk
        .call<Passages>("passages", { sessionID, messageID, copied }, { directory: session.directory })
        .catch(() => undefined)
      if (copied ? found?.answers : found?.turn) return found
      complain(desk.text("replayFailed"))
    },
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  })
  stopWatching.push(replay.dispose, player.onChange(changed))
  // The command has no message of its own: the copied text is looked for in the latest answer first.
  const readCopied = (only: boolean) => {
    const at = Sessions.Routed()
    if (at?.serverId !== LOCAL) return complain(desk.text("needSession"))
    void guarded(() => replay.readCopied(at.id, only))()
  }

  // The app draws a composer's toolbar once and keeps it: a signal that fires redraws the strip
  // but not the button. A slot added anew is drawn again, so the button is taken out and put
  // back whenever it has to look different, and left out while the strip has a call or a meeting to end.
  const addButton = () =>
    views.buttonShown()
      ? ctx.AddSlot({ id: "call", at: "composer.toolbar", render: (view, props) => views.button(view, props) })
      : undefined
  let button = addButton()
  const lookOf = () => {
    const able = canCall()
    return [views.buttonShown() ? "button" : "", able.ok || able.reason, I18n.Locale().id].join("\n")
  }
  let look = lookOf()
  listeners.add(() => {
    const next = lookOf()
    if (next === look) return
    look = next
    button?.Withdraw()
    button = addButton()
  })
  // One place for both: a call and a meeting are two states of one strip.
  ctx.AddSlot({
    id: "strip",
    at: "composer.before",
    render(view, props) {
      return views.has() && !meetings.moving()
        ? views.strip(view, props)
        : meetingViews.strip(view, props.draft ? {} : { sessionId: props.sessionId })
    },
  })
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
      id: "listen",
      title: I18n.T("meeting.command"),
      keywords: "say so meeting listen sit in cues minutes hex",
      section: "session",
      slash: { name: "listen" },
      requiresSession: true,
      run: guarded(sitIn),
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
    ...([false, true] as const).map((only) =>
      ctx.AddCommand({
        id: only ? "read-copied-only" : "read-copied",
        title: I18n.T(only ? "ui.readCopiedOnly" : "ui.readCopied"),
        keywords: "say so read aloud play clipboard selection",
        section: "session",
        bind: only ? "mod+alt+shift+s" : "mod+alt+s",
        editable: true,
        requiresSession: true,
        run: () => readCopied(only),
      }),
    ),
    ...(
      [
        ["previous", "previous", "ui.previousSection", "mod+alt+comma"],
        ["pause", "toggle", "ui.pauseCommand", "mod+alt+k"],
        ["next", "next", "ui.nextSection", "mod+alt+."],
      ] as const
    ).map(([id, move, title, bind]) =>
      ctx.AddCommand({
        id: `read-${id}`,
        title: I18n.T(title),
        keywords: "say so read aloud pause resume section",
        section: "session",
        bind,
        editable: true,
        slash: { name: `voice-${id}` },
        enabled: () => !!player.reading,
        run: guarded(() => player.control(move)),
      }),
    ),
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
    meetingViews.dispose()
    meetings.dispose()
    views.dispose()
    player.dispose()
    void core.dispose()
  })
})

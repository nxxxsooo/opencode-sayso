import type { Plugin as PluginNamespace } from "@opencode/plugin/tui"

import { TONES, VOICES } from "../../gui/voices"
import { VoiceController, describeError } from "./controller"
import { callModel, type CallModel } from "./model"
import { Frames, footerBadge, transcriptPanel, useCore, voiceAura, voiceStrip, type Core, type View } from "./ui"

const PANEL = "sayso.transcript"
/** In a narrower terminal the panel would cover the session, so it opens only on request. */
const PANEL_MIN_WIDTH = 140

type Context = PluginNamespace.Context

/** Actions that can have a keyboard shortcut, set with the `keybinds` plugin option. */
type KeyAction = "toggle" | "stop" | "new" | "mute" | "panel" | "voice"
/** A key ("ctrl+s"), alternatives ("ctrl+y,f9" or ["ctrl+y", "f9"]), or false / "none" for no key. */
type KeyOption = string | readonly string[] | false

const DEFAULT_KEYS: Record<KeyAction, KeyOption> = {
  // Mute is the in-call reflex, so it gets the single chord; starting a call is deliberate
  // (usually /voice) and follows OpenCode's leader pattern (v for voice).
  toggle: "<leader>v",
  mute: "ctrl+y",
  panel: "ctrl+s",
  stop: false,
  new: false,
  voice: false,
}

/** Resolves once `ready()` returns true, or after `timeout` milliseconds, whichever comes first. */
function waitFor(ready: () => unknown, timeout: number, interval = 25) {
  return new Promise<void>((resolve) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (!ready() && Date.now() - started < timeout) return
      clearInterval(timer)
      resolve()
    }, interval)
  })
}

export function resolveKey(value: unknown, fallback: KeyOption): false | string {
  const chosen = value === undefined ? fallback : value
  if (chosen === false || chosen === null || chosen === "none" || chosen === "") return false
  if (Array.isArray(chosen)) {
    const keys = chosen.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    return keys.length ? keys.join(",") : false
  }
  return typeof chosen === "string" ? chosen : resolveKey(undefined, fallback)
}

/** Builds the terminal plugin; `core` must be imported by the entry file (see tui.ts). */
export function createTuiPlugin(module: Core): PluginNamespace.Definition {
  useCore(module)
  return {
    id: "opencode-sayso.tui",
    setup(context: Context) {
      const options = context.options as {
        engines?: { kind?: string; voice?: string }[]
        panel?: boolean
        duck?: boolean
        keybinds?: Partial<Record<KeyAction, KeyOption>>
      }
      const chosenVoice = options.engines?.find((engine) => engine.kind === "grok")?.voice
      const key = (action: KeyAction) => resolveKey(options.keybinds?.[action], DEFAULT_KEYS[action])
      const voice = new VoiceController(context, {
        voice: chosenVoice,
        // Off unless asked for: a call may run beside a meeting that has to stay audible.
        duck: options.duck === true,
      })
      const frames = new Frames(voice)
      const autoPanel = options.panel !== false
      let preparing: number | undefined
      let generation = 0
      let disposed = false

      const currentSession = () => {
        const route = context.ui.router.current()
        return route.type === "session" ? route.sessionID : undefined
      }

      // With no session open (e.g. on the home screen), a call starts in a new session.
      const openNewSession = async (model: CallModel | undefined, attempt: number) => {
        try {
          const location = context.location ?? context.data.location.default()
          const created = await context.client.session.create({
            location,
            ...(model ? { model } : {}),
          })
          if (attempt !== generation) return undefined
          const previous = context.renderer.currentFocusedEditor
          context.ui.router.navigate({ type: "session", sessionID: created.id })
          // Wait for the new session's prompt to mount and take focus, so opening the panel
          // hands focus back to it rather than to the home screen's (now gone) prompt.
          const ready = () => {
            if (attempt !== generation) return true
            const editor = context.renderer.currentFocusedEditor
            return currentSession() === created.id && editor && editor !== previous && !editor.isDestroyed
          }
          await waitFor(ready, 2_000)
          return created.id
        } catch (error) {
          if (attempt !== generation) return undefined
          context.ui.toast.show({
            title: "Say So",
            message: `Could not start a new session: ${error instanceof Error ? error.message : String(error)}`,
            variant: "error",
          })
          return undefined
        }
      }

      const start = async (chosen?: string, fresh = false) => {
        const running = voice.active && !voice.state.hungUp && voice.state.phase !== "closing"
        if (disposed || preparing !== undefined || running) return
        const attempt = ++generation
        preparing = attempt
        try {
          const model = callModel(context)
          const sessionID = currentSession() ?? (await openNewSession(model, attempt))
          if (attempt !== generation || !sessionID || currentSession() !== sessionID) return
          if (autoPanel && context.renderer.terminalWidth >= PANEL_MIN_WIDTH) openPanelKeepingFocus()
          await voice.start(sessionID, model, chosen, fresh)
        } catch (error) {
          if (attempt === generation)
            context.ui.toast.show({ title: "Say So", message: describeError(error), variant: "error" })
        } finally {
          if (preparing === attempt) preparing = undefined
        }
      }

      /** `end`: hanging up, which lets a reading finish, or ending the call at once. */
      const stop = (end = () => voice.hangUp()) => {
        const attempt = preparing
        generation++
        if (preparing === attempt) preparing = undefined
        return end()
      }

      // Close the transcript panel when a call ends normally; keep it open after a failure
      // so the error stays readable.
      let wasActive = false
      // On a direct call what is said goes to the session on screen, so the call is told which
      // that is: whenever a session's strip is drawn, and a few times a second in between,
      // because the terminal does not say when its route changes.
      const showing = () => voice.screen(currentSession())
      let watchingRoute: ReturnType<typeof setInterval> | undefined
      const stopWatchingCall = voice.onChange(() => {
        const active = voice.active
        if (active && !watchingRoute) watchingRoute = setInterval(showing, 250)
        if (!active && watchingRoute) {
          clearInterval(watchingRoute)
          watchingRoute = undefined
        }
        if (wasActive && !active && voice.state.phase === "idle" && context.ui.panel.current()?.name === PANEL)
          context.ui.panel.close()
        wasActive = active
      })

      // Opening a panel moves keyboard focus into it; hand focus back so typing still goes
      // to the prompt during a call.
      const openPanelKeepingFocus = () => {
        const focused = context.renderer.currentFocusedEditor ?? context.renderer.currentFocusedRenderable
        const opened = context.ui.panel.open(PANEL)
        if (opened && focused && !focused.isDestroyed) {
          setTimeout(() => {
            if (!focused.isDestroyed) context.renderer.focusRenderable(focused)
          }, 0)
        }
        return opened
      }

      const toggle = () =>
        (voice.active && voice.state.phase !== "closing") || preparing !== undefined ? stop() : start()

      const restartWith = async (name: string | undefined, fresh = false) => {
        if (voice.active || preparing !== undefined) await stop(() => voice.stop())
        await start(name, fresh)
      }

      const pickVoice = async () => {
        const chosen = await context.ui.dialog.select<string>({
          title: "Say So",
          current: voice.state.voice ?? chosenVoice ?? VOICES[0],
          options: VOICES.map((name) => ({ title: name, value: name, description: TONES[name] })),
        })
        if (chosen) await restartWith(chosen)
      }

      const togglePanel = () => {
        if (context.ui.panel.current()?.name === PANEL) context.ui.panel.close()
        else if (!openPanelKeepingFocus())
          context.ui.toast.show({
            title: "Say So",
            message: "Open a session to see the voice transcript.",
            variant: "info",
          })
      }

      const disposers = [
        context.ui.slot({
          append: "app",
          render: () => {
            context.keymap.layer(() => ({
              mode: "global",
              commands: [
                {
                  id: "sayso.toggle",
                  title: "Voice call: start or end (Say So)",
                  description: "Talk to OpenCode with Grok",
                  group: "Voice",
                  bind: key("toggle"),
                  palette: true,
                  suggested: true,
                  slash: { name: "voice" },
                  run: () => toggle(),
                },
                {
                  id: "sayso.stop",
                  title: "Voice call: end",
                  group: "Voice",
                  bind: key("stop"),
                  palette: true,
                  slash: { name: "voice-stop", aliases: ["hangup"] },
                  run: () => stop(),
                },
                {
                  id: "sayso.new",
                  title: "Voice call: start fresh",
                  description: "Forget earlier calls for this session and start over",
                  group: "Voice",
                  bind: key("new"),
                  palette: true,
                  slash: { name: "voice-new" },
                  run: () => restartWith(voice.state.voice ?? chosenVoice, true),
                },
                {
                  id: "sayso.mute",
                  title: "Voice call: mute or unmute microphone",
                  group: "Voice",
                  bind: key("mute"),
                  palette: true,
                  slash: { name: "voice-mute" },
                  run: () => voice.toggleMute(),
                },
                {
                  id: "sayso.send",
                  title: "Voice call: send what I said now",
                  group: "Voice",
                  palette: true,
                  slash: { name: "voice-send" },
                  run: () => voice.draft("send"),
                },
                {
                  id: "sayso.discard",
                  title: "Voice call: discard what I said",
                  group: "Voice",
                  palette: true,
                  slash: { name: "voice-discard" },
                  run: () => voice.draft("discard"),
                },
                {
                  id: "sayso.panel",
                  title: "Voice call: toggle transcript",
                  group: "Voice",
                  bind: key("panel"),
                  palette: true,
                  slash: { name: "voice-panel" },
                  run: () => togglePanel(),
                },
                {
                  id: "sayso.voice",
                  title: "Voice call: choose voice",
                  group: "Voice",
                  bind: key("voice"),
                  palette: true,
                  slash: { name: "voice-pick" },
                  run: () => pickVoice(),
                },
              ],
            }))
            return null
          },
        }),
        context.ui.slot({
          append: "session.composer.top",
          render: (input) => {
            showing()
            return frames.mount(voiceStrip(context, voice, () => input.sessionID))
          },
        }),
        context.ui.slot({
          append: "session.panel",
          render: (panel) => {
            const open = () => panel.name === PANEL
            const view = transcriptPanel(context, voice, () => open() && voice.shows(panel.sessionID))
            const gated: View = {
              root: view.root,
              animating: (now) => open() && view.animating(now),
              interval: view.interval,
              suspend: view.suspend,
              dispose: view.dispose,
              update(now) {
                const show = open()
                if (view.root.visible !== show) view.root.visible = show
                if (show) view.update(now)
                else view.suspend?.()
              },
            }
            return frames.mount(gated)
          },
        }),
        context.ui.slot({
          prepend: "sidebar.content",
          render: (input) =>
            frames.mount(voiceAura(context, voice, () => voice.shows(input.sessionID), "sayso-aura-sidebar")),
        }),
        context.ui.slot({
          append: "prompt.footer.status",
          render: () => frames.mount(footerBadge(context, voice)),
        }),
        context.ui.slot({
          append: "home.footer.status",
          render: () => frames.mount(footerBadge(context, voice)),
        }),
      ]

      // Developer switch for unattended UI tests: start a call once a session is open.
      let autostart: ReturnType<typeof setInterval> | undefined
      if (process.env.OPENCODE_SAYSO_AUTOSTART) {
        autostart = setInterval(() => {
          if (!currentSession()) return
          clearInterval(autostart)
          autostart = undefined
          void start()
        }, 500)
      }

      return async () => {
        disposed = true
        generation++
        preparing = undefined
        if (autostart) clearInterval(autostart)
        if (watchingRoute) clearInterval(watchingRoute)
        stopWatchingCall()
        for (const dispose of disposers) dispose()
        await voice.dispose()
        frames.dispose()
      }
    },
  }
}

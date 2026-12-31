/**
 * The terminal plugin: one call for the window, the views in their places, and the commands
 * tied to that call. OpenTUI is filled in by the entry file before any view is built.
 */
import type { Plugin } from "@opencode/plugin/tui"
import type { Renderable } from "@opentui/core"

import { TONES, VOICES, voiceName } from "../../gui/voices"
import { characterView, Presence } from "./character-view"
import { Frames, only } from "./clock"
import { commandsFor } from "./commands"
import { VoiceController } from "./controller"
import { useCore, type Core } from "./core"
import { transcriptPanel } from "./panel"
import { callStarter, currentSession, startUnattended } from "./start"
import { callStrip, footerBadge } from "./strip"

const PANEL = "sayso.transcript"
const WIDE = 140
const show = (node: Renderable) => node as never

function configuredVoice(options: { engines?: unknown }) {
  if (!Array.isArray(options.engines)) return undefined
  const grok = options.engines.find(
    (entry) => entry && typeof entry === "object" && "kind" in entry && entry.kind === "grok",
  )
  const voice = grok && "voice" in grok ? grok.voice : undefined
  return typeof voice === "string" ? voice : undefined
}

export function terminalPlugin(opentui: Core): Plugin.Definition {
  useCore(opentui)
  return {
    id: "opencode-sayso.tui",
    async setup(context) {
      const voice = configuredVoice(context.options)
      const controller = new VoiceController(context, { voice })
      const frames = new Frames(controller)
      const presence = new Presence()
      const wanted = (sessionID: string) => controller.shows(sessionID) || controller.failed(sessionID)

      const openPanel = () => {
        const held = context.renderer.currentFocusedEditor ?? context.renderer.currentFocusedRenderable
        const opened = context.ui.panel.open(PANEL)
        if (opened && held) {
          setTimeout(() => {
            if (!held.isDestroyed) context.renderer.focusRenderable(held)
          }, 0)
        }
        return opened
      }

      const starter = callStarter(context, controller, () => {
        if (context.options.panel !== true || context.renderer.terminalWidth < WIDE) return
        openPanel()
      })

      const togglePanel = () => {
        if (context.ui.panel.current()?.name === PANEL) {
          context.ui.panel.close()
          return
        }
        if (openPanel()) return
        context.ui.toast.show({
          title: "Say So",
          message: "The transcript opens beside a session, so open one first.",
          variant: "info",
        })
      }

      const pickVoice = async () => {
        const current = controller.state.voice ?? voice ?? VOICES[0]
        const chosen = await context.ui.dialog.select({
          title: "Say So",
          current,
          options: VOICES.map((id) => ({ title: voiceName(id), value: id, description: TONES[id] })),
        })
        if (chosen) await starter.again(chosen)
      }

      let composer = ""
      let panelName = ""
      let panelSession = ""
      const panelWanted = () => panelName === PANEL && wanted(panelSession)
      let sideSession = ""

      let look: ReturnType<typeof setInterval> | undefined
      const stopLook = () => {
        if (!look) return
        clearInterval(look)
        look = undefined
      }
      let phase = controller.state.phase
      const unlisten = controller.onChange(() => {
        const next = controller.state.phase
        const ended = phase !== "idle" && next === "idle"
        phase = next
        if (controller.active) look ??= setInterval(() => controller.screen(currentSession(context)), 250)
        else stopLook()
        if (ended && context.ui.panel.current()?.name === PANEL) context.ui.panel.close()
      })

      // The host destroys what a slot drew when it leaves the screen, and asks for it again: every
      // time it gets a new one.
      const remove = [
        context.ui.slot({
          append: "app",
          render: () => {
            context.keymap.layer(() => ({
              mode: "global",
              commands: commandsFor(
                {
                  toggle: () => starter.toggle(),
                  stop: () => starter.stop(),
                  mute: () => controller.toggleMute(),
                  send: () => controller.draft("send"),
                  discard: () => controller.draft("discard"),
                  panel: togglePanel,
                  voice: () => pickVoice(),
                  previous: () => controller.control("previous"),
                  pause: () => controller.control("toggle"),
                  next: () => controller.control("next"),
                },
                context.options.keybinds,
              ),
            }))
            return null as never
          },
        }),
        context.ui.slot({
          append: "session.composer.top",
          render: (input) => {
            composer = input.sessionID
            controller.screen(input.sessionID)
            const view = frames.mount(callStrip(context, controller, () => composer, presence))
            return show(view)
          },
        }),
        context.ui.slot({
          append: "session.panel",
          render: (input) => {
            panelName = input.name
            panelSession = input.sessionID
            const view = frames.mount(
              only(panelWanted, transcriptPanel(context, controller, { visible: panelWanted, presence })),
            )
            return show(view)
          },
        }),
        context.ui.slot({
          prepend: "sidebar.content",
          render: (input) => {
            sideSession = input.sessionID
            const view = frames.mount(
              characterView(context, controller, {
                visible: () => wanted(sideSession),
                presence,
                layer: "sayso-character-sidebar",
                size: "small",
              }),
            )
            return show(view)
          },
        }),
        context.ui.slot({
          append: "prompt.footer.status",
          render: () => show(frames.mount(footerBadge(context, controller))),
        }),
        context.ui.slot({
          append: "home.footer.status",
          render: () => show(frames.mount(footerBadge(context, controller))),
        }),
      ]

      const stopUnattended = startUnattended(context, () => starter.start())

      return async () => {
        starter.dispose()
        stopUnattended()
        stopLook()
        unlisten()
        for (const each of remove) each()
        await controller.dispose()
        frames.dispose()
      }
    },
  }
}

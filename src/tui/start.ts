/**
 * Starting a call from wherever the terminal is, and giving a start up. With no session on
 * screen one is made first; every step on the way can be overtaken by a stop, another start or
 * the plugin going.
 */
import type { Plugin } from "@opencode/plugin/tui"

import { describeError, type VoiceController } from "./controller"
import { callModel, type CallModel } from "./model"
import { t } from "./words"

/** How long a new session's prompt is waited for, and how often it is looked for. */
const PROMPT_WAIT = 2_000
const PROMPT_LOOK = 25

export function currentSession(context: Plugin.Context) {
  const route = context.ui.router.current()
  return route.type === "session" ? route.sessionID : undefined
}

/**
 * For unattended UI tests, with OPENCODE_SAYSO_AUTOSTART set: calls once a session is on screen.
 * Returns how to give up waiting.
 */
export function startUnattended(context: Plugin.Context, start: () => Promise<void>) {
  if (!process.env.OPENCODE_SAYSO_AUTOSTART) return () => {}
  const look = setInterval(() => {
    if (!currentSession(context)) return
    clearInterval(look)
    void start()
  }, 500)
  return () => clearInterval(look)
}

export function callStarter(context: Plugin.Context, voice: VoiceController, opening: () => void) {
  /** Counts the attempts, and every stop: one that is no longer the latest goes no further. */
  let latest = 0
  let preparing = false
  let gone = false

  const toast = (message: string) => context.ui.toast.show({ title: "Say So", message, variant: "error" })

  /** Until the new session is on screen and its prompt has the keyboard. */
  const promptOf = (sessionID: string, before: unknown, attempt: number) =>
    new Promise<void>((done) => {
      let waited = 0
      const look = setInterval(() => {
        const editor = context.renderer.currentFocusedEditor
        const ready = currentSession(context) === sessionID && editor && editor !== before && !editor.isDestroyed
        waited += PROMPT_LOOK
        if (attempt === latest && !ready && waited < PROMPT_WAIT) return
        clearInterval(look)
        done()
      }, PROMPT_LOOK)
    })

  const newSession = async (model: CallModel | undefined, attempt: number) => {
    const location = context.location ?? context.data.location.default()
    let created: { id: string }
    try {
      created = await context.client.session.create({ location, ...(model ? { model } : {}) })
    } catch (error) {
      if (attempt === latest) toast(`${t("ui.createFailed")}: ${describeError(error)}`)
      return undefined
    }
    if (attempt !== latest) return undefined
    const before = context.renderer.currentFocusedEditor
    context.ui.router.navigate({ type: "session", sessionID: created.id })
    await promptOf(created.id, before, attempt)
    return created.id
  }

  const start = async (voiceName?: string) => {
    const running = voice.active && voice.state.phase !== "reading" && voice.state.phase !== "closing"
    if (gone || preparing || running) return
    const attempt = ++latest
    preparing = true
    try {
      // The model chosen now, before a new session changes what is chosen.
      const model = callModel(context)
      const sessionID = currentSession(context) ?? (await newSession(model, attempt))
      if (attempt !== latest || !sessionID || currentSession(context) !== sessionID) return
      opening()
      await voice.start(sessionID, model, voiceName)
    } catch (error) {
      if (attempt === latest) toast(describeError(error))
    } finally {
      if (attempt === latest) preparing = false
    }
  }

  /** `end`: hanging up, which lets a reading finish, or ending the call at once. */
  const stop = (end = () => voice.hangUp()) => {
    latest++
    preparing = false
    return end()
  }

  return {
    start,
    stop,
    toggle: () => ((voice.active && voice.state.phase !== "closing") || preparing ? stop() : start()),
    /** Ends what is on and starts again with another voice. */
    async again(voiceName: string) {
      if (voice.active || preparing) await stop(() => voice.stop())
      await start(voiceName)
    },
    dispose() {
      gone = true
      latest++
    },
  }
}

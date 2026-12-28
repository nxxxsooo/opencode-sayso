/** Meeting mode's strip above the composer and its start sheet. It starts nothing by itself. */
import ui from "@opencode/ui"

import type { MeetingSheet } from "../../src/shared/meeting"
import { describeError } from "../call/core"
import {
  MeetingError,
  meetingView,
  movingView,
  offerView,
  type MeetingAction,
  type MeetingView,
  type Meetings,
  type Moving,
} from "../meeting"
import { FPS, buddy } from "./buddy"
import {
  buttonRow,
  character,
  errorFigure,
  framed,
  headRow,
  messageText,
  noteText,
  press,
  stripFrame,
  textButton,
} from "./strip"

const SHEET = "meeting-start"

export interface MeetingViewActions {
  goTo(sessionID: string): void
  complain(message: string): void
  /** Stops whatever is being read aloud. */
  quiet(): void
  /** A call can be had in the meeting's place. */
  switchable(): boolean
  switchToCall(): void
  /** Sits in on a meeting in the conversation on screen. */
  sitIn(): void
  /** The recording the strip may offer to sit in on, if it may offer one here. */
  offer(sessionID: string | undefined): { id: string; title: string } | undefined
  /** Offers that recording no more. */
  dismissOffer(id: string): void
}

const line = (key: string, name: string, value: string) =>
  ui.row({ key, w: "full", gap: 12, align: "center", py: 6 }, [
    ui.box({ w: 100 }, [ui.text(name, { size: 12, color: "text-weak", wrap: true })]),
    ui.col({ grow: 1, shrink: true, minW: 0 }, [
      ui.text(value, { w: "full", size: 13, weight: "medium", color: "text-strong", truncate: true }),
    ]),
  ])

const note = (text: string, color: SemanticToken) =>
  ui.text(text, { w: "full", size: 12, lineHeight: 17, color, wrap: true, pt: 8 })

function figure(view: View, shown: MeetingView, frame: number) {
  if (shown.indicator === "error") return errorFigure()
  // No sound is heard here: the character listens calmly, and moves only while a cue is thought up.
  const shapes = buddy({ pose: shown.indicator, muted: false, dark: view.dark }, 0, frame)
  return character(shapes, shown.title, shown.help)
}

export function createMeetingViews(ctx: WindowContext, meetings: Meetings, actions: MeetingViewActions) {
  const I18n = ctx.GetService("I18n")
  const Dialog = ctx.GetService("Dialog")
  const changed = ctx.CreateSignal()
  const t = (key: string, variables?: Record<string, string | number>) => I18n.T(key, variables)

  /** The explanation sheet that is open, and what its button does. */
  let sheet: { sessionID: string; directory: string; data?: MeetingSheet; error?: string; go(): void } | undefined

  const offs = [
    meetings.onChange(() => changed.Fire()),
    (() => {
      const connection = I18n.Changed.Connect(() => changed.Fire())
      return () => connection.Disconnect()
    })(),
  ]
  // The clock, and the age of the cue.
  const ticking = setInterval(() => {
    if (meetings.live()) changed.Fire()
  }, 1_000)

  const refusalText = (error: unknown) => {
    const why = error instanceof MeetingError ? error.why : undefined
    const detail = describeError(error)
    if (!why) return detail
    const said = t(`meeting.refused.${why}`)
    return detail && detail !== why ? `${said} (${detail})` : said
  }

  const guarded = (run: () => Promise<unknown>) => () =>
    void run().catch((error: unknown) => actions.complain(refusalText(error)))

  async function load() {
    const open = sheet
    if (!open) return
    try {
      const data = await meetings.sheet(open.sessionID, open.directory)
      if (sheet !== open) return
      open.data = data
    } catch (error) {
      if (sheet !== open) return
      open.error = refusalText(error)
    }
    changed.Fire()
  }

  /** What is explained before the first meeting ever. */
  function ask(sessionID: string, directory: string, go: () => void) {
    sheet = { sessionID, directory, go }
    changed.Fire()
    Dialog.Open(SHEET)
    void load()
  }

  const words = () => ({
    me: t("meeting.words.me"),
    them: t("meeting.words.them"),
    warn: t("meeting.kind.warn"),
    ask: t("meeting.kind.ask"),
    say: t("meeting.kind.say"),
    cue: t("meeting.words.cue"),
    minutes: t("meeting.words.minutes"),
  })

  /** Starts it, with the strip already saying so; `mine` where the strip has been saying it. */
  async function start(sessionID: string, directory: string, mine?: Moving) {
    actions.quiet()
    try {
      await meetings.start(mine ?? meetings.move("meeting", sessionID, directory), words(), !!mine)
    } catch (error) {
      actions.complain(refusalText(error))
    }
  }

  function sheetView(view: View) {
    const open = sheet
    const data = open?.data
    const model = data?.model
    // A call that is on gives way.
    const refused = data?.refusal === "call" ? undefined : data?.refusal
    return ui.col({ key: "opencode-sayso-meeting-sheet", w: "full", px: 20, pt: 16, pb: 16, gap: 2 }, [
      ui.text(t("meeting.sheet.title"), { size: 15, weight: "medium", color: "text-strong" }),
      data
        ? ui.col({ key: "lines", w: "full" }, [
            line("conversation", t("meeting.sheet.conversation"), data.title || t("ui.otherSession")),
            model ? line("model", t("meeting.sheet.sentTo"), `${model.name} · ${model.host ?? model.provider}`) : null,
            ui.box({ w: "full", h: 1, fill: "border-weak", my: 6 }),
            ui.text(t("meeting.sheet.tell"), { size: 12, color: "text-weak" }),
            ui.text(t("meeting.sheet.script"), {
              w: "full",
              size: 13,
              lineHeight: 20,
              color: "text-strong",
              wrap: true,
              selectable: true,
            }),
            note(t("meeting.sheet.note"), "text-weak"),
          ])
        : open?.error
          ? null
          : ui.row({ key: "wait", w: "full", py: 24, justify: "center" }, [ui.loader({})]),
      refused ? note(t(`meeting.refused.${refused}`), "status-danger") : null,
      open?.error ? note(open.error, "status-danger") : null,
      ui.row({ w: "full", gap: 8, justify: "end", align: "center", pt: 12 }, [
        ui.button({
          key: "opencode-sayso-meeting-cancel",
          text: t("ui.cancel"),
          variant: "ghost",
          onPress: press(view, () => Dialog.Close()),
        }),
        ui.button({
          key: "opencode-sayso-meeting-start",
          text: t("meeting.sheet.start"),
          variant: "contrast",
          disabled: !data || !model || !!refused,
          onPress: press(view, () => {
            Dialog.Close()
            open?.go()
          }),
        }),
      ]),
    ])
  }

  const dialog = ctx.AddDialog({
    id: SHEET,
    title: t("meeting.sheet.title"),
    size: "normal",
    render: (view) => {
      changed.Version()
      return sheetView(view)
    },
  })

  function control(view: View, sessionID: string, action: MeetingAction, offered?: string) {
    const key = `opencode-sayso-meeting-${action}`
    const label = t(`meeting.action.${action}`)
    const run: Record<MeetingAction, () => void> = {
      go: () => actions.goTo(sessionID),
      call: () => actions.switchToCall(),
      cancel: () => meetings.arrived(),
      sitIn: () => actions.sitIn(),
      quiet: () => offered && actions.dismissOffer(offered),
      end: () => end(sessionID),
      cue: guarded(() => meetings.cue(sessionID)),
      retry: guarded(() => meetings.retry(sessionID)),
      back: guarded(() => meetings.retry(sessionID)),
      record: guarded(() => meetings.record(sessionID)),
      still: guarded(() => meetings.retry(sessionID)),
      minutes: () => end(sessionID),
      dismiss: guarded(() => meetings.end(sessionID, false)),
      close: guarded(() => meetings.end(sessionID, false)),
    }
    // The call's two icons; the rest are answers to a message, where words matter.
    if (action === "close" || action === "quiet") return framed(view, key, "close-small", label, run[action])
    if (action === "call") return framed(view, key, "outline-wave-audio", label, run.call)
    if (action === "cue") return framed(view, key, "cue", label, run.cue)
    if (action === "end") return framed(view, key, "hang-up", label, run.end, { kind: "hangUp", ink: "status-danger" })
    const strong = ["go", "retry", "record", "minutes", "sitIn"].includes(action)
    return textButton(view, key, label, run[action], strong ? { variant: "neutral" } : {})
  }

  const end = (sessionID: string) => guarded(() => meetings.end(sessionID, true))()

  /** Draws the next frame of the character at work, once this one has been asked for. */
  let next: ReturnType<typeof setTimeout> | undefined

  function strip(view: View, props: { sessionId?: string }) {
    const sessionID = props.sessionId
    const moving = meetings.moving()
    const state = moving ? undefined : meetings.shown(sessionID)
    const offered = moving || state ? undefined : actions.offer(sessionID)
    const animated = !!(moving || state?.thinking) && !view.reducedMotion
    const frame = animated ? Math.floor((Date.now() * FPS) / 1000) : 0
    clearTimeout(next)
    if (animated) next = setTimeout(() => changed.Fire(), 1000 / FPS)
    return view.Memo(
      "opencode-sayso-meeting",
      `${changed.Version()}:${sessionID}:${view.dark}:${frame}:${offered?.id}:${actions.switchable()}`,
      () => {
        const shown = moving
          ? movingView(moving, sessionID, t)
          : state
            ? meetingView({
                state,
                sessionID,
                now: Date.now(),
                nothingNew: meetings.nothingNew(state.sessionID),
                switchable: actions.switchable(),
                t,
              })
            : offered
              ? offerView(offered, t)
              : undefined
        if (!shown) return null
        const about = moving?.sessionID ?? state?.sessionID ?? ""
        const buttons = buttonRow(shown.actions.map((action) => control(view, about, action, offered?.id)))
        const { cue } = shown
        return stripFrame(view, "opencode-sayso-meeting-strip", shown.tone, t("meeting.sheet.title"), [
          cue
            ? ui.row({ key: "opencode-sayso-meeting-words", w: "full", gap: 8, align: "end" }, [
                ui.col({ shrink: true, minW: 0 }, [
                  ui.text(cue.text, {
                    key: "opencode-sayso-meeting-line",
                    size: cue.dim ? 13 : 15,
                    lineHeight: cue.dim ? 18 : 22,
                    weight: cue.dim ? "regular" : "medium",
                    color: cue.dim ? "text-weak" : "text-strong",
                    wrap: true,
                    selectable: true,
                    help: cue.late ? t("meeting.late") : undefined,
                  }),
                ]),
                ui.text(cue.age, { size: 12, color: "text-weak", noWrap: true }),
              ])
            : null,
          headRow(
            figure(view, shown, frame),
            { text: shown.title, tone: shown.tone, help: shown.help },
            shown.detail && !shown.important ? noteText(shown.detail, shown.help ?? shown.detail) : null,
            shown.important ? null : buttons,
          ),
          shown.important && shown.detail ? messageText(shown.detail) : null,
          shown.important ? buttons : null,
        ])
      },
    )
  }

  return {
    ask,
    start,
    strip,
    end,
    dispose() {
      clearInterval(ticking)
      clearTimeout(next)
      for (const off of offs) off()
      dialog.Withdraw()
    },
  }
}

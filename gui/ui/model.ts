/**
 * What each view shows for a call state, as plain data: no host nodes, so it can be tested
 * outside the app.
 */
import { onLocal } from "../call/core"
import type { CallState, Entry, Stage, TaskStatus } from "../call/core"
import { fallbackText } from "../settings"
import { VOICES, voiceName } from "../voices"

export type Translate = (key: string, variables?: Record<string, string | number>) => string
export type CanCall = { ok: true } | { ok: false; reason: string }
export type Tone = "neutral" | "success" | "warning" | "danger"

/** One voice as a card shows it. */
export interface VoiceCard {
  id: string
  name: string
  /** A few words on its character. */
  line?: string
  /** Why it cannot be chosen. */
  unusable?: string
  selected: boolean
  /** Unset where it cannot be tried. */
  preview?: "idle" | "loading" | "playing"
}

/** Grok's voices as cards. Trying one would cost quota, so there is no play button. */
export const grokCards = (chosen: string, t: Translate): VoiceCard[] =>
  VOICES.map((id) => ({ id, name: voiceName(id), line: t(`ui.tone.${id}`), selected: id === chosen }))

export type ButtonKind = "idle" | "connecting" | "live" | "closing" | "unavailable"

export interface ButtonView {
  kind: ButtonKind
  label: string
  help: string
  disabled: boolean
}

const buttonState = (kind: ButtonKind, label: string, help = label, disabled = false): ButtonView => ({
  kind,
  label,
  help,
  disabled,
})

/** `elsewhere` is the title of the call's session, when it is not the composer's own. */
export function buttonView(state: CallState, can: CanCall, t: Translate, elsewhere?: string) {
  // A call that is connecting again is a call: the button ends it, it does not cancel a start.
  if (state.phase === "connecting")
    return buttonState("connecting", t(state.reconnecting ? "ui.hangUpHelp" : "ui.cancelConnecting"))
  if (state.phase === "live")
    return buttonState("live", elsewhere ? t("ui.hangUpElsewhere", { session: elsewhere }) : t("ui.hangUpHelp"))
  if (state.phase === "closing") return buttonState("closing", t("ui.ending"), t("ui.ending"), true)
  if (!can.ok) {
    const label = t("ui.unavailable", { reason: can.reason })
    return buttonState("unavailable", label, label, true)
  }
  return buttonState("idle", t("ui.start"))
}

/** The server's activity labels (`toolLabel` and the voice tools), by catalog key. */
export const ACTIVITIES: Record<string, string> = {
  working: "ui.activity.working",
  thinking: "ui.activity.thinking",
  "reading files": "ui.activity.reading",
  "writing a file": "ui.activity.writing",
  "editing code": "ui.activity.editing",
  "running a command": "ui.activity.running",
  "searching the code": "ui.activity.searching",
  "looking for files": "ui.activity.finding",
  "browsing files": "ui.activity.browsing",
  "reading a web page": "ui.activity.fetching",
  "searching the web": "ui.activity.web",
  "working with a subagent": "ui.activity.subagent",
  "updating its plan": "ui.activity.planning",
  "loading a skill": "ui.activity.skill",
  "handing work to OpenCode": "ui.activity.handing",
  "checking on OpenCode": "ui.activity.checking",
  "reading the session": "ui.activity.readingSession",
  "stopping OpenCode": "ui.activity.stopping",
  "checking permissions": "ui.activity.permissions",
  "ending the call": "ui.activity.hangingUp",
}

export function activityText(label: string, t: Translate) {
  if (Object.prototype.hasOwnProperty.call(ACTIVITIES, label)) return t(ACTIVITIES[label])
  return label.indexOf("using ") === 0 ? t("ui.activity.using", { tool: label.slice(6) }) : label
}

export type StripAction =
  | "meeting"
  | "keep"
  | "goToCall"
  | "send"
  | "discard"
  | "stop"
  | "mute"
  | "more"
  | "transcript"
  | "hangUp"
  | "cancel"
  | "retry"
  | "settings"
  | "dismiss"
/** `mic` and `voice` move with that level; `work` is the session busy with nothing read; `flat` is still. */
export type Indicator = "busy" | "mic" | "voice" | "work" | "flat" | "error"

export interface StripView {
  tone: Tone
  indicator: Indicator
  title: string
  detail?: string
  help?: string
  /** The detail names the engine and the voice, and opens the voices. */
  voices?: boolean
  /** The detail is what the user said. */
  words?: boolean
  /** A message the user has to act on: it may wrap. */
  important: boolean
  muted: boolean
  actions: StripAction[]
}

/** How long a direct call says where the words go, before the second line names who is on it. */
export const INTRO_MS = 6_000

/** How long the strip shows words that were left out; the transcript keeps them. */
export const LEFT_MS = 8_000

/** How long the strip names where a message went that is not on screen. */
export const SENT_MS = 8_000

export interface StripInput {
  state: CallState
  stage: Stage
  /** The session whose composer the strip sits above; none on a new session's draft. */
  sessionID: string | undefined
  sessionTitle: string | undefined
  can: CanCall
  now: number
  /** The strip is on a new session's page. */
  page?: boolean
  /** The title of the session the last message went to. */
  sentTitle?: string
  dismissed: boolean
  /** There is another engine to choose, which a failed call may want. */
  offerEngine?: boolean
  /** The interface can stop a reading. */
  canStop?: boolean
  /** The session shown is on another server, which a call cannot reach. */
  remote?: boolean
  /** Push to talk is on: the space bar talks. */
  talkKey?: boolean
  /** A meeting can be sat in on in the call's place. */
  switchable?: boolean
  t: Translate
}

/** The name of the voice that reads on a direct call: on the local engine, never one of Grok's. */
export const readerName = (state: CallState, chosen: string = VOICES[0]) =>
  onLocal(state) ? (state.using?.voice ?? state.voice ?? "") : voiceName(state.voice ?? chosen)

export function stripView(input: StripInput): StripView | null {
  const { state, stage, t } = input
  if (state.phase === "idle" || (state.phase === "error" && input.dismissed)) return null
  // A direct call belongs to whichever session is on screen: it is never somewhere else.
  const direct = state.mode === "direct"
  const elsewhere = !direct && !!state.sessionID && state.sessionID !== input.sessionID
  const where = elsewhere ? t("ui.elsewhere", { session: input.sessionTitle || t("ui.otherSession") }) : undefined
  const go: StripAction[] = elsewhere ? ["goToCall"] : []
  const view = (part: Partial<StripView> & { title: string }): StripView => ({
    tone: "neutral",
    indicator: "flat",
    important: false,
    muted: state.muted,
    actions: go,
    ...part,
  })

  if (state.phase === "error") {
    return view({
      tone: "danger",
      indicator: "error",
      title: t("failed"),
      detail: state.error,
      important: true,
      actions: [
        ...go,
        ...(input.can.ok ? (["retry"] as const) : []),
        ...(input.offerEngine ? (["settings"] as const) : []),
        "transcript",
        "dismiss",
      ],
    })
  }
  if (state.phase === "closing") return view({ indicator: "busy", title: t("ui.ending"), detail: where, actions: go })
  // The way to a meeting is first, so that no other button moves as it comes and goes, and it
  // is left out while words are on their way, which then have its room.
  const meeting: StripAction[] = input.switchable && !state.draft ? ["meeting"] : []
  if (state.hungUp)
    return view({
      indicator: "voice",
      title: t("ui.finishingReading"),
      detail: where ?? t("ui.finishingDetail"),
      actions: [...meeting, ...go, "stop"],
    })
  if (state.phase === "connecting") {
    const asking = state.asking
    // The connection to Grok dropped in the middle of the call and is being made again.
    if (state.reconnecting && !asking)
      return view({
        tone: "warning",
        indicator: "busy",
        title: t("ui.reconnecting"),
        detail: where ?? t("ui.reconnectingDetail"),
        actions: [...go, "more", "mute", "hangUp"],
      })
    return view({
      tone: asking ? "warning" : "neutral",
      indicator: "busy",
      title: asking ? t("ui.permission") : t("ui.connecting"),
      detail: asking
        ? t("microphoneAsking", { app: asking })
        : (where ?? t(onLocal(state) ? "ui.connectingLocalDetail" : "ui.connectingDetail")),
      important: !!asking,
      actions: [...go, "cancel"],
    })
  }

  const beingRead = direct && (stage === "speaking" || !!state.replaying)
  const stop: StripAction[] = beingRead && input.canStop ? ["stop"] : []
  // The menu is leftmost, so that it is never between two of the call's controls, and the last two keep their places.
  const actions: StripAction[] = [...go, "more", ...stop, "mute", "hangUp"]
  if (state.noInput !== undefined && !state.muted) {
    return view({
      tone: "warning",
      title: t("ui.noInput"),
      detail: where ?? t("noInput", { device: state.noInput }),
      important: true,
      actions,
    })
  }

  // No session could be made for what was said: it is kept until it is sent again, muted or not.
  if (direct && state.draft?.reason === "failed")
    return view({
      tone: "warning",
      title: t("ui.createFailed"),
      detail: [state.draft.detail, t("ui.parkedDetail", { text: state.draft.text })].filter(Boolean).join(" · "),
      important: true,
      actions: ["send", "discard", ...actions],
    })

  // What the user is saying on a direct call, and after it what is about to be sent.
  // In sight while muted too: it goes as the push to talk key is let go, or it waits to be sent.
  const draft = direct ? state.draft : undefined
  if (draft && draft.state === "parked")
    return view({
      tone: "warning",
      title: t("ui.parked"),
      detail: t("ui.parkedDetail", { text: draft.text }),
      important: true,
      actions: ["discard", ...actions],
    })
  if (draft && (draft.text || draft.state === "holding"))
    return view({
      tone: draft.state === "muted" ? "warning" : "success",
      indicator: draft.state === "muted" ? "flat" : "mic",
      title: t(draft.state === "muted" ? "ui.heldMuted" : draft.state === "holding" ? "ui.holding" : "ui.hearing"),
      detail: draft.text || undefined,
      words: !!draft.text,
      actions: draft.text ? ["send", "discard", ...actions] : actions,
    })

  // Others talk all the time in some rooms: this passes by itself.
  const left = direct && state.leftOut && input.now - state.leftOut.at < LEFT_MS ? state.leftOut : undefined
  if (left) return view({ title: t("ui.leftOut"), detail: left.text, words: true, actions: ["keep", ...actions] })

  const speaking = stage === "speaking"
  // Muted reads the same from muting to unmuting; that Grok is speaking shows in the indicator.
  const waiting = state.muted && !!input.talkKey
  const title = waiting
    ? t("ui.pushWaiting")
    : state.muted
      ? t("ui.muted")
      : speaking && direct
        ? t("ui.reading", { voice: readerName(state) })
        : t(speaking ? "ui.speaking" : stage === "thinking" ? "ui.thinking" : "ui.listening")
  let detail = where
  let voices = false
  if (!detail) {
    // Words never go to a session that is not on screen without saying which.
    if (direct && state.sent && state.sent.sessionID !== input.sessionID && input.now - state.sent.at < SENT_MS)
      detail = t("ui.sentTo", { session: input.sentTitle || t("ui.otherSession") })
    else if (direct && input.remote && !speaking) detail = t("ui.remoteDetail")
    else if (direct && input.page && !speaking) detail = t("ui.newPageDetail")
    else if (direct && !input.sessionID && !speaking) detail = t("ui.noSessionDetail")
    else if (state.using?.switching) detail = t("ui.switching", { engine: state.using.switching })
    else if (state.told) detail = t(state.told)
    else if (state.missed) detail = t("ui.missed")
    else if (state.note) detail = fallbackText(state.note, t)
    else if (state.using?.loading) detail = t("ui.voiceLoading", { voice: state.using.loading })
    else if (state.mainActivity) detail = t("ui.opencode", { activity: activityText(state.mainActivity, t) })
    else if (state.voiceActivity) detail = activityText(state.voiceActivity, t)
    else if (state.muted && !waiting)
      detail = direct ? t("ui.mutedDirect", { voice: readerName(state) }) : t("ui.mutedDetail")
    else if (speaking) detail = t("ui.speakingDetail")
    else if (direct && !waiting) {
      voices = !!state.using && input.now - state.liveAt >= INTRO_MS
      // "Local" would say that speech stays here.
      const away = state.using?.toXai ? t("ui.toXai") : undefined
      detail = voices
        ? [state.using!.engine, state.using!.voice, away].filter(Boolean).join(" · ")
        : [t("ui.listeningDirect"), away].filter(Boolean).join(" · ")
    } else if (!waiting) detail = t(stage === "thinking" ? "ui.thinkingDetail" : "ui.listeningDetail")
    if (state.queued) detail = [detail, t("ui.queued", { count: state.queued })].filter(Boolean).join(" · ")
  }
  return view({
    tone: state.muted ? "warning" : speaking ? "neutral" : stage === "thinking" ? "neutral" : "success",
    indicator: speaking ? "voice" : state.muted ? "flat" : stage === "thinking" || state.mainActivity ? "work" : "mic",
    title,
    detail,
    ...(voices ? { voices } : {}),
    // A whole sentence, which is not to be cut off.
    ...(state.told && detail?.startsWith(t(state.told)) ? { important: true } : {}),
    // Why, for as long as the call lasts.
    help: state.fallbacks?.length
      ? state.fallbacks
          // The reason a speech output or a recognizer failed is its address and its error: that is for the log.
          .map((each) => (each.list !== "engines" ? fallbackText(each, t) : `${fallbackText(each, t)}: ${each.reason}`))
          .join("\n")
      : undefined,
    actions: [...meeting, ...actions],
  })
}

/** What is done with the words themselves. */
const WORD_ACTIONS = new Set<StripAction>(["keep", "send", "discard"])

/**
 * A narrow window has no room for the user's words between the title and the buttons. They take a
 * line of their own with what is done with them, above the title's, which so stays where it is.
 */
export function stripLines(shown: StripView, narrow: boolean) {
  // Where there is a "More" menu, a narrow window has the way to a meeting in there.
  const menued = narrow && shown.actions.includes("more") && shown.actions.includes("meeting")
  const all = menued ? shown.actions.filter((action) => action !== "meeting") : shown.actions
  if (!narrow || !shown.words) return { words: [], actions: all, menued }
  return {
    words: all.filter((action) => WORD_ACTIONS.has(action)),
    actions: all.filter((action) => !WORD_ACTIONS.has(action)),
    above: shown.detail,
    menued,
  }
}

export type EntryItem = "edit" | "remove"

/** What an entry's menu on the settings page offers. */
export function entryMenu(can: { kept?: boolean }, t: Translate) {
  const item = (id: EntryItem, key: string) => ({ id, title: t(key), enabled: true })
  // A voice whose files are there would be listed again at once.
  return [item("edit", "page.edit"), ...(can.kept ? [] : [item("remove", "page.remove")])]
}

export type MineItem = "again" | "try" | "remove"

/** What can be done with a voice that is read in. */
export function mineMenu(t: Translate) {
  const item = (id: MineItem, key: string) => ({ id, title: t(key), enabled: true })
  return [item("again", "page.mine.again"), item("try", "page.mine.try"), item("remove", "page.remove")]
}

export type MoreItem = "meeting" | "again" | "voice" | "transcript" | "restart" | "settings"

/** What the strip's "More" menu offers. */
export function moreMenu(can: { again: boolean; direct: boolean; start: boolean; meeting?: boolean }, t: Translate) {
  const item = (id: MoreItem, key: string, icon: string, enabled = true) => ({ id, title: t(key), icon, enabled })
  return [
    ...(can.meeting ? [item("meeting", "ui.toMeeting", "listen")] : []),
    ...(can.again ? [item("again", "ui.replay", "outline-rotate-clockwise")] : []),
    item("voice", "ui.voices", "outline-wave-audio"),
    item("transcript", "ui.menuTranscript", "speech-bubble"),
    // A direct call has no history of its own to leave behind.
    ...(can.direct ? [] : [item("restart", "ui.menuRestart", "refresh", can.start)]),
    item("settings", "ui.menuSettings", "settings-gear"),
  ]
}

/**
 * Whether the transcript panel offers a new call without history: only a conversation has one to
 * leave behind. Before the window's first call the mode is not known, and it is not offered.
 */
export const offersFresh = (state: Pick<CallState, "mode">) => state.mode === "conversation"

/** The next displayed level: it rises at once and falls slowly, as a level meter does. */
export function smooth(previous: number, level: number) {
  const next = level > previous ? level : previous * 0.7 + level * 0.3
  return next < 0.01 ? 0 : Math.min(1, next)
}

export type TranscriptItem =
  | { key: string; type: "divider"; text: string; dim: boolean }
  | { key: string; type: "user" | "assistant"; text: string; speaker: string; dim: boolean; final: boolean }
  | {
      key: string
      type: "task"
      text: string
      status: TaskStatus
      statusLabel: string
      detail?: string
      dim: boolean
    }
  | { key: string; type: "notice"; text: string; tone: "info" | "error"; dim: boolean; keep?: string }

const STATUS: Record<TaskStatus, string> = {
  queued: "ui.taskQueued",
  running: "ui.taskRunning",
  done: "ui.taskDone",
  failed: "ui.taskFailed",
  cancelled: "ui.taskCancelled",
}

const past = (entry: Entry) => (entry.kind === "user" || entry.kind === "assistant") && !!entry.past

/**
 * `reader` names the voice of a direct call, which only reads the session's answers aloud.
 * `callID` is the call that is on: only its left-out words can still be sent.
 */
export function transcriptItems(
  entries: readonly Entry[],
  t: Translate,
  reader?: string,
  callID?: string,
): TranscriptItem[] {
  const items: TranscriptItem[] = []
  let earlier = false
  let divided = false
  for (const entry of entries) {
    const dim = past(entry)
    if (dim && !earlier) {
      earlier = true
      items.push({ key: "earlier", type: "divider", text: t("ui.earlier"), dim: true })
    }
    if (!dim && earlier && !divided) {
      divided = true
      items.push({ key: "current", type: "divider", text: t("ui.thisCall"), dim: false })
    }
    if (entry.kind === "task") {
      items.push({
        key: entry.id,
        type: "task",
        text: entry.text,
        status: entry.status,
        statusLabel: t(STATUS[entry.status]),
        detail: entry.detail,
        dim,
      })
    } else if (entry.kind === "notice") {
      const keep = callID && entry.keep?.callID === callID ? entry.keep.id : undefined
      items.push({ key: entry.id, type: "notice", text: entry.text, tone: entry.tone, dim, ...(keep ? { keep } : {}) })
    } else {
      items.push({
        key: entry.id,
        type: entry.kind,
        text: entry.text,
        speaker: entry.kind === "user" ? t("ui.you") : (reader ?? t("ui.grok")),
        dim,
        final: entry.final,
      })
    }
  }
  return items
}

/** A paragraph that opens with the mark, as the server looks for it. */
export const marked = (text: string | undefined) => /^[\s>*_]*🔊/mu.test(text ?? "")

/** A call that is connecting again is still a call: what is asked of it is read once it is back. */
export const reading = (state: Pick<CallState, "phase" | "mode" | "reconnecting">) =>
  state.mode === "direct" && (state.phase === "live" || (state.phase === "connecting" && !!state.reconnecting))

/** The answer that "Read again" means: the last one with a passage marked to be read. */
export const lastMarked = (turns: readonly { role: string; messageId: string; text?: string }[]) =>
  turns.findLast((turn) => turn.role === "assistant" && marked(turn.text))?.messageId

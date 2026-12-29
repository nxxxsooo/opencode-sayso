/**
 * What each view shows for a call state, as plain data: no host nodes, so it can be tested
 * outside the app.
 */
import { OPEN_WITHIN, audible, connecting, onLocal, queuedTasks } from "../call/core"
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

export function buttonView(state: CallState, can: CanCall, t: Translate) {
  // A call that is connecting again is a call: the button ends it, it does not cancel a start.
  if (state.phase === "connecting") return buttonState("connecting", t("ui.cancelConnecting"))
  if (state.phase === "reconnecting") return buttonState("connecting", t("ui.hangUpHelp"))
  if (audible(state)) return buttonState("live", t("ui.hangUpHelp"))
  if (state.phase === "closing") return buttonState("closing", t("ui.ending"), t("ui.ending"), true)
  if (!can.ok) {
    const label = t("ui.unavailable", { reason: can.reason })
    return buttonState("unavailable", label, label, true)
  }
  return buttonState("idle", t("ui.start"))
}

/** The server's activity labels (`toolLabel` and the start and thinking of a run), by catalog key. */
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
}

export function activityText(label: string, t: Translate) {
  if (Object.prototype.hasOwnProperty.call(ACTIVITIES, label)) return t(ACTIVITIES[label])
  return label.indexOf("using ") === 0 ? t("ui.activity.using", { tool: label.slice(6) }) : label
}

export type StripAction =
  | "meeting"
  | "keep"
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
  /** The desktop's characters tell the title: it is not written out. */
  quiet?: boolean
  detail?: string
  help?: string
  /** The detail names the engine and the voice. */
  voices?: boolean
  /** The user's words are on their way: they go at `until`, or as soon as they can. */
  sending?: { until?: number }
  /** The detail is what the user said. */
  words?: boolean
  /** A message the user has to act on: it may wrap. */
  important: boolean
  muted: boolean
  /** The user is speaking. */
  talking: boolean
  /** The session is at work. */
  working: boolean
  actions: StripAction[]
}

/** How long a call says where the words go, before the second line names who is on it. */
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
  /** The desktop's two characters show who speaks, so no words are spent on that. */
  characters?: boolean
  t: Translate
}

/** The name of the voice that reads: on the local engine, never one of Grok's. */
export const readerName = (state: CallState, chosen: string = VOICES[0]) =>
  onLocal(state) ? (state.using?.voice ?? state.voice ?? "") : voiceName(state.voice ?? chosen)

export function stripView(input: StripInput): StripView | null {
  const { state, stage, t } = input
  if (state.phase === "idle" || (state.phase === "error" && input.dismissed)) return null
  const view = (part: Partial<StripView> & { title: string }): StripView => ({
    tone: "neutral",
    indicator: "flat",
    important: false,
    muted: state.muted,
    talking: !state.muted && state.draft?.state === "speaking",
    working: !!state.mainActivity,
    actions: [],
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
        ...(input.can.ok ? (["retry"] as const) : []),
        ...(input.offerEngine ? (["settings"] as const) : []),
        "transcript",
        "dismiss",
      ],
    })
  }
  if (state.phase === "closing") return view({ indicator: "busy", title: t("ui.ending") })
  // The way to a meeting is first, so that no other button moves as it comes and goes, and it
  // is left out while words are on their way, which then have its room.
  const meeting: StripAction[] = input.switchable && !state.draft ? ["meeting"] : []
  if (state.phase === "reading")
    return view({
      indicator: "voice",
      title: t("ui.finishingReading"),
      detail: t("ui.finishingDetail"),
      actions: [...meeting, "stop"],
    })
  if (connecting(state)) {
    const asking = state.asking
    // The connection to Grok dropped in the middle of the call and is being made again.
    if (state.phase === "reconnecting" && !asking)
      return view({
        tone: "warning",
        indicator: "busy",
        title: t("ui.reconnecting"),
        detail: t("ui.reconnectingDetail"),
        actions: ["more", "mute", "hangUp"],
      })
    return view({
      tone: asking ? "warning" : "neutral",
      indicator: "busy",
      title: asking ? t("ui.permission") : t("ui.connecting"),
      detail: asking
        ? t("microphoneAsking", { app: asking })
        : t(onLocal(state) ? "ui.connectingLocalDetail" : "ui.connectingDetail"),
      important: !!asking,
      actions: ["cancel"],
    })
  }

  const beingRead = stage === "speaking" || !!state.replaying
  const stop: StripAction[] = beingRead && input.canStop ? ["stop"] : []
  // The menu is leftmost, so that it is never between two of the call's controls, and the last two keep their places.
  const actions: StripAction[] = ["more", ...stop, "mute", "hangUp"]
  if (state.noInput !== undefined && !state.muted) {
    return view({
      tone: "warning",
      title: t("ui.noInput"),
      detail: t("noInput", { device: state.noInput }),
      important: true,
      actions,
    })
  }

  // No session could be made for what was said: it is kept until it is sent again, muted or not.
  if (state.draft?.reason === "failed")
    return view({
      tone: "warning",
      title: t("ui.createFailed"),
      detail: [state.draft.detail, t("ui.parkedDetail", { text: state.draft.text })].filter(Boolean).join(" · "),
      important: true,
      actions: ["send", "discard", ...actions],
    })

  // What the user is saying, and after it what is about to be sent.
  // In sight while muted too: it goes as the push to talk key is let go, or it waits to be sent.
  const draft = state.draft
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
      // While they wait to go, the desktop's send button says so, where there are words to send.
      quiet: input.characters && (draft.state === "speaking" || (draft.state === "holding" && !!draft.text)),
      ...(input.characters && draft.state === "holding" ? { sending: { until: draft.until } } : {}),
      detail: draft.text || undefined,
      words: !!draft.text,
      actions: draft.text ? ["send", "discard", ...actions] : actions,
    })

  // Others talk all the time in some rooms: this passes by itself.
  const left = state.leftOut && input.now - state.leftOut.at < LEFT_MS ? state.leftOut : undefined
  if (left) return view({ title: t("ui.leftOut"), detail: left.text, words: true, actions: ["keep", ...actions] })

  const speaking = stage === "speaking"
  // Muted reads the same from muting to unmuting; that an answer is being read shows in the indicator.
  const waiting = state.muted && !!input.talkKey
  const title = waiting
    ? t("ui.pushWaiting")
    : state.muted
      ? t("ui.muted")
      : speaking
        ? t("ui.reading", { voice: readerName(state) })
        : t("ui.listening")
  // The passage that is sounding, as far as the transcript has it.
  const read =
    input.characters && speaking
      ? state.entries.slice(-OPEN_WITHIN).findLast((entry) => entry.kind === "assistant" && !entry.final)
      : undefined
  let detail: string | undefined
  let voices = false
  // Words never go to a session that is not on screen without saying which.
  if (state.sent && state.sent.sessionID !== input.sessionID && input.now - state.sent.at < SENT_MS)
    detail = t("ui.sentTo", { session: input.sentTitle || t("ui.otherSession") })
  else if (input.remote && !speaking) detail = t("ui.remoteDetail")
  else if (input.page && !speaking) detail = t("ui.newPageDetail")
  else if (!input.sessionID && !speaking) detail = t("ui.noSessionDetail")
  else if (state.using?.switching) detail = t("ui.switching", { engine: state.using.switching })
  else if (state.told) detail = t(state.told)
  else if (state.missed) detail = t("ui.missed")
  else if (state.note) detail = fallbackText(state.note, t)
  else if (state.using?.loading) detail = t("ui.voiceLoading", { voice: state.using.loading })
  else if (read?.kind === "assistant") detail = read.text.replace(/\s+/g, " ")
  else if (state.mainActivity) {
    const activity = activityText(state.mainActivity, t)
    // Beside the desktop's characters, the orange one already says who is at work.
    detail = input.characters ? activity.charAt(0).toUpperCase() + activity.slice(1) : t("ui.opencode", { activity })
  } else if (input.characters) {
    // A local voice would suggest that speech stays here.
    if (!state.muted && !speaking && state.using?.toXai) detail = t("ui.toXai")
  } else if (state.muted && !waiting) detail = t("ui.mutedDirect", { voice: readerName(state) })
  else if (speaking) detail = t("ui.speakingDetail")
  else if (!waiting) {
    voices = !!state.using && input.now - state.liveAt >= INTRO_MS
    // "Local" would say that speech stays here.
    const away = state.using?.toXai ? t("ui.toXai") : undefined
    detail = voices
      ? [state.using!.engine, state.using!.voice, away].filter(Boolean).join(" · ")
      : [t("ui.listeningDirect"), away].filter(Boolean).join(" · ")
  }
  const queued = queuedTasks(state.entries)
  if (queued) detail = [detail, t("ui.queued", { count: queued })].filter(Boolean).join(" · ")
  return view({
    tone: state.muted ? "warning" : speaking ? "neutral" : "success",
    indicator: speaking ? "voice" : state.muted ? "flat" : state.mainActivity ? "work" : "mic",
    title,
    quiet: input.characters && !waiting,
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
 * A narrow window has no room for the user's words between the characters and the buttons. They
 * take a line of their own above. What is done with them joins the other buttons, unless a title
 * is written there, which needs that room.
 */
export function stripLines(shown: StripView, narrow: boolean) {
  // Where there is a "More" menu, a narrow window has the way to a meeting in there.
  const menued = narrow && shown.actions.includes("more") && shown.actions.includes("meeting")
  const all = menued ? shown.actions.filter((action) => action !== "meeting") : shown.actions
  if (!narrow || !shown.words) return { words: [], actions: all, menued }
  const words = shown.quiet ? [] : all.filter((action) => WORD_ACTIONS.has(action))
  return {
    words,
    actions: all.filter((action) => !words.includes(action)),
    above: shown.detail,
    menued,
  }
}

/** A character as wide as two: Chinese and Japanese writing and its punctuation. */
const WIDE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]/
/** Half a tooltip line in wide characters, which fits the narrowest window. */
const TIP_COLUMNS = 56

/**
 * A long text as the lines of a tooltip: the host breaks a tooltip only where the text does, and
 * one long line runs off the window. Lines end between words, or between wide characters.
 */
export function tipLines(text: string) {
  const lines = [""]
  let used = 0
  for (const [part] of text
    .replace(/\s+/g, " ")
    .matchAll(new RegExp(`${WIDE.source}|(?:(?!${WIDE.source})\\S)+| `, "g"))) {
    const width = WIDE.test(part) ? 2 : part.length
    if (used && part !== " " && used + width > TIP_COLUMNS) {
      lines.push("")
      used = 0
    }
    if (!used && part === " ") continue
    lines[lines.length - 1] += part
    used += width
  }
  return lines.map((line) => line.trimEnd()).join("\n")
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

export type MoreItem = "meeting" | "again" | "voice" | "transcript" | "settings"

/** What the strip's "More" menu offers. */
export function moreMenu(can: { again: boolean; meeting?: boolean }, t: Translate) {
  const item = (id: MoreItem, key: string, icon: string) => ({ id, title: t(key), icon, enabled: true })
  return [
    ...(can.meeting ? [item("meeting", "ui.toMeeting", "listen")] : []),
    ...(can.again ? [item("again", "ui.replay", "outline-rotate-clockwise")] : []),
    item("voice", "ui.voices", "outline-wave-audio"),
    item("transcript", "ui.menuTranscript", "speech-bubble"),
    item("settings", "ui.menuSettings", "settings-gear"),
  ]
}

/** The next displayed level: it rises at once and falls slowly, as a level meter does. */
export function smooth(previous: number, level: number) {
  const next = level > previous ? level : previous * 0.7 + level * 0.3
  return next < 0.01 ? 0 : Math.min(1, next)
}

export type TranscriptItem =
  | { key: string; type: "user" | "assistant"; text: string; speaker: string; final: boolean }
  | {
      key: string
      type: "task"
      text: string
      status: TaskStatus
      statusLabel: string
      detail?: string
    }
  | { key: string; type: "notice"; text: string; tone: "info" | "error"; keep?: string }

const STATUS: Record<TaskStatus, string> = {
  queued: "ui.taskQueued",
  running: "ui.taskRunning",
  done: "ui.taskDone",
  failed: "ui.taskFailed",
  cancelled: "ui.taskCancelled",
}

/**
 * `reader` names the voice that reads the session's answers aloud.
 * `callID` is the call that is on: only its left-out words can still be sent.
 */
export function transcriptItems(
  entries: readonly Entry[],
  t: Translate,
  reader: string,
  callID?: string,
): TranscriptItem[] {
  const items: TranscriptItem[] = []
  for (const entry of entries) {
    if (entry.kind === "task") {
      items.push({
        key: entry.id,
        type: "task",
        text: entry.text,
        status: entry.status,
        statusLabel: t(STATUS[entry.status]),
        detail: entry.detail,
      })
    } else if (entry.kind === "notice") {
      const keep = callID && entry.keep?.callID === callID ? entry.keep.id : undefined
      items.push({ key: entry.id, type: "notice", text: entry.text, tone: entry.tone, ...(keep ? { keep } : {}) })
    } else {
      items.push({
        key: entry.id,
        type: entry.kind,
        text: entry.text,
        speaker: entry.kind === "user" ? t("ui.you") : reader,
        final: entry.final,
      })
    }
  }
  return items
}

/** A paragraph that opens with the mark, as the server looks for it. */
export const marked = (text: string | undefined) => /^[\s>*_]*🔊/mu.test(text ?? "")

/** A call that is connecting again is still a call: what is asked of it is read once it is back. */
export const reading = (state: Pick<CallState, "phase">) => audible(state) || state.phase === "reconnecting"

/** The answer that "Read again" means: the last one with a passage marked to be read. */
export const lastMarked = (turns: readonly { role: string; messageId: string; text?: string }[]) =>
  turns.findLast((turn) => turn.role === "assistant" && marked(turn.text))?.messageId

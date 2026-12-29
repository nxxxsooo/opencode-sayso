/**
 * What the user can set for calls, how it is kept, and what the settings popover shows of it,
 * as plain data.
 */
import type { CallSettings, Fallback, FollowUp, Setup } from "./call/core"

export interface Settings {
  speed: number
  /** `auto` or a language code Grok lists. */
  language: string
  polish: boolean
  /** The one engine to call with; empty to go by the order of the list. */
  engine: string
  /** Seconds a message is held for you to go on before it is sent. */
  hold: number
  /** Raise a quiet voice at the microphone; what else is quiet is raised with it. */
  autoGain: boolean
  /** Calls start muted, and the key or the space bar opens the microphone. */
  pushToTalk: boolean
  /** While Hex records a meeting, offer to sit in on it. */
  offerMeeting: boolean
}

export type SettingsKey = keyof Settings

export const DEFAULTS: Readonly<Settings> = {
  speed: 1,
  language: "auto",
  polish: false,
  engine: "",
  hold: 1,
  autoGain: false,
  pushToTalk: false,
  offerMeeting: true,
}

/** The engine chosen over the list's order, when there still is one by that id. */
export const chosenEngine = (settings: Pick<Settings, "engine">, setup: Setup | null | undefined) =>
  setup?.engines.find((engine) => engine.id === settings.engine)

/** The engine a call would be on: the one chosen, else the first of the list that is on and ready. */
export const firstEngine = (settings: Pick<Settings, "engine">, setup: Setup | null | undefined) => {
  const on = setup?.engines.filter((engine) => engine.enabled) ?? []
  return chosenEngine(settings, setup) ?? on.find((engine) => engine.ready !== false) ?? on[0]
}

/** What a start is told, and whether the local engine is to be expected at once. */
export const engineStart = (settings: Pick<Settings, "engine">, setup: Setup | null | undefined) => ({
  engine: chosenEngine(settings, setup)?.id,
  expectLocal: !!setup?.local?.ready && firstEngine(settings, setup)?.kind === "local",
})

/**
 * The app's follow-up behaviour, as far as it can be known: the composer shows it only while its
 * session is working, so that at other times what was last seen stands.
 */
export const knownFollowUp = (shown: string | null | undefined, last: FollowUp): FollowUp =>
  shown === "steer" || shown === "queue" ? shown : last

/** How often the composer is looked at: no signal says when its delivery changes. */
const FOLLOW_EVERY = 500

/**
 * Looks at the composer for as long as the window is there, with or without a call, so that a
 * session that worked between two calls is seen. `look` is also for when the screen changes.
 */
export function watchFollowUp(
  shown: () => string | null | undefined,
  saved: { Get(): FollowUp; Set(value: FollowUp): void },
  tell: (followUp: FollowUp) => void,
  every: (run: () => void, ms: number) => () => void,
) {
  const look = () => {
    const known = knownFollowUp(shown(), saved.Get())
    if (known !== saved.Get()) saved.Set(known)
    tell(known)
  }
  return { look, stop: every(look, FOLLOW_EVERY) }
}

export const SPEED = { min: 0.7, max: 1.5, step: 0.1 }

/** Each language by its own name; `auto` is named by the interface. */
export const LANGUAGES: readonly (readonly [code: string, name: string])[] = [
  ["auto", ""],
  ["zh", "中文"],
  ["en", "English"],
  ["ar-EG", "العربية (مصر)"],
  ["ar-SA", "العربية (السعودية)"],
  ["ar-AE", "العربية (الإمارات)"],
  ["bn", "বাংলা"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["hi", "हिन्दी"],
  ["id", "Bahasa Indonesia"],
  ["it", "Italiano"],
  ["ja", "日本語"],
  ["ko", "한국어"],
  ["pt-BR", "Português (Brasil)"],
  ["pt-PT", "Português (Portugal)"],
  ["ru", "Русский"],
  ["es-MX", "Español (México)"],
  ["es-ES", "Español (España)"],
  ["tr", "Türkçe"],
  ["vi", "Tiếng Việt"],
]

export const isVoiceID = (value: string) => /^[a-z0-9_-]{1,40}$/.test(value)

export const HOLD = { min: 0.5, max: 3, step: 0.1 }

export const clampHold = (hold: number) => Math.round(Math.min(HOLD.max, Math.max(HOLD.min, hold)) * 10) / 10

export function clampSpeed(speed: number) {
  return Math.round(Math.min(SPEED.max, Math.max(SPEED.min, speed)) * 10) / 10
}

/** Settings from anything: what is missing or wrong takes its default. */
export function parseSettings(value: unknown): Settings {
  const given = (value && typeof value === "object" ? value : {}) as Partial<Record<SettingsKey, unknown>>
  const { speed, language, polish, engine, hold, autoGain, pushToTalk, offerMeeting } = given
  return {
    speed: typeof speed === "number" && Number.isFinite(speed) ? clampSpeed(speed) : DEFAULTS.speed,
    language: LANGUAGES.some(([code]) => code === language) ? (language as string) : DEFAULTS.language,
    polish: typeof polish === "boolean" ? polish : DEFAULTS.polish,
    engine: typeof engine === "string" ? engine : DEFAULTS.engine,
    hold: typeof hold === "number" && Number.isFinite(hold) ? clampHold(hold) : DEFAULTS.hold,
    autoGain: typeof autoGain === "boolean" ? autoGain : DEFAULTS.autoGain,
    pushToTalk: typeof pushToTalk === "boolean" ? pushToTalk : DEFAULTS.pushToTalk,
    offerMeeting: typeof offerMeeting === "boolean" ? offerMeeting : DEFAULTS.offerMeeting,
  }
}

export function changedKeys(previous: Settings, next: Settings) {
  return (Object.keys(DEFAULTS) as SettingsKey[]).filter((key) => previous[key] !== next[key])
}

/** What of the settings goes to a call. */
export const callSettings = ({ speed, language, polish, hold, autoGain }: Settings): CallSettings => ({
  speed,
  language,
  polish,
  hold,
  autoGain,
})

/** The settings a running call cannot take: it is started again with them. */
export const RESTARTS: readonly SettingsKey[] = ["engine"]

/** Those a running call keeps as they were, until the next one. */
const NEXT_CALL = new Set<SettingsKey>(["autoGain"])

/** Those the window acts on itself: the call is told nothing of them. */
const WINDOW_ONLY = new Set<SettingsKey>(["pushToTalk", "offerMeeting"])

/** The changed ones of those, for a call that is running. */
export const callPatch = (next: Settings, keys: readonly SettingsKey[]): Partial<CallSettings> =>
  Object.fromEntries(
    keys
      .filter((key) => !RESTARTS.includes(key) && !NEXT_CALL.has(key) && !WINDOW_ONLY.has(key))
      .map((key) => [key, next[key]]),
  )

/** How long a dragged slider rests before its value is taken. */
export const SETTLE_MS = 300

/** A slider's values, passed on when it is let go of or has come to rest. */
export function settling(send: (value: number) => void, after: (ms: number, run: () => void) => () => void) {
  let cancel: (() => void) | undefined
  const stop = () => {
    cancel?.()
    cancel = undefined
  }
  return {
    change(value: number, released: boolean) {
      stop()
      if (released) send(value)
      else cancel = after(SETTLE_MS, () => send(value))
    },
    stop,
  }
}

/** Over one of the host's saved values, which outlives the app. */
export function settingsStore(saved: { Get(): unknown; Set(value: Settings): void }) {
  return {
    get: () => parseSettings(saved.Get()),
    set: (next: Settings) => saved.Set(parseSettings(next)),
  }
}

export const speedText = (speed: number) => `${speed.toFixed(1)}x`

/** Why one stood in for another, in as few words as the strip has room for. */
export function fallbackText(fallback: Fallback, t: Translate) {
  if (fallback.code === "notLoaded") return t("ui.note.notLoaded", { from: fallback.from, to: fallback.to })
  if (fallback.list !== "engines") return t("ui.note.replaced", { to: fallback.to })
  return t(`ui.note.${fallback.code}`, { from: fallback.from })
}

type Translate = (key: string, variables?: Record<string, string | number>) => string

export interface SettingsViewInput {
  settings: Settings
  t: Translate
  /** Whose model tidies: "none" when nothing would, "" while that is not known. */
  polishedBy?: string
  setup?: Setup | null
  /** What stood in for what on the running call. */
  fallbacks?: readonly Fallback[]
}

export function settingsView(input: SettingsViewInput) {
  const { settings, t, polishedBy = "", setup, fallbacks = [] } = input
  const engines = setup?.engines ?? []
  const chosen = chosenEngine(settings, setup)
  const order = engines.filter((engine) => engine.enabled).map((engine) => engine.name)
  return {
    // Nothing to choose where there is one engine, unless a choice has to be undone.
    engine:
      engines.length > 1 || chosen
        ? {
            value: chosen?.id ?? "",
            options: [
              { value: "", label: t("ui.engine.order") },
              ...engines.map((engine) => ({ value: engine.id, label: engine.name })),
            ],
            detail: fallbacks.length
              ? fallbacks.map((each) => fallbackText(each, t)).join(" · ")
              : chosen
                ? t("ui.engine.only", { name: chosen.name })
                : order.join(" → "),
            help: fallbacks.map((each) => each.reason).join("\n") || undefined,
          }
        : undefined,
    speed: { value: settings.speed, text: speedText(settings.speed) },
    language: {
      value: settings.language,
      options: LANGUAGES.map(([value, name]) => ({ value, label: value === "auto" ? t("ui.auto") : name })),
    },
    polish: settings.polish,
    polishDetail:
      polishedBy === "none"
        ? t("ui.polishUnavailable")
        : polishedBy
          ? t("ui.polishDetail", { model: polishedBy })
          : t("ui.polishDetailUnknown"),
  }
}

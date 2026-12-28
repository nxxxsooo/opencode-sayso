/** The plugin's page in the app's settings: language, the wait, polishing, and the three lists. */
import ui from "@opencode/ui"

import type { CallState, Setup } from "../call/core"
import type { Enrol } from "../call/enrol"
import {
  KINDS,
  Page,
  SETTINGS_PAGE,
  WAYS,
  choicesOf,
  entryState,
  fieldLabel,
  fieldsOf,
  grokForm,
  grokProblem,
  isGateway,
  recognitionCards,
  SOURCES,
  folderName,
  modelName,
  modelNotice,
  modelRows,
  selectedModel,
  chosenOf,
  shortPath,
  tabOf,
} from "../page"
import type { Entry, Field, ListName, ModelRow, SpeechModel, PageData, PageSource, Tab, Translate, Way } from "../page"
import { HOLD, SPEED, changedKeys, clampHold, clampSpeed, settingsView, settling, speedText } from "../settings"
import type { Settings, SettingsKey } from "../settings"
import { voiceCards } from "./cards"
import { entryMenu, mineMenu, type EntryItem, type MineItem, type VoiceCard } from "./model"
import { passage } from "./passage"

export { SETTINGS_PAGE }

export interface PageViewSource extends PageSource {
  settings(): Settings
  polishedBy(): string
  /** "Only my voice", which the General page enrols and removes. */
  voice: Enrol
  onSettings(next: Settings, changed: SettingsKey[]): void
  setup(): Setup | null
  /** What stood in for what on the call that is running or starting. */
  fallbacks(): CallState["fallbacks"]
  /** The engine a call is on, or would be. */
  engine(): "grok" | "local"
  /** The voices of that engine. */
  voices(): VoiceCard[]
  chooseVoice(id: string): void
  previewVoice(id: string): void
}

/** Every parameter a form can show as text; the host keeps one field for each. */
const TEXTS = [
  "name",
  "about",
  "baseURL",
  "model",
  "program",
  "url",
  "python",
  "refAudio",
  "refText",
  "voice",
  "keyEnv",
]
/** The kinds of speech server there are. */
const SERVERS = ["remote", "openai"]
const TONE = { weak: "text-weak", good: "status-success", bad: "status-danger" } as const
const TITLES: Record<ListName, string> = {
  engines: "page.engines",
  recognition: "page.tab.recognition",
  speech: "page.tab.speech",
}

const words = (content: string, color: "text-weak" | "text-strong" | "status-success" | "status-danger") =>
  ui.text(content, { w: "full", size: 12, color, wrap: true })
/** What is to be read: large and calm. */
const large = (content: string) =>
  ui.text(content, { w: "full", size: 18, lineHeight: 32, color: "text-strong", wrap: true })
/** A line of its own under a row of a card. */
const under = (content: string, color: Parameters<typeof words>[1]) =>
  ui.box({ w: "full", py: 10 }, [words(content, color)])

/** A heading above a card, as the app's own settings pages have them, with what adds to it. */
const heading = (key: string, title: string, of: string | undefined, adder: UiNode | null) =>
  ui.row({ key: `opencode-sayso-heading-${key}`, w: "full", gap: 8, pt: 8, minH: 36, align: "center" }, [
    ui.col({ grow: 1, shrink: true, minW: 0 }, [
      ui.rich([{ text: title, color: "text-strong" }, of ? { text: ` · ${of}`, color: "text-weak" } : null], {
        w: "full",
        size: 14,
        weight: "medium",
        wrap: true,
      }),
    ]),
    adder,
  ])

const small = (view: View, key: string, label: string, run: () => unknown, more: Partial<UiButtonProps> = {}) =>
  ui.button({
    key,
    text: label,
    size: "small",
    variant: "ghost",
    onPress: view.Handler(() => void run()),
    ...more,
  })

const menuItem = (id: string, title: string, detail?: string) => ({ id, title, detail, enabled: true })

const later = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

/**
 * A slider and its value, of one width so that the tracks line up. The name is the group's: a
 * slider draws a name of its own above its track, and the row has it already.
 */
const sliderRow = (name: string, value: string, slider: UiNode[]) =>
  ui.row({ gap: 12, align: "center", role: "group", label: name }, [
    ...slider,
    ui.row({ w: 40, justify: "end" }, [ui.text(value, { size: 12, color: "text-weak" })]),
  ])

export function createPage(ctx: WindowContext, source: PageViewSource) {
  const I18n = ctx.GetService("I18n")
  const Menu = ctx.GetService("Menu")
  const System = ctx.GetService("System")
  const Workspace = ctx.GetService("Workspace")
  const changed = ctx.CreateSignal()
  const t: Translate = (key, variables) => I18n.T(key, variables)
  const Commands = ctx.GetService("Commands")
  const App = ctx.GetService("App")
  /** What push to talk does here, with the shortcut as it is bound now. */
  const pushDetail = () => {
    const key = Commands.Keybind("opencode-sayso.mute")
    const detail = t(App.Platform === "linux" ? "ui.pushDetailLinux" : "ui.pushDetail")
    return key ? `${detail}${t("ui.pushKey", { key })}` : detail
  }
  const listeners = new Set<() => void>()
  /** What was read of the lists is new to those outside the page too. */
  let seen: PageData | undefined
  const model = new Page(source, () => {
    changed.Fire()
    if (model.data === seen) return
    seen = model.data
    for (const listener of listeners) listener()
  })
  const editors = new Map(TEXTS.map((name) => [name, ctx.CreateEditor("")]))
  for (const [name, editor] of editors) editor.Changed.Connect((value) => model.set(name, value))
  const mirror = ctx.CreateEditor("")
  /** The words said in a recording being added. */
  const said = ctx.CreateEditor("")
  mirror.Changed.Connect((value) => {
    if (model.mirror !== undefined) model.mirror = value
  })
  let shownTarget: string | undefined
  /** OpenCode's own dialog for connecting could not be opened: where to find it is said instead. */
  let unopened = false
  /** The wait under the pointer while the slider is dragged. */
  let dragged: number | undefined

  /** Puts what the draft holds in the fields. */
  function fill() {
    for (const [name, editor] of editors) editor.SetText(model.draft?.values[name] ?? "")
  }

  function open(list: ListName, kind: string, id?: string) {
    model.edit(list, kind, id)
    fill()
  }

  function set(patch: Partial<Settings>) {
    const next = { ...source.settings(), ...patch }
    const keys = changedKeys(source.settings(), next)
    if (keys.length) source.onSettings(next, keys)
    changed.Fire()
  }

  const holdSet = settling((hold) => set({ hold }), later)
  const speedSet = settling((speed) => set({ speed }), later)
  /** The speed under the pointer while the slider is dragged. */
  let speeding: number | undefined
  /** The longer notes of "Only my voice" are open. */
  let helping = false

  /** While his voice is recorded, there is only what to read, how long is left and what to press. */
  function recording(view: View, voice: Enrol) {
    const { phase, purpose } = voice
    const button = (key: string, label: string, run: () => unknown, more: Partial<UiButtonProps> = {}) =>
      small(view, `opencode-sayso-mine-${key}`, t(label), run, more)
    const status =
      phase === "opening"
        ? voice.download !== undefined
          ? t("page.mine.downloading", { percent: voice.download })
          : voice.slow
            ? t(`page.mine.wait.${voice.step}`)
            : t("page.mine.opening")
        : phase === "reading"
          ? t("page.mine.left", { seconds: voice.left })
          : phase === "saving"
            ? t("page.mine.saving")
            : ""
    return ui.settingsList({ w: "full" }, [
      ui.col(
        { key: "opencode-sayso-mine-recording", w: "full", py: 16, gap: 16, role: "group", label: t("page.mine") },
        [
          phase === "full"
            ? large(t("page.mine.full"))
            : large(
                purpose === "check"
                  ? t("page.mine.say")
                  : passage(I18n.Locale().id, source.settings().language, voice.chinese),
              ),
          ui.row({ w: "full", gap: 8, align: "center", wrap: true, justify: "end" }, [
            ui.box({ grow: 1, shrink: true, minW: 0 }, [words(status, "text-weak")]),
            phase === "saving" ? null : button("cancel", "page.cancel", () => voice.cancel()),
            phase === "full" ? button("rerecord", "page.mine.again", () => voice.again()) : null,
            phase === "reading"
              ? button("done", purpose === "check" ? "page.mine.said" : "page.mine.done", () => voice.finish(), {
                  variant: "primary",
                })
              : null,
            phase === "full" ? button("save", "page.save", () => voice.finish(), { variant: "primary" }) : null,
          ]),
        ],
      ),
    ])
  }

  function openMine(anchorKey: string) {
    task.spawn(async () => {
      const picked = (await Menu.OpenAsync({
        anchorKey,
        items: mineMenu(t),
        label: t("page.moreFor", { name: t("page.mine") }),
        side: "bottom",
        align: "end",
        minWidth: 160,
      })) as MineItem | null | undefined
      if (picked === "again") void source.voice.record()
      else if (picked === "try") void source.voice.record("check")
      else if (picked === "remove") void source.voice.remove()
    })
  }

  function onlyMine(view: View) {
    const voice = source.voice
    if (voice.phase !== "idle") return recording(view, voice)
    const failed = voice.failure ? t(`page.mine.failed.${voice.failure}`) : voice.error
    const line = failed || (voice.busy ? t("page.mine.busy") : "")
    return ui.settingsList({ w: "full" }, [
      ui.settingsRow(
        { id: "mine", title: t("page.mine"), description: t("page.mine.detail") },
        ui.row({ gap: 4, align: "center", justify: "end" }, [
          voice.failure
            ? small(view, "opencode-sayso-mine-retry", t("page.mine.retry"), () => voice.record(voice.purpose), {
                variant: "primary",
              })
            : null,
          ui.iconButton({
            key: "opencode-sayso-mine-help",
            icon: "help",
            label: t("page.mine.about"),
            size: "small",
            variant: "ghost",
            expanded: helping,
            onPress: view.Handler(() => {
              helping = !helping
              changed.Fire()
            }),
          }),
          voice.enrolled
            ? ui.iconButton({
                key: "opencode-sayso-mine-more",
                icon: "outline-dots",
                label: t("page.moreFor", { name: t("page.mine") }),
                size: "small",
                variant: "ghost",
                menuTrigger: true,
                onPress: view.Handler(() => openMine("opencode-sayso-mine-more")),
              })
            : null,
          ui.box({ pl: 8 }, [
            ui.switch({
              key: "opencode-sayso-mine-on",
              label: t("page.mine"),
              checked: voice.on,
              onChange: view.Handler((event) => void voice.toggle(!!event.checked)),
            }),
          ]),
        ]),
      ),
      helping ? under(t("page.mine.note"), "text-weak") : null,
      line ? under(line, "status-danger") : null,
      voice.result
        ? under(
            t(`page.mine.result.${voice.result}`),
            voice.result === "yes" ? "status-success" : voice.result === "no" ? "status-danger" : "text-weak",
          )
        : null,
    ])
  }

  function general(view: View) {
    const current = source.settings()
    const shown = settingsView({
      settings: current,
      t,
      polishedBy: source.polishedBy(),
      setup: source.setup(),
      fallbacks: source.fallbacks(),
    })
    return ui.settingsList({ w: "full" }, [
      shown.engine
        ? ui.settingsRow(
            { id: "engine", title: t("page.engineUsed"), description: shown.engine.detail },
            ui.select({
              key: "opencode-sayso-page-engine",
              label: t("page.engineUsed"),
              value: shown.engine.value,
              options: shown.engine.options,
              onChange: view.Handler((event) => {
                if (event.value !== undefined) set({ engine: event.value })
              }),
            }),
          )
        : null,
      ui.settingsRow(
        { id: "language", title: t("ui.language"), description: t("ui.languageDetail") },
        ui.select({
          key: "opencode-sayso-page-language",
          label: t("ui.language"),
          value: shown.language.value,
          options: shown.language.options,
          onChange: view.Handler((event) => {
            if (event.value !== undefined) set({ language: event.value })
          }),
        }),
      ),
      ui.settingsRow(
        { id: "speed", title: t("ui.speed") },
        sliderRow(t("ui.speed"), speedText(speeding ?? current.speed), [
          ui.slider({
            key: "opencode-sayso-page-speed",
            w: 160,
            value: speeding ?? current.speed,
            ...SPEED,
            onChange: view.Handler((event) => {
              if (event.numberValue === undefined) return
              const value = clampSpeed(event.numberValue)
              speeding = event.committed ? undefined : value
              speedSet.change(value, !!event.committed)
              changed.Fire()
            }),
          }),
        ]),
      ),
      ui.settingsRow(
        { id: "hold", title: t("page.hold"), description: t("page.holdDetail") },
        sliderRow(t("page.hold"), `${(dragged ?? current.hold).toFixed(1)} s`, [
          ui.slider({
            key: "opencode-sayso-page-hold",
            w: 160,
            value: dragged ?? current.hold,
            ...HOLD,
            onChange: view.Handler((event) => {
              if (event.numberValue === undefined) return
              const value = clampHold(event.numberValue)
              dragged = event.committed ? undefined : value
              holdSet.change(value, !!event.committed)
              changed.Fire()
            }),
          }),
        ]),
      ),
      ui.settingsRow(
        { id: "pushToTalk", title: t("ui.pushTitle"), description: pushDetail() },
        ui.switch({
          key: "opencode-sayso-page-push-to-talk",
          label: t("ui.pushTitle"),
          checked: current.pushToTalk,
          onChange: view.Handler((event) => set({ pushToTalk: !!event.checked })),
        }),
      ),
      ui.settingsRow(
        { id: "autoGain", title: t("ui.autoGain"), description: t("ui.autoGainDetail") },
        ui.switch({
          key: "opencode-sayso-page-auto-gain",
          label: t("ui.autoGain"),
          checked: current.autoGain,
          onChange: view.Handler((event) => set({ autoGain: !!event.checked })),
        }),
      ),
      ui.settingsRow(
        { id: "offerMeeting", title: t("ui.offerMeeting"), description: t("ui.offerMeetingDetail") },
        ui.switch({
          key: "opencode-sayso-page-offer-meeting",
          label: t("ui.offerMeeting"),
          checked: current.offerMeeting,
          onChange: view.Handler((event) => set({ offerMeeting: !!event.checked })),
        }),
      ),
      ui.settingsRow(
        { id: "polish", title: t("ui.polish"), description: shown.polishDetail },
        ui.switch({
          key: "opencode-sayso-page-polish",
          label: t("ui.polish"),
          checked: shown.polish,
          onChange: view.Handler((event) => set({ polish: !!event.checked })),
        }),
      ),
    ])
  }

  /** The one step to take where nothing is connected: OpenCode's own dialog, which keeps the key. */
  const connectButton = (view: View, key: string) =>
    small(
      view,
      key,
      t("page.connect.button"),
      () => {
        unopened = !Commands.Run("provider.connect")
        changed.Fire()
      },
      { variant: "primary" },
    )

  /** How a Grok entry gets in: the way first, then what that way needs. */
  function grokFields(view: View, list: ListName, data: PageData) {
    const draft = model.draft!
    const { way, choices: connections, connect, problem, sent } = grokForm(draft, data, t)
    const field = (key: string) => fieldsOf(list, draft.kind).find((each) => each.key === key)!
    return [
      ui.col({ key: "opencode-sayso-field-way", w: "full", gap: 4 }, [
        ui.text(t("page.field.way"), { size: 12, color: "text-strong" }),
        ui.select({
          key: "opencode-sayso-input-way",
          label: t("page.field.way"),
          value: way,
          options: WAYS.map((each) => ({ value: each, label: t(`page.way.${each}`) })),
          onChange: view.Handler((event) => {
            if (event.value) model.way(event.value as Way)
          }),
        }),
        words(t(`page.way.${way}.detail`), "text-weak"),
      ]),
      way === "gateway" ? control(view, list, field("baseURL"), data, true) : null,
      connect
        ? ui.col({ key: "opencode-sayso-connect", w: "full", gap: 8 }, [
            words(t(unopened ? "page.connect.manual" : `page.connect.${way}`), "text-strong"),
            ui.row({ w: "full", justify: "start" }, [connectButton(view, "opencode-sayso-connect-button")]),
          ])
        : ui.col({ key: "opencode-sayso-which", w: "full", gap: 4 }, [
            control(view, list, field("connection"), data, false, connections),
            problem ? words(problem, "status-danger") : null,
            sent ? words(sent, "text-weak") : null,
          ]),
    ]
  }

  function control(
    view: View,
    list: ListName,
    field: Field,
    data: PageData,
    required = field.required,
    options?: { value: string; label: string }[],
  ) {
    const draft = model.draft!
    const title = fieldLabel(list, draft.kind, field.key, t)
    const value = draft.values[field.key] ?? ""
    // The voice of a server of one's own is any name it knows.
    const chosen = field.type === "connection" || (field.type === "voice" && draft.kind === "grok")
    return ui.col({ key: `opencode-sayso-field-${field.key}`, w: "full", gap: 4 }, [
      ui.text(required ? `${title} *` : title, { size: 12, color: "text-strong" }),
      chosen
        ? ui.select({
            key: `opencode-sayso-input-${field.key}`,
            label: title,
            value,
            options: options ?? choicesOf(field, draft, data, t),
            onChange: view.Handler((event) => {
              if (event.value !== undefined) model.set(field.key, event.value)
            }),
          })
        : ui.field({
            key: `opencode-sayso-input-${field.key}`,
            w: "full",
            label: title,
            editor: editors.get(field.key)!,
            placeholder: field.key === "name" ? (data.names[`${list}:${draft.id}`] ?? "") : (field.placeholder ?? ""),
            onSubmit: view.Handler(() => void model.commit()),
          }),
    ])
  }

  function form(view: View, list: ListName, data: PageData) {
    const draft = model.draft!
    const trial = model.trials.get("draft")
    const busy = model.busy.has("draft")
    const state =
      busy || trial ? entryState({ list, entry: { kind: draft.kind }, data, states: {}, trial, busy }, t) : undefined
    return ui.col({ key: "opencode-sayso-form", w: "full", py: 12, gap: 10 }, [
      ui.text(t(`page.kind.${draft.kind}`), { size: 13, weight: "medium", color: "text-strong" }),
      draft.kind === "grok" && list === "engines" ? words(t("page.note.grok"), "text-weak") : null,
      list === "speech" && draft.id === undefined && SERVERS.includes(draft.kind) ? serverKind(view) : null,
      ...(draft.kind === "grok" && list !== "speech"
        ? [
            control(view, list, fieldsOf(list, draft.kind)[0], data),
            ...grokFields(view, list, data),
            ...fieldsOf(list, draft.kind)
              .slice(1)
              .filter((field) => field.key !== "baseURL" && field.key !== "connection")
              .map((field) => control(view, list, field, data)),
          ]
        : fieldsOf(list, draft.kind).map((field) => control(view, list, field, data))),
      state ? words(state.text, TONE[state.tone]) : null,
      ui.row({ w: "full", gap: 8, wrap: true, justify: "end" }, [
        small(view, "opencode-sayso-form-test", t("page.test"), () => model.test(list), { disabled: busy }),
        list === "speech"
          ? small(view, "opencode-sayso-form-play", t("page.play"), () => model.play(), { disabled: busy })
          : null,
        small(view, "opencode-sayso-form-cancel", t("page.cancel"), () => model.cancel()),
        small(view, "opencode-sayso-form-save", t("page.save"), () => model.commit(), { variant: "primary" }),
      ]),
    ])
  }

  /** The host's menu has the arrow keys and Escape, and gives the focus back to the button. */
  function openMenu(anchorKey: string, list: ListName, id: string) {
    const data = model.data!
    const entry = data.lists[list].find((each) => each.id === id)
    if (!entry) return
    const wrong = data.voices?.problems[`${list}:${id}`]
    const listedAgain =
      (entry.kind === "voice" && wrong?.code !== "gone") || (entry.kind === "speaker" && wrong?.code !== "noSpeaker")
    const items = entryMenu({ kept: listedAgain }, t)
    task.spawn(async () => {
      const picked = (await Menu.OpenAsync({
        anchorKey,
        items,
        label: t("page.moreFor", { name: data.names[`${list}:${id}`] ?? entry.kind }),
        side: "bottom",
        align: "end",
        minWidth: 160,
      })) as EntryItem | null | undefined
      if (picked === "edit") open(list, entry.kind, id)
      else if (picked === "remove") void model.remove(list, id)
    })
  }

  /** One engine, as one of the app's settings rows: what it is and how it is, then its controls. */
  function row(view: View, list: ListName, entry: Entry, index: number, data: PageData) {
    const id = entry.id!
    const key = `${list}:${id}`
    const name = data.names[key] ?? entry.kind
    const trial = model.trials.get(key)
    const busy = model.busy.has(key)
    const state = entryState({ list, entry, data, states: model.states, trial, busy }, t)
    const at = `opencode-sayso-${list}-${id}`
    const count = data.lists[list].length
    const move = (by: -1 | 1, label: string, disabled: boolean) =>
      small(view, `${at}-${by < 0 ? "up" : "down"}`, by < 0 ? "↑" : "↓", () => model.move(list, id, by), {
        label,
        disabled,
      })
    return ui.row({ key: at, w: "full", py: 12, gap: 16, align: "center", wrap: true, role: "group", label: name }, [
      ui.col({ grow: 1, shrink: true, minW: 200, gap: 2 }, [
        ui.text(`${index + 1}  ${name}`, {
          w: "full",
          size: 13,
          weight: "medium",
          color: "text-strong",
          truncate: true,
        }),
        ui.rich(
          [
            { text: t(`page.short.${entry.kind}`), color: "text-weak" },
            state.text ? { text: " · ", color: "text-weak" } : null,
            state.text ? { text: state.text, color: TONE[state.tone] } : null,
          ],
          { w: "full", size: 12, wrap: true },
        ),
      ]),
      ui.row({ gap: 4, align: "center", justify: "end", grow: 0 }, [
        entry.kind === "grok" &&
        entry.enabled !== false &&
        model.draft?.id !== id &&
        grokProblem(entry.connection, isGateway(entry.baseURL), data.connections.xai ?? []) === "none"
          ? connectButton(view, `${at}-connect`)
          : null,
        model.removing === key
          ? small(view, `${at}-remove`, t("page.confirmRemove"), () => model.remove(list, id), { variant: "neutral" })
          : null,
        count > 1 ? move(-1, t("page.up", { name }), index === 0) : null,
        count > 1 ? move(1, t("page.down", { name }), index === count - 1) : null,
        ui.iconButton({
          key: `${at}-more`,
          icon: "outline-dots",
          label: t("page.moreFor", { name }),
          size: "small",
          variant: "ghost",
          menuTrigger: true,
          onPress: view.Handler(() => openMenu(`${at}-more`, list, id)),
        }),
        ui.box({ pl: 8 }, [
          ui.switch({
            key: `${at}-on`,
            label: t("page.use", { name }),
            checked: entry.enabled !== false,
            onChange: view.Handler((event) => void model.toggle(list, id, !!event.checked)),
          }),
        ]),
      ]),
    ])
  }

  function choose() {
    task.spawn(async () => {
      const picked = await Workspace.PickDirectoryAsync({ title: t("page.model.pick") })
      if (picked) await model.askModel("choose", picked)
    })
  }

  function pickFolder() {
    task.spawn(async () => {
      const picked = await Workspace.PickDirectoryAsync({ title: t("page.model.to") })
      if (picked) await model.askModel("to", picked)
    })
  }

  /** Where the default model is fetched from and into, each in a line, with what else decides it. */
  function places(view: View, local: SpeechModel) {
    const busy = !!local.work
    const { from, to } = local
    const own = SOURCES.some((each) => each.value === from.address)
      ? []
      : [{ value: from.address, label: from.address }]
    const save = () => void model.useSource(model.mirror ?? "")
    return [
      ui.settingsRow(
        {
          id: "modelFrom",
          title: t("page.model.from"),
          description: from.by === "option" || from.by === "env" ? t(`page.model.from.${from.by}`) : "",
        },
        ui.select({
          key: "opencode-sayso-model-from",
          label: t("page.model.from"),
          value: model.mirror === undefined ? from.address : "other",
          disabled: busy,
          options: [...SOURCES, ...own, { value: "other", label: t("page.model.from.other") }],
          onChange: view.Handler((event) => {
            if (!event.value) return
            if (event.value === "other") {
              model.mirror = own[0]?.value ?? ""
              mirror.SetText(model.mirror)
              return changed.Fire()
            }
            model.mirror = undefined
            if (event.value !== from.address) void model.askModel("from", event.value)
            else changed.Fire()
          }),
        }),
      ),
      model.mirror === undefined || busy
        ? null
        : ui.row({ key: "opencode-sayso-model-mirror", w: "full", py: 8, gap: 8, align: "center" }, [
            ui.col({ grow: 1, shrink: true, minW: 0 }, [
              ui.field({
                key: "opencode-sayso-input-mirror",
                w: "full",
                label: t("page.model.from.address"),
                placeholder: "https://",
                editor: mirror,
                onSubmit: view.Handler(save),
              }),
            ]),
            small(view, "opencode-sayso-model-mirror-save", t("page.save"), save, { variant: "primary" }),
          ]),
      ui.settingsRow(
        {
          id: "modelTo",
          title: t("page.model.to"),
          description: [
            to.by === "default"
              ? t("page.model.to.default")
              : to.by === "env"
                ? t("page.model.to.env", { path: shortPath(to.folder) })
                : shortPath(to.folder),
            local.begun ? t("page.model.to.begun") : "",
          ]
            .filter(Boolean)
            .join(" · "),
        },
        busy
          ? undefined
          : ui.row({ gap: 4, align: "center", justify: "end", wrap: true }, [
              to.by === "page"
                ? small(view, "opencode-sayso-model-to-default", t("page.model.to.reset"), () => model.askModel("to"))
                : null,
              small(view, "opencode-sayso-model-to", t("page.model.choose"), pickFolder),
            ]),
      ),
    ]
  }

  /** A new speech server is one of two kinds; what was typed stays. */
  function serverKind(view: View) {
    const draft = model.draft!
    return ui.col({ key: "opencode-sayso-field-server", w: "full", gap: 4 }, [
      ui.text(t("page.field.server"), { size: 12, color: "text-strong" }),
      ui.select({
        key: "opencode-sayso-input-server",
        label: t("page.field.server"),
        value: draft.kind,
        options: SERVERS.map((kind) => ({ value: kind, label: t(`page.kind.${kind}`) })),
        onChange: view.Handler((event) => {
          if (!event.value || event.value === draft.kind) return
          const held = draft.values
          model.edit("speech", event.value)
          for (const key of Object.keys(model.draft!.values)) model.draft!.values[key] = held[key] ?? ""
          fill()
        }),
      }),
    ])
  }

  const addModel = (view: View, local: SpeechModel, rows: readonly ModelRow[]) => {
    const key = "opencode-sayso-add-model"
    const here = rows.find((each) => each.key === "base")
    const items = [
      // With a Base model in place, another is a folder to be chosen, which is asked about.
      ...(local.supported && !local.ready && here
        ? [menuItem("download", t("page.model.menu.download"), `${((local.bytes || 0) / 1e9).toFixed(1)} GB`)]
        : []),
      ...(local.supported ? [menuItem("folder", t("page.model.menu.folder"), t("page.model.menu.one"))] : []),
      menuItem("remote", t("page.model.menu.server")),
      menuItem("elevenlabs", "ElevenLabs…"),
    ]
    return small(
      view,
      key,
      t("page.model.add"),
      () => {
        task.spawn(async () => {
          const picked = (await Menu.OpenAsync({
            anchorKey: key,
            items,
            label: t("page.model.add"),
            side: "bottom",
            align: "end",
            minWidth: 280,
          })) as string | null | undefined
          if (picked === "download" && here) model.select(here)
          else if (picked === "folder") choose()
          else if (picked === "remote" || picked === "elevenlabs") open("speech", picked)
        })
      },
      { menuTrigger: true },
    )
  }

  function openModelMenu(anchorKey: string, shown: ModelRow) {
    const items = [
      ...(shown.path ? [menuItem("show", t("page.model.show"))] : []),
      ...(shown.entry ? [menuItem("edit", t("page.edit"))] : []),
      ...(shown.removable ? [menuItem("remove", t("page.remove"))] : []),
    ]
    task.spawn(async () => {
      const picked = (await Menu.OpenAsync({
        anchorKey,
        items,
        label: t("page.moreFor", { name: shown.name }),
        side: "bottom",
        align: "end",
        minWidth: 180,
      })) as string | null | undefined
      if (picked === "show") System.Reveal(`${shown.path}/config.json`)
      else if (picked === "edit")
        open("speech", model.data!.lists.speech.find((each) => each.id === shown.entry)!.kind, shown.entry)
      else if (picked === "remove") {
        if (shown.entry) void model.remove("speech", shown.entry)
        else model.removeModel(shown.path!)
      }
    })
  }

  /** What a row asks before it is removed. */
  function removal(view: View, shown: ModelRow, data: PageData) {
    const key = shown.entry ? `speech:${shown.entry}` : `model:${shown.path}`
    if (model.removing !== key) return null
    const names = shown.voices.map((id) => data.names[`speech:${id}`] ?? id).join(", ")
    const ask = shown.entry
      ? t("page.model.removeServer")
      : shown.type === "custom" && names
        ? t("page.model.removeTrained", { names })
        : t("page.model.removeKept")
    return ui.row({ w: "full", pb: 10, gap: 8, align: "center", wrap: true }, [
      ui.col({ grow: 1, shrink: true, minW: 200 }, [words(ask, "status-danger")]),
      small(view, "opencode-sayso-model-remove-no", t("page.cancel"), () => model.keep()),
      small(
        view,
        "opencode-sayso-model-remove-yes",
        t("page.confirmRemove"),
        () => (shown.entry ? model.remove("speech", shown.entry) : model.removeModel(shown.path!)),
        { variant: "neutral" },
      ),
    ])
  }

  /** One model: pressed, it shows its voices and takes one of them. */
  function modelRow(view: View, shown: ModelRow, index: number, on: boolean, data: PageData) {
    const at = `opencode-sayso-model-${index}`
    const pick = view.Handler(() => {
      const id = model.select(shown)
      if (id && id !== chosenOf(model.data!.lists.speech)) source.chooseVoice(id)
    })
    const items = !!(shown.path || shown.entry || shown.removable)
    return ui.col({ key: at, w: "full" }, [
      ui.frame({ direction: "row", w: "full", gap: 8, align: "center", radius: 8, selected: on }, [
        ui.row(
          {
            key: `${at}-pick`,
            grow: 1,
            shrink: true,
            minW: 0,
            py: 12,
            px: 4,
            gap: 12,
            align: "center",
            radius: 8,
            cursor: "pointer",
            hover: on ? undefined : "surface-hover",
            focusable: true,
            role: "radio",
            label: [shown.name, shown.facts, on ? t("ui.voice.inUse") : ""].filter(Boolean).join(t("ui.voice.comma")),
            onPress: pick,
          },
          [
            ui.box({ w: 16, h: 16, radius: 8, border: on ? "accent" : "border-base", borderWidth: on ? 5 : 1.5 }, []),
            ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
              ui.text(shown.name, { w: "full", size: 13, weight: "medium", color: "text-strong", truncate: true }),
              ui.text(shown.facts, { w: "full", size: 12, color: TONE[shown.tone], wrap: true }),
            ]),
          ],
        ),
        shown.action
          ? small(
              view,
              `opencode-sayso-model-${shown.action}`,
              t(`page.model.${shown.action}`),
              () => model.askModel(shown.action === "cancel" ? "cancel" : "download"),
              shown.action === "cancel" ? {} : { variant: "primary" },
            )
          : null,
        shown.other
          ? small(view, "opencode-sayso-model-other", t("page.model.tryOther", { name: shown.other.name }), () =>
              model.downloadFrom(shown.other!.address),
            )
          : null,
        items
          ? ui.iconButton({
              key: `${at}-more`,
              icon: "outline-dots",
              label: t("page.moreFor", { name: shown.name }),
              size: "small",
              variant: "ghost",
              menuTrigger: true,
              onPress: view.Handler(() => openModelMenu(`${at}-more`, shown)),
            })
          : null,
      ]),
      removal(view, shown, data),
    ])
  }

  /** The models: a heading with what adds one, and a row for each. */
  function models(view: View, local: SpeechModel, data: PageData, rows: ModelRow[], on: ModelRow | undefined) {
    const held = model.replacing
    // Where the download comes from and goes to, while there is one to be had for the model on screen.
    const place = local.supported && !local.ready && on?.key === "base" && !(local.custom && !local.environment)
    const draft = model.draft?.list === "speech" && !model.draft.id
    return [
      heading("models", t("page.models"), undefined, addModel(view, local, rows)),
      words(t(local.supported ? "page.model.works" : "page.model.unsupported"), "text-weak"),
      model.refused
        ? ui.settingsList({ key: "opencode-sayso-model-refused", w: "full" }, [
            ui.row({ w: "full", py: 12, gap: 8, align: "center", wrap: true }, [
              ui.col({ grow: 1, shrink: true, minW: 200 }, [
                words(
                  t(`page.model.refused.${model.refused.code}`, { name: folderName(model.refused.path) }),
                  "status-danger",
                ),
              ]),
              small(view, "opencode-sayso-model-refused-ok", t("page.model.dismiss"), () => model.dismiss()),
            ]),
          ])
        : null,
      held
        ? ui.settingsList({ key: "opencode-sayso-model-replaces", w: "full" }, [
            ui.row({ w: "full", py: 12, gap: 8, align: "center", wrap: true }, [
              ui.col({ grow: 1, shrink: true, minW: 200 }, [
                words(
                  [
                    t("page.model.replaces", { name: modelName(held.folder), old: modelName(held.old) }),
                    held.speakers.length ? t("page.model.replacesGone", { names: held.speakers.join(", ") }) : "",
                  ]
                    .filter(Boolean)
                    .join(" "),
                  "status-danger",
                ),
              ]),
              small(view, "opencode-sayso-model-replace-no", t("page.cancel"), () => model.replace(false)),
              small(view, "opencode-sayso-model-replace-yes", t("page.model.replace"), () => model.replace(true), {
                variant: "primary",
              }),
            ]),
          ])
        : null,
      ui.settingsList({ w: "full" }, [
        ...rows.map((each, index) => modelRow(view, each, index, each === on, data)),
        rows.length ? null : ui.box({ w: "full", py: 12 }, [words(t("page.empty"), "text-weak")]),
        ...(place ? places(view, local) : []),
        local.problem
          ? ui.row({ w: "full", py: 10, gap: 8, align: "center" }, [
              ui.col({ grow: 1, shrink: true, minW: 0 }, [
                words(
                  `${modelName(local.problem.path)}: ${t(`page.model.problem.${local.problem.code}`)}`,
                  "status-danger",
                ),
              ]),
              // An added folder that cannot be used has no row of its own to be removed on.
              local.chosen && !rows.some((each) => each.removable && !each.entry)
                ? small(
                    view,
                    "opencode-sayso-model-remove-broken",
                    t(model.removing === `model:${local.problem.path}` ? "page.confirmRemove" : "page.remove"),
                    () => model.removeModel(local.problem!.path),
                  )
                : null,
            ])
          : null,
        draft ? form(view, "speech", data) : null,
      ]),
    ]
  }

  /** A recording to be added: the file, the words said in it, and where both are kept. */
  function recordingForm(view: View, data: PageData) {
    const held = model.adding!
    const add = async () => {
      if (await model.addVoice(said.Text())) said.SetText("")
    }
    const pickFile = () =>
      task.spawn(async () => {
        const picked = await Workspace.PickFileAsync({ title: t("page.add.file"), extensions: ["wav"] })
        if (picked?.[0]) model.addingVoice(picked[0])
      })
    const refused = held.refused
    return ui.settingsList({ key: "opencode-sayso-recording", w: "full" }, [
      ui.col({ w: "full", py: 12, gap: 10 }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.col({ grow: 1, shrink: true, minW: 0 }, [
            words(held.file ? shortPath(held.file) : t("page.add.file"), held.file ? "text-strong" : "text-weak"),
          ]),
          small(view, "opencode-sayso-recording-file", t("page.model.choose.file"), pickFile, { variant: "neutral" }),
        ]),
        ui.field({
          key: "opencode-sayso-input-words",
          w: "full",
          label: t("page.add.words"),
          placeholder: t("page.add.words"),
          editor: said,
          onSubmit: view.Handler(() => void add()),
        }),
        refused ? words(t(`page.add.refused.${refused.code}`, { value: refused.value ?? "" }), "status-danger") : null,
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.col({ grow: 1, shrink: true, minW: 0 }, [
            words(t("page.voices.folder", { path: shortPath(data.voices?.directory ?? "") }), "text-weak"),
          ]),
          small(view, "opencode-sayso-voices-open", t("page.voices.open"), () => System.Reveal(data.voices!.reveal)),
          small(view, "opencode-sayso-recording-cancel", t("page.cancel"), () => {
            said.SetText("")
            model.stopAdding()
          }),
          small(view, "opencode-sayso-recording-save", t("page.add"), add, {
            variant: "primary",
            disabled: !held.file || held.busy,
          }),
        ]),
      ]),
    ])
  }

  /** Cards of voices, with the confirm of one to be removed and the form of one being edited. */
  function cardList(view: View, list: "recognition" | "speech", data: PageData, cards: VoiceCard[], menu: boolean) {
    const removing = model.removing?.startsWith(`${list}:`) ? model.removing.slice(list.length + 1) : undefined
    return [
      ui.col({ key: `opencode-sayso-cards-${list}`, w: "full", py: 12, gap: 10 }, [
        cards.length
          ? voiceCards(view, {
              prefix: `opencode-sayso-${list}`,
              cards,
              t,
              actions: {
                choose: (id) => (list === "speech" ? source.chooseVoice(id) : void model.use(list, id)),
                preview: (id) => source.previewVoice(id),
                menu: menu ? (id, anchorKey) => openMenu(anchorKey, list, id) : undefined,
              },
            })
          : null,
        removing && cards.some((card) => card.id === removing)
          ? ui.row({ w: "full", gap: 8, justify: "end" }, [
              small(
                view,
                `opencode-sayso-${list}-remove`,
                t("page.confirmRemove"),
                () => model.remove(list, removing),
                { variant: "neutral" },
              ),
            ])
          : null,
      ]),
    ]
  }

  function recognition(view: View, data: PageData) {
    const cards = recognitionCards(data, model.states, t, model.busy, model.trials)
    return [
      ui.settingsList({ w: "full" }, [
        head(view, "recognition"),
        ...cardList(view, "recognition", data, cards, true),
        model.draft?.list === "recognition" ? form(view, "recognition", data) : null,
      ]),
    ]
  }

  /** The Speech tab: the models, then the voices of the one on screen. */
  function speech(view: View, data: PageData) {
    if (source.engine() === "grok")
      return [
        words(t("page.voices.grok"), "text-weak"),
        heading("voices", t("page.voices"), undefined, null),
        ui.settingsList({ w: "full" }, cardList(view, "speech", data, source.voices(), false)),
      ]
    const local = model.speechModel
    if (!local) return [words(t("page.loading"), "text-weak")]
    const rows = modelRows(local, data, t)
    const on = selectedModel(rows, data, model.pressed)
    const cards = on ? source.voices().filter((card) => on.voices.includes(card.id)) : []
    const notice = on && modelNotice(on, local, data, t)
    const draft = model.draft?.list === "speech" && model.draft.id ? model.draft : undefined
    return [
      ...models(view, local, data, rows, on),
      on
        ? heading(
            "voices",
            t("page.voices"),
            on.name,
            on.records ? small(view, "opencode-sayso-add-voice", t("page.add.voice"), () => model.addingVoice()) : null,
          )
        : null,
      on && data.voices?.problem ? words(data.voices.problem, "status-danger") : null,
      on?.records && model.adding ? recordingForm(view, data) : null,
      on?.path && local.facts?.[on.path]?.family === "drama3" ? words(t("page.model.drama"), "text-weak") : null,
      notice ? words(notice, "text-weak") : null,
      cards.length || draft
        ? ui.settingsList({ w: "full" }, [
            ...cardList(view, "speech", data, cards, true),
            draft ? form(view, "speech", data) : null,
          ])
        : null,
    ]
  }

  /** A list's head: its title, what it is for, and the way to add to it. */
  function head(view: View, list: ListName) {
    return ui.settingsRow(
      { id: list, title: t(TITLES[list]), description: t(`page.hint.${list}`) },
      ui.select({
        key: `opencode-sayso-add-${list}`,
        label: t("page.add"),
        placeholder: t("page.add"),
        value: "",
        options: KINDS[list].map((kind) => ({ value: kind, label: t(`page.kind.${kind}`) })),
        onChange: view.Handler((event) => {
          if (event.value) open(list, event.value)
        }),
      }),
    )
  }

  /** The engines: tried in their order, each with its switch. */
  function engines(view: View, data: PageData) {
    const draft = model.draft?.list === "engines" ? model.draft : undefined
    // The form opens below its row, which stays where it is.
    const rows = data.lists.engines.map((entry, index) =>
      draft && draft.id === entry.id
        ? ui.col({ key: `opencode-sayso-open-engines-${entry.id}`, w: "full" }, [
            row(view, "engines", entry, index, data),
            form(view, "engines", data),
          ])
        : row(view, "engines", entry, index, data),
    )
    return ui.settingsList({ w: "full" }, [
      head(view, "engines"),
      ...rows,
      rows.length ? null : ui.box({ w: "full", py: 12 }, [words(t("page.empty"), "text-weak")]),
      draft && draft.id === undefined ? form(view, "engines", data) : null,
    ])
  }

  function body(view: View) {
    const { data, tab, error } = model
    const failed = error
      ? words(
          t(error.key, {
            reason: error.detail,
            fields:
              error.key === "page.required" && model.draft
                ? error.detail
                    .split(",")
                    .map((name) => fieldLabel(model.draft!.list, model.draft!.kind, name, t))
                    .join(", ")
                : "",
          }),
          "status-danger",
        )
      : null
    const tabs = ui.tabs({
      key: "opencode-sayso-page-tabs",
      label: t("name"),
      variant: "underline",
      value: tab,
      items: (["general", "recognition", "speech"] as const).map((id) => ({ id, label: t(`page.tab.${id}`) })),
      onChange: view.Handler((event) => {
        if (!event.value) return
        // The reading is on the General tab: leaving it gives the reading up.
        if (event.value !== "general") source.voice.cancel()
        model.show(event.value as Tab)
      }),
    })
    const content = !data
      ? [tab === "general" ? general(view) : null, error ? null : words(t("page.loading"), "text-weak")]
      : tab === "general"
        ? [general(view), onlyMine(view), engines(view, data)]
        : tab === "recognition"
          ? recognition(view, data)
          : [
              ...speech(view, data),
              ui.settingsList({ w: "full" }, [
                ui.settingsRow(
                  { id: "systemVoice", title: t("page.systemVoice"), description: t("page.systemVoiceDetail") },
                  ui.switch({
                    key: "opencode-sayso-page-system-voice",
                    label: t("page.systemVoice"),
                    checked: data.lists.systemVoice !== false,
                    onChange: view.Handler((event) => void model.standIn(!!event.checked)),
                  }),
                ),
                ui.settingsRow({
                  id: "detector",
                  title: t("page.detector"),
                  description: data.detector.ready ? t("page.state.ready") : (data.detector.reason ?? ""),
                }),
              ]),
            ]
    return ui.col({ w: "full", gap: 16 }, [
      tabs,
      data?.problem ? words(data.problem, "status-danger") : null,
      failed,
      error?.key === "page.loadFailed"
        ? ui.row({ w: "full", justify: "end" }, [
            small(view, "opencode-sayso-retry", t("page.retry"), () => model.refresh(true)),
          ])
        : null,
      ...content,
      data
        ? ui.row({ w: "full", gap: 12, align: "center", wrap: true }, [
            ui.box({ grow: 1, shrink: true, minW: 0 }, [words(t("page.next"), "text-weak")]),
            data.stored
              ? small(
                  view,
                  "opencode-sayso-reset",
                  t(model.removing === "reset" ? "page.confirmReset" : "page.reset"),
                  () => model.reset().then(fill),
                )
              : null,
          ])
        : null,
    ])
  }

  const contribute = () => {
    const page = ctx.AddSettingsPage({
      id: SETTINGS_PAGE,
      title: t("name"),
      description: t("page.description"),
      icon: "outline-wave-audio",
      entries: (
        [
          ["engine", "page.engineUsed"],
          ["language", "ui.language"],
          ["pushToTalk", "ui.pushTitle"],
          ["autoGain", "ui.autoGain"],
          ["offerMeeting", "ui.offerMeeting"],
          ["polish", "ui.polish"],
          ["mine", "page.mine"],
          ["engines", "page.engines"],
          ["recognition", "page.tab.recognition"],
          ["speech", "page.tab.speech"],
        ] as const
      ).map(([id, key]) => ({ id, title: t(key) })),
      render(view, props) {
        model.drawn()
        if (props.target && props.target !== shownTarget) model.tab = tabOf(props.target)
        shownTarget = props.target
        void model.refresh()
        void source.voice.refresh()
        const settings = JSON.stringify([source.settings(), source.setup(), source.fallbacks(), source.voices()])
        // A field's text, caret and focus are part of what is drawn.
        const fields = [mirror, said, ...editors.values()].map((editor) => editor.Version()).join()
        return view.Memo(
          "opencode-sayso-page",
          `${changed.Version()}:${fields}:${I18n.Locale().id}:${source.polishedBy()}:${settings}`,
          () => body(view),
        )
      },
    })
    model.redraw = () => page.Refresh()
    return page
  }

  return {
    contribute,
    model,
    /** Reads the lists again where the page has read them: what is connected has changed. */
    connected() {
      if (model.data) void model.refresh(true)
    },
    onData(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Draws it again: something outside it that it shows has changed. */
    redraw: () => changed.Fire(),
    /** For a canned picture of the notes. */
    help() {
      helping = true
      changed.Fire()
    },
    /** For a canned picture of a form. */
    open,
  }
}

/**
 * Canned calls for looking at the interface without making one: start the app with
 * `--opencode-sayso-demo <name>`. Nothing here reaches the server, the helper or the microphone.
 */
import { clockTime, unavailableText, type CallState, type Entry, type Setup } from "./call/core"
import type { MessageKey, Variables } from "./call/messages"
import { localCards, type ListName, type PageData, type SpeechModel, type Tab, type Translate } from "./page"
import { grokCards, type VoiceCard } from "./ui/model"

export const DEMOS = [
  "connecting",
  "asking",
  "listening",
  "thinking",
  "speaking",
  "muted",
  "silent",
  "reconnecting",
  "error",
  "elsewhere",
  // A direct call: what is said goes to the session on screen, and its answer is read back.
  "direct",
  "direct-muted",
  "hearing",
  "holding",
  "parked",
  "reading",
  // The local voice: a call on it, and the settings with it chosen.
  "local-note",
  "local-reading",
  // The voice panel: the local voices, more than fit, and Grok's.
  "voices",
  "voices-more",
  "voices-grok",
  "voices-own",
  // With only the user's own voice taken: words that were someone else's.
  "left-out",
  // Something of the voice is not there: said on the strip.
  "told-unread",
  "told-ask",
  "told-unheard",
  "told-instead",
  // A call that cannot start, or cannot go on.
  "no-voice",
  "no-quota",
  "quota-ended",
  "no-grok",
  "grok-ended",
  "no-local",
  "told-hearing",
  "told-local",
] as const
type Demo = (typeof DEMOS)[number]

function entries(now: number, connected: string): Entry[] {
  const turn = (id: string, kind: "user" | "assistant", text: string, ago: number, past = false): Entry => ({
    id,
    kind,
    text,
    arrivals: [],
    final: true,
    at: now - ago,
    past,
  })
  return [
    turn("d1", "user", "昨天那个 README 改完了吗？", 0, true),
    turn("d2", "assistant", "改完了，已经提交。", 0, true),
    { id: "d3", kind: "notice", text: connected, tone: "info", at: now - 95_000 },
    turn("d4", "user", "帮我在项目里创建一个文件，名字叫 hello.txt，内容写 hello。", 90_000),
    turn("d5", "assistant", "好的，我来让 coding session 创建这个文件。", 86_000),
    { id: "d6", kind: "task", taskID: "t1", text: "创建 hello.txt，内容为 hello", status: "done", at: now - 85_000 },
    turn("d7", "assistant", "搞定了，hello.txt 已经创建好，内容也核对过了。", 60_000),
    turn("d8", "user", "再看一下 package.json 里有没有 test script。", 20_000),
    {
      id: "d9",
      kind: "task",
      taskID: "t2",
      text: "检查 package.json 的 test script",
      status: "running",
      at: now - 18_000,
    },
  ]
}

/** What a canned picture has the server say of the engines. */
export const demoSetup = (name: string | null, local = "Local"): Setup | undefined =>
  name && (name.startsWith("local") || name.startsWith("page-"))
    ? {
        engines: [
          { id: "grok", name: "Grok", kind: "grok" as const, enabled: true },
          { id: "local", name: local, kind: "local" as const, enabled: true },
        ].toSorted((a, b) =>
          name.startsWith("page-voices") || ["page-model-own", "page-model-drama", "page-speech"].includes(name)
            ? b.id.localeCompare(a.id)
            : 0,
        ),
        voice: "claudia",
        localVoice: "Aria",
        local: { ready: true },
      }
    : undefined

const cannedVoice = (id: string, line: string, more: Partial<VoiceCard> = {}): VoiceCard => ({
  id,
  name: id,
  line,
  selected: false,
  preview: "idle",
  ...more,
})

/** A trained voice beside one of the folder with the same name, as the real cards are made of them. */
function ownVoices(t: Translate) {
  let chosen = "speaker:aria"
  let playing: string | undefined
  const speech = [
    { id: "voice:Aria", kind: "voice", file: "Aria", about: t("ui.tone.claudia") },
    { id: "speaker:aria", kind: "speaker", speaker: "aria" },
  ]
  return {
    cards: () =>
      localCards(
        {
          lists: { speech: speech.map((entry) => Object.assign({}, entry, { enabled: entry.id === chosen })) },
          names: { "speech:voice:Aria": "Aria", "speech:speaker:aria": "Aria" },
          found: {},
        } as unknown as PageData,
        t,
        playing ? { voice: playing, state: "playing" } : undefined,
      ),
    choose: (id: string) => void (chosen = id),
    preview: (id: string) => void (playing = playing === id ? undefined : id),
  }
}

/** The canned cards of the voice panel; choosing and trying change them, as the real ones would. */
export function demoVoices(name: string | null, t: Translate) {
  if (!name?.startsWith("voices")) return undefined
  if (name === "voices-grok") {
    let chosen = "claudia"
    return {
      cards: () => grokCards(chosen, t),
      choose: (id: string) => void (chosen = id),
      preview: (_: string) => {},
    }
  }
  if (name === "voices-own") return ownVoices(t)
  const more = name === "voices-more"
  const cards: VoiceCard[] = [
    cannedVoice("Aria", t("ui.tone.claudia"), { selected: true }),
    cannedVoice("Robin", t("ui.tone.iris"), { preview: more ? "playing" : "loading" }),
    cannedVoice("Kim", t("ui.tone.ara")),
    cannedVoice("旁白", t("ui.tone.rigel"), {
      unusable: t("page.voice.noText", { value: "旁白.txt" }),
      preview: undefined,
    }),
    ...(more
      ? [
          cannedVoice("晓晓", "温和、耐心"),
          cannedVoice("老周", "低沉、从容"),
          cannedVoice("Nova", "明亮、干脆"),
          cannedVoice("阿树", "松弛、随和"),
        ]
      : []),
  ]
  return {
    cards: () => cards,
    choose(id: string) {
      for (const card of cards) card.selected = card.id === id
    },
    preview(id: string) {
      for (const card of cards)
        if (card.preview !== undefined) card.preview = card.id === id && card.preview === "idle" ? "playing" : "idle"
    },
  }
}

interface PageDemo {
  tab: Tab
  form?: { list: ListName; kind: string; id: string }
  /** "Only my voice" in the middle of a reading, or getting ready for one. */
  mine?: "reading" | "full" | "checking" | "yes" | "no" | "download" | "failed" | "help"
  /** An entry that has just been tested. */
  tested?: { list: ListName; id: string }
  /** Grok last refused without saying anything of a quota. */
  unreachable?: boolean
  /** The reading-aloud list as the voices folder makes it, with or without a model for it. */
  voices?: "model" | "nomodel"
  /** What the speech model's card shows. */
  model?: "none" | "downloading" | "failed" | "ready" | "own" | "drama" | "unsuitable" | "unsupported"
}

const PAGES: Record<string, PageDemo> = {
  "page-general": { tab: "general" },
  "page-mine-on": { tab: "general" },
  "page-mine-reading": { tab: "general", mine: "reading" },
  "page-mine-full": { tab: "general", mine: "full" },
  "page-mine-checking": { tab: "general", mine: "checking" },
  "page-mine-yes": { tab: "general", mine: "yes" },
  "page-mine-no": { tab: "general", mine: "no" },
  "page-mine-help": { tab: "general", mine: "help" },
  "page-mine-download": { tab: "general", mine: "download" },
  "page-mine-failed": { tab: "general", mine: "failed" },
  "page-recognition": { tab: "recognition" },
  "page-tested": { tab: "speech", tested: { list: "speech", id: "qwen" } },
  "page-edit-engine": { tab: "general", form: { list: "engines", kind: "grok", id: "grok" } },
  "page-unreachable": { tab: "general", unreachable: true },
  "page-speech": { tab: "speech" },
  "page-voices": { tab: "speech", voices: "model" },
  "page-voices-nomodel": { tab: "speech", voices: "nomodel" },
  "page-model-none": { tab: "speech", model: "none", voices: "nomodel" },
  "page-model-downloading": { tab: "speech", model: "downloading", voices: "nomodel" },
  "page-model-failed": { tab: "speech", model: "failed", voices: "nomodel" },
  "page-model-ready": { tab: "speech", model: "ready", voices: "model" },
  "page-model-own": { tab: "speech", model: "own", voices: "model" },
  "page-model-drama": { tab: "speech", model: "drama", voices: "model" },
  "page-model-unsuitable": { tab: "speech", model: "unsuitable", voices: "model" },
  "page-model-unsupported": { tab: "speech", model: "unsupported" },
  "page-edit": { tab: "speech", form: { list: "speech", kind: "qwen", id: "qwen" } },
}
export const PAGE_DEMOS = Object.keys(PAGES)

const cannedLists: PageData = {
  lists: {
    engines: [
      { id: "grok", kind: "grok", voice: "claudia" },
      { id: "local", kind: "local" },
    ],
    recognition: [
      { id: "hex", kind: "hex" },
      { id: "whisper", kind: "whisper", url: "http://192.168.1.10:8177/inference" },
      { id: "openai", kind: "openai", url: "http://192.168.1.10:8000/v1", model: "whisper-large", enabled: false },
    ],
    speech: [
      {
        id: "qwen",
        kind: "qwen",
        name: "Aria",
        model: "/Users/me/models/Qwen3-TTS-12Hz-1.7B-Base-8bit",
        refAudio: "/Users/me/voice/aria.wav",
        refText: "/Users/me/voice/aria.txt",
      },
      { id: "remote", kind: "remote", url: "http://192.168.1.10:8765" },
      { id: "openai", kind: "openai", url: "http://192.168.1.10:8000/v1", model: "tts-1", voice: "nova" },
    ],
  },
  names: {
    "engines:grok": "Grok",
    "engines:local": "Local",
    "recognition:hex": "Hex",
    "recognition:whisper": "whisper",
    "recognition:openai": "whisper-large",
    "speech:qwen": "Aria",
    "speech:remote": "Speech service",
    "speech:openai": "tts-1",
  },
  stored: true,
  connections: {
    xai: [
      { label: "SuperGrok Subscription", kind: "signIn" },
      { label: "My xAI key", kind: "key" },
    ],
    openai: [],
  },
  detector: { ready: true, ms: 40 },
  found: {
    "engines:grok": { code: "quota", reason: "No account.", at: new Date(2026, 11, 25, 14, 5).getTime() },
  },
}

const problem = (file: string, code: string, value?: string) => [`speech:voice:${file}`, { code, value }] as const

/** Voices of the folder: one in use, one off, one that lacks its text and one whose files are gone. */
function folderVoices(model: boolean): Pick<PageData, "voices" | "names"> & { speech: PageData["lists"]["speech"] } {
  const directory = "/Users/me/.config/opencode-sayso/voices"
  const speech = ["小雨", "Aria", "阿哲 1", "旁白"].map((file, index) => ({
    id: `voice:${file}`,
    kind: "voice",
    file,
    enabled: index === 0 || index === 3,
  }))
  return {
    speech,
    names: Object.fromEntries(speech.map((entry) => [`speech:${entry.id}`, entry.file])),
    voices: {
      directory,
      reveal: directory,
      model,
      problems: Object.fromEntries([
        ...(model ? [] : [problem("小雨", "noModel"), problem("Aria", "noModel")]),
        problem("阿哲 1", "noText", "阿哲 1.txt"),
        problem("旁白", "gone"),
      ]),
    },
  }
}

const HOME = "/Users/me"
const MODEL: SpeechModel = {
  supported: true,
  ready: true,
  source: "downloaded",
  path: `${HOME}/.local/share/opencode-sayso/models/Qwen3-TTS-12Hz-1.7B-Base-8bit@e7dd058`,
  environment: true,
  uv: true,
  bytes: 3_102_000_000,
  chosen: false,
  chosenTrained: false,
  system: true,
  from: { address: "https://huggingface.co", by: "default" },
  to: { folder: `${HOME}/.local/share/opencode-sayso/models`, by: "default" },
  begun: false,
}
const none: SpeechModel = { ...MODEL, ready: false, environment: false, source: undefined, path: undefined }

const MODELS: Record<NonNullable<PageDemo["model"]>, SpeechModel> = {
  none,
  downloading: { ...none, environment: true, work: { step: "model", percent: 42 } },
  failed: { ...none, environment: true, failure: { code: "stalled" } },
  ready: MODEL,
  own: {
    ...MODEL,
    chosen: true,
    chosenTrained: true,
    custom: { path: `${HOME}/Models/my-voice-model`, speakers: ["aria"] },
  },
  drama: {
    ...MODEL,
    chosen: true,
    source: "chosen",
    path: `${HOME}/Models/drama-3-8bit`,
    facts: { [`${HOME}/Models/drama-3-8bit`]: { precision: "8-bit", bytes: 41_550_000_000, family: "drama3" } },
  },
  unsuitable: { ...MODEL, problem: { code: "voiceDesign", path: `${HOME}/Models/voice-design` } },
  unsupported: { ...none, supported: false },
}

/** The settings page of a canned picture: its lists, the tab, and a form to have open. */
export function demoPage(name: string | null, names = { local: "Local", remote: "Speech service" }) {
  const shown = name ? PAGES[name] : undefined
  if (!shown) return undefined
  return {
    tab: shown.tab,
    form: shown.form,
    mine: shown.mine,
    tested: shown.tested,
    /** What stood in for what on a call that is on, as `page-general` shows it. */
    fallbacks:
      name === "page-general"
        ? [{ list: "engines" as const, code: "quota" as const, from: "Grok", to: names.local, reason: "No account." }]
        : undefined,
    /** "Only my voice" as `page-mine-on` and the rest show it: what each step would answer. */
    async voice(action: string) {
      const read = /^page-mine-(on|yes|no|checking|help)$/.test(name!)
      const enrolled = action === "finish" || (action === "state" && read)
      return { enrolled, on: enrolled, chinese: true, ...(action === "start" ? { url: "", token: "" } : {}) }
    },
    async call<T>(method: string): Promise<T> {
      const states = {
        "engines:grok": { ready: true },
        "engines:local": { ready: true },
        "recognition:hex": { ready: true },
        "recognition:whisper": { ready: false, reason: "Unable to connect. Is the computer able to access the url?" },
        "speech:qwen": { ready: true },
        "speech:remote": { ready: true },
      }
      const found = cannedLists.found["engines:grok"]
      const folder = shown.voices && folderVoices(shown.voices === "model")
      if (folder) for (const entry of folder.speech) Object.assign(states, { [`speech:${entry.id}`]: { ready: true } })
      const lists = {
        ...cannedLists,
        ...(shown.unreachable ? { found: { "engines:grok": { ...found, code: "unreachable" as const } } } : {}),
        names: { ...cannedLists.names, "engines:local": names.local, "speech:remote": names.remote },
        ...(folder
          ? {
              lists: { ...cannedLists.lists, speech: folder.speech },
              names: { ...cannedLists.names, ...folder.names },
              voices: folder.voices,
            }
          : {}),
      }
      if (shown.model === "own")
        Object.assign(lists, {
          lists: {
            ...lists.lists,
            speech: [...lists.lists.speech, { id: "speaker:aria", kind: "speaker", speaker: "aria", enabled: false }],
          },
          names: { ...lists.names, "speech:speaker:aria": "Aria" },
        })
      const model = MODELS[shown.model ?? "ready"]
      const answers: Record<string, unknown> = {
        model,
        lists,
        states: { states },
        test: { ready: true, firstSound: 640 },
      }
      return (answers[method] ?? { saved: true }) as T
    },
  }
}

export function demoState(
  name: string | null,
  session: () => string | undefined,
  text: (key: MessageKey, variables?: Variables) => string,
  local = "Local",
): (() => CallState) | undefined {
  if (!name || !(DEMOS as readonly string[]).includes(name)) return undefined
  const demo = name as Demo
  const started = Date.now()
  const live: CallState = {
    phase: "live",
    callID: "demo",
    voice: "claudia",
    model: "grok-voice-latest",
    call: 2,
    muted: false,
    startedAt: started - 97_000,
    liveAt: started - 95_000,
    inputLevel: 0.05,
    micLevel: 0,
    speakerLevel: 0,
    queued: 0,
    devices: { input: "MacBook Pro Microphone", output: "MacBook Pro Speakers" },
    // As the server names what the session is doing.
    mainActivity: "reading files",
    entries: entries(started, text("connected")),
    revision: 1,
  }
  // A direct call so far: each message as the task it became, and each passage that was read.
  const said: Entry[] = [
    { id: "d11", kind: "notice", text: text("connectedDirect"), tone: "info", at: started - 95_000 },
    {
      id: "d12",
      kind: "task",
      taskID: "t1",
      text: "帮我在项目里创建一个文件，名字叫 hello.txt，内容写 hello。",
      status: "done",
      at: started - 90_000,
    },
    {
      id: "d13",
      kind: "assistant",
      text: "hello.txt 已经创建好，内容是 hello。",
      arrivals: [],
      final: true,
      at: started - 70_000,
    },
    {
      id: "d14",
      kind: "notice",
      text: text("unsentWithdrawn", { text: "把它改成大写。" }),
      tone: "info",
      at: started - 40_000,
    },
  ]
  const noSound = text("noInput", { device: "USB Microphone" })
  const told = (code: MessageKey): Partial<CallState> => ({
    ...fallen,
    mainActivity: undefined,
    told: code,
    entries: [...said, { id: "d15", kind: "notice", text: text(code), tone: "error", at: started }],
  })
  const ended = (error: string): Partial<CallState> => ({
    phase: "error",
    error,
    mainActivity: undefined,
    entries: [...said, { id: "d15", kind: "notice", text: error, tone: "error", at: started }],
  })
  // The time Grok's quota came back on the day these were drawn.
  const returns = new Date(2026, 11, 26, 4, 1).getTime()
  const dropped = text("failureDropped", { detail: "closed (1006)" })
  const fallen: Partial<CallState> = {
    mode: "direct",
    engine: "local",
    switched: true,
    using: { engine: local, voice: "Aria" },
    fallbacks: [
      { list: "engines", code: "quota", from: "Grok", to: local, reason: "The gateway has no Grok account free." },
    ],
  }
  const states: Record<Demo, Partial<CallState>> = {
    connecting: { phase: "connecting", liveAt: 0, entries: [], mainActivity: undefined, devices: undefined },
    asking: { phase: "connecting", liveAt: 0, entries: [], mainActivity: undefined, asking: "OpenCode" },
    listening: { inputLevel: 0.12 },
    thinking: { voiceActivity: "Sending to the session" },
    // Heard this instant, whenever the picture is taken.
    speaking: { speakerLevel: 0.62, spokeAt: Number.MAX_SAFE_INTEGER },
    muted: { muted: true },
    silent: {
      inputLevel: 0,
      noInput: "USB Microphone",
      devices: { input: "USB Microphone", output: "MacBook Pro Speakers" },
      entries: [...live.entries, { id: "d10", kind: "notice", text: noSound, tone: "error", at: started }],
    },
    reconnecting: {
      phase: "connecting",
      reconnecting: true,
      mainActivity: undefined,
      entries: [
        ...live.entries,
        {
          id: "d10",
          kind: "notice",
          text: text("reconnecting", { detail: "closed (1006)" }),
          tone: "error",
          at: started,
        },
      ],
    },
    error: {
      phase: "error",
      error: dropped,
      mainActivity: undefined,
      entries: [
        ...live.entries,
        {
          id: "d10",
          kind: "notice",
          text: dropped,
          tone: "error",
          at: started,
        },
      ],
    },
    elsewhere: {},
    voices: { ...fallen, fallbacks: undefined, switched: false, mainActivity: undefined, entries: said },
    "voices-more": { ...fallen, fallbacks: undefined, switched: false, mainActivity: undefined, entries: said },
    "voices-grok": {
      mode: "direct",
      using: { engine: "Grok", voice: "Claudia" },
      mainActivity: undefined,
      entries: said,
    },
    "voices-own": { ...fallen, fallbacks: undefined, switched: false, mainActivity: undefined, entries: said },
    // Just after the change: the strip says why.
    "local-note": { ...fallen, note: fallen.fallbacks?.[0], mainActivity: undefined, entries: said },
    "local-reading": {
      ...fallen,
      speakerLevel: 0.62,
      spokeAt: Number.MAX_SAFE_INTEGER,
      mainActivity: undefined,
      entries: said,
    },
    "left-out": {
      mode: "direct",
      mainActivity: undefined,
      entries: said,
      // Held on the strip for the picture: it is dated ahead.
      leftOut: { id: "demo", text: "那个报表下午发给王经理吧。", at: Date.now() + 600_000 },
    },
    "told-unread": told("readUnavailable"),
    "told-ask": told("askUnread"),
    "told-unheard": told("hearingUnavailable"),
    "told-instead": told("readInstead"),
    "no-voice": ended(unavailableText(text, undefined)),
    "no-quota": ended(unavailableText(text, { quota: true, until: returns })),
    "no-grok": ended(unavailableText(text, { unreachable: true })),
    "grok-ended": ended(text("failureNoGrok")),
    "no-local": ended(unavailableText(text, { lack: "hexMissing", keyless: true })),
    "told-hearing": told("hearingInstead"),
    "told-local": told("localUnreachable"),
    "quota-ended": ended(text("failureNoQuotaUntil", { time: clockTime(returns) })),
    direct: { mode: "direct", inputLevel: 0.12, mainActivity: undefined, entries: said },
    "direct-muted": { mode: "direct", muted: true, mainActivity: undefined, entries: said },
    hearing: {
      mode: "direct",
      inputLevel: 0.4,
      mainActivity: undefined,
      entries: said,
      draft: { id: "demo", state: "speaking", text: "再看一下 package.json 里有没有" },
    },
    holding: {
      mode: "direct",
      mainActivity: undefined,
      entries: said,
      draft: {
        id: "demo",
        state: "holding",
        text: "再看一下 package.json 里有没有 test script。",
        until: started + 1_500,
      },
    },
    parked: {
      mode: "direct",
      mainActivity: undefined,
      entries: said,
      draft: {
        id: "demo",
        state: "parked",
        text: "再看一下 package.json 里有没有 test script。",
        until: started + 30_000,
      },
    },
    reading: {
      mode: "direct",
      speakerLevel: 0.62,
      spokeAt: Number.MAX_SAFE_INTEGER,
      mainActivity: undefined,
      entries: [
        ...said,
        {
          id: "d15",
          kind: "assistant",
          text: "package.json 里有 test script，",
          arrivals: [],
          final: false,
          at: started,
        },
      ],
    },
  }
  const state: CallState = { ...live, ...states[demo] }
  return () => {
    state.sessionID = demo === "elsewhere" ? "demo-other-session" : session()
    return state
  }
}

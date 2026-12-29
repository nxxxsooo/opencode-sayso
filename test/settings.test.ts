import { describe, expect, test } from "bun:test"

import type { CallState, Setup } from "../gui/call/core"
import { NOTE_FOR } from "../gui/call/core"
import de from "../gui/locales/de.json"
import en from "../gui/locales/en.json"
import zh from "../gui/locales/zh.json"
import zht from "../gui/locales/zht.json"
import {
  DEFAULTS,
  LANGUAGES,
  SETTLE_MS,
  callPatch,
  callSettings,
  changedKeys,
  engineStart,
  fallbackText,
  knownFollowUp,
  watchFollowUp,
  parseSettings,
  settingsStore,
  settingsView,
  settling,
  type Settings,
} from "../gui/settings"
import { grokCards, readerName, stripView } from "../gui/ui/model"
import { TONES, VOICES } from "../gui/voices"
import { LOCATION, fakeCall } from "./support/call"
import { FakeClock } from "./support/clock"

const catalogs: Record<string, Record<string, string>> = { en, zh, zht, de }
const t = (key: string, variables: Record<string, string | number> = {}) =>
  (catalogs.en[key] ?? key).replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => String(variables[name]))

/** The host's saved value: whatever was last written, as a restarted app reads it back. */
function saved(initial?: unknown) {
  let kept = JSON.stringify(initial ?? DEFAULTS)
  return {
    Get: (): unknown => JSON.parse(kept),
    Set: (value: Settings) => void (kept = JSON.stringify(value)),
  }
}

describe("settings", () => {
  test("start at normal speed, with the language found, nothing polished and the list's order", () => {
    expect(parseSettings(undefined)).toEqual({
      speed: 1,
      language: "auto",
      polish: false,
      engine: "",
      hold: 1,
      autoGain: false,
      pushToTalk: false,
      offerMeeting: true,
    })
    expect(parseSettings({ autoGain: true }).autoGain).toBe(true)
    expect([0.1, 9, 1.2000000000000002].map((hold) => parseSettings({ hold }).hold)).toEqual([0.5, 3, 1.2])
  })

  test("replace what is wrong with the default and keep what is right", () => {
    expect(parseSettings({ speed: "fast", language: "es-nowhere", polish: "yes", engine: 3 })).toEqual(DEFAULTS)
    expect(parseSettings({ language: "pt-BR", polish: true, engine: "local" })).toEqual({
      speed: 1,
      language: "pt-BR",
      polish: true,
      engine: "local",
      hold: 1,
      autoGain: false,
      pushToTalk: false,
      offerMeeting: true,
    })
    expect(parseSettings({ speed: 0.1 }).speed).toBe(0.7)
    expect(parseSettings({ speed: 9 }).speed).toBe(1.5)
    expect(parseSettings({ speed: 1.2000000000000002 }).speed).toBe(1.2)
    expect(parseSettings({ speed: Number.NaN }).speed).toBe(1)
  })

  test("name what changed", () => {
    expect(changedKeys(DEFAULTS, { ...DEFAULTS })).toEqual([])
    expect(changedKeys(DEFAULTS, { ...DEFAULTS, speed: 1.3, polish: true })).toEqual(["speed", "polish"])
  })

  test("are remembered by the next start", () => {
    const value = saved()
    const kept = {
      speed: 1.4,
      language: "zh",
      polish: true,
      engine: "local",
      hold: 2,
      autoGain: true,
      pushToTalk: true,
      offerMeeting: false,
    } as const
    settingsStore(value).set(kept)
    expect(settingsStore(value).get()).toEqual(kept)
    expect(settingsStore(saved({ speed: "3" })).get()).toEqual(DEFAULTS)
  })
})

const SETUP: Setup = {
  engines: [
    { id: "grok", name: "Grok", kind: "grok", enabled: true },
    { id: "local", name: "Local", kind: "local", enabled: true },
  ],
  voice: "sirius",
  localVoice: "Aria",
  local: { ready: true },
}

const view = (input: Partial<Parameters<typeof settingsView>[0]> = {}) =>
  settingsView({ settings: DEFAULTS, t, setup: SETUP, ...input })

const polishDetail = (polishedBy?: string) =>
  view({ polishedBy, t: (key, variables) => `${key} ${variables?.model ?? ""}`.trim() }).polishDetail

describe("popover", () => {
  test("shows the speed and the language", () => {
    const shown = view()
    expect(shown.speed?.text).toBe("1.0x")
    expect(shown.language.options.slice(0, 3)).toEqual([
      { value: "auto", label: "Automatic" },
      { value: "zh", label: "中文" },
      { value: "en", label: "English" },
    ])
  })

  test("marks the chosen one of Grok's voices, with no way to try one, which would cost quota", () => {
    const cards = grokCards("sirius", t)
    expect(cards.filter((voice) => voice.selected)).toEqual([
      { id: "sirius", name: "Sirius", line: "Clever & playful", selected: true },
    ])
    expect([cards.length, cards.some((voice) => voice.preview !== undefined)]).toEqual([VOICES.length, false])
    expect(grokCards("custom1", t).some((voice) => voice.selected)).toBe(false)
  })

  test("says under the switch whose model polishes, or that nothing would", () => {
    expect([polishDetail("Claude"), polishDetail("none"), polishDetail()]).toEqual([
      "ui.polishDetail Claude",
      "ui.polishUnavailable",
      "ui.polishDetailUnknown",
    ])
  })

  test("offers every language Grok lists, once", () => {
    const codes = LANGUAGES.map(([code]) => code)
    expect(new Set(codes).size).toBe(codes.length)
    expect(codes).toHaveLength(21)
  })
})

const state = (voice: string, engine?: "local") => ({ voice, engine }) as CallState

const strip = (patch: Partial<CallState>) =>
  stripView({
    state: {
      phase: "live",
      engine: "local",
      using: { engine: "Local", voice: "Aria" },
      liveAt: 0,
      entries: [],
      ...patch,
    } as CallState,
    stage: "listening",
    sessionID: "main",
    sessionTitle: undefined,
    can: { ok: true },
    now: 60_000,
    dismissed: false,
    t,
  })

describe("the engines", () => {
  test("are no choice where there is one, unless a choice has to be undone", () => {
    const one = { ...SETUP, engines: SETUP.engines.slice(0, 1) }
    expect(view({ setup: null }).engine).toBeUndefined()
    expect(view({ setup: one }).engine).toBeUndefined()
    expect(view({ setup: one, settings: { ...DEFAULTS, engine: "grok" } }).engine?.value).toBe("grok")
  })

  test("are offered in their order", () => {
    const shown = view()
    expect(shown.engine?.options.map((option) => [option.value, option.label])).toEqual([
      ["", "In list order"],
      ["grok", "Grok"],
      ["local", "Local"],
    ])
    expect([shown.engine?.detail, shown.speed?.value]).toEqual(["Grok → Local", 1])
  })

  test("is named in a start only when the user chose, and restarts a running call", () => {
    expect(engineStart(DEFAULTS, SETUP)).toEqual({ engine: undefined, expectLocal: false })
    expect(engineStart({ engine: "local" }, SETUP)).toEqual({ engine: "local", expectLocal: true })
    // An entry that has been removed since is no choice any more.
    expect(engineStart({ engine: "gone" }, SETUP)).toEqual({ engine: undefined, expectLocal: false })
    expect(callPatch({ ...DEFAULTS, engine: "local" }, ["engine", "speed"])).toEqual({ speed: 1 })
    // The microphone and the levels that go with it are set as a call starts.
    expect(callPatch({ ...DEFAULTS, autoGain: true }, ["autoGain"])).toEqual({})
    expect(callPatch({ ...DEFAULTS, pushToTalk: true, offerMeeting: false }, ["pushToTalk"])).toEqual({})
  })

  test("say why one stood in for another, in a few words", () => {
    const fallback = { list: "engines", from: "Grok", to: "Local", reason: "" } as const
    expect([
      fallbackText({ ...fallback, code: "quota" }, t),
      fallbackText({ ...fallback, code: "unreachable" }, t),
      fallbackText({ ...fallback, code: "keyless" }, t),
      fallbackText({ ...fallback, code: "failed" }, t),
      fallbackText({ ...fallback, list: "speech", code: "failed", to: "Aria" }, t),
    ]).toEqual(["Grok out of quota", "Grok cannot be reached", "Grok has no key", "Grok unavailable", "Now using Aria"])
  })

  test("name the reader on the strip, never one of Grok's voices on the local engine", () => {
    const local = { ...state("local", "local"), using: { engine: "Local", voice: "Aria" } }
    expect(readerName(local, "luna")).toBe("Aria")
    expect(readerName(state("luna"))).toBe("Luna")
  })

  test("show on the strip who listens and speaks, and why only for a while", () => {
    const fallback = { list: "engines", code: "quota", from: "Grok", to: "Local", reason: "No account." } as const
    expect([strip({})?.detail, strip({})?.help]).toEqual(["Local · Aria", undefined])
    expect(strip({ fallbacks: [fallback], note: fallback })?.detail).toBe("Grok out of quota")
    // Afterwards the line is what it always is, and the reason stays in its tooltip.
    expect([strip({ fallbacks: [fallback] })?.detail, strip({ fallbacks: [fallback] })?.help]).toEqual([
      "Local · Aria",
      "Grok out of quota: No account.",
    ])
  })

  test("is told to the server at the start, shown from then on, and taken over to mid-call", async () => {
    const f = fakeCall()
    await f.core.start({ sessionID: "main", location: LOCATION, engine: "local", expectLocal: true })
    expect(f.started[0]?.engine).toBe("local")
    expect(f.notices()).toContain("info: Starting the local voice…")
    await f.core.stop()
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.started[1] && "engine" in f.started[1]).toBe(false)
    expect(f.core.state.engine).toBeUndefined()
    f.emit({ name: "link", callID: "call", state: "reconnecting" })
    f.emit({ name: "link", callID: "call", state: "restored", engine: "local", switched: true })
    expect([f.core.state.engine, f.core.state.switched]).toEqual(["local", true])
    const fallback = { list: "engines", code: "quota", from: "Grok", to: "Local", reason: "" } as const
    f.emit({ name: "using", callID: "call", engine: "Local", voice: "Aria", fallback })
    expect([f.core.state.note, f.core.state.using]).toEqual([fallback, { engine: "Local", voice: "Aria" }])
    await f.clock.advance(NOTE_FOR)
    expect([f.core.state.note, f.core.state.fallbacks]).toEqual([undefined, [fallback]])
  })
})

describe("voices", () => {
  test("are Grok's built-in ones, Claudia first", () => {
    expect(VOICES.join(" ")).toBe(
      "claudia carina zagan helix orion luna iris altair zenith perseus helios lux kepler rigel cosmo celeste ursa " +
        "sirius lumen castor naksh atlas aurora liora ara eve leo rex sal",
    )
  })

  test("have a tone in every language", () => {
    for (const voice of VOICES) {
      expect(catalogs.en[`ui.tone.${voice}`]).toBe(TONES[voice])
      for (const catalog of Object.values(catalogs)) expect(catalog[`ui.tone.${voice}`]).toBeTruthy()
    }
  })
})

describe("a call's settings", () => {
  test("go with the start, and a change goes to the running call without starting it again", async () => {
    const f = fakeCall()
    expect(await f.core.settings({ speed: 1.2 })).toBeUndefined()
    await f.core.start({
      sessionID: "main",
      location: LOCATION,
      settings: callSettings({ ...DEFAULTS, speed: 1.3 }),
    })
    expect(f.started[0]?.settings).toEqual({ speed: 1.3, language: "auto", polish: false, hold: 1, autoGain: false })
    const stops = f.calls.filter((call) => call.startsWith("rpc.stop")).length
    expect(await f.core.settings(callPatch({ ...DEFAULTS, polish: true }, ["engine", "polish"]))).toBe(true)
    expect(f.calls.at(-1)).toBe('rpc.settings {"polish":true}')
    expect(f.calls.filter((call) => call.startsWith("rpc.stop"))).toHaveLength(stops)
  })

  test("take a dragged speed when it is let go of or has rested", () => {
    const sent: number[] = []
    const clock = new FakeClock()
    const speed = settling(
      (value) => sent.push(value),
      (ms, run) => clock.after(ms, run),
    )
    speed.change(1.1, false)
    clock.advance(SETTLE_MS - 1)
    speed.change(1.2, false)
    clock.advance(SETTLE_MS - 1)
    expect(sent).toEqual([])
    clock.advance(1)
    expect(sent).toEqual([1.2])
    speed.change(1.3, false)
    speed.change(1.4, true)
    clock.advance(SETTLE_MS * 2)
    expect(sent).toEqual([1.2, 1.4])
  })
})

test("the follow-up behaviour last seen stands while the app does not show it", () => {
  expect(knownFollowUp("queue", "steer")).toBe("queue")
  expect(knownFollowUp("steer", "queue")).toBe("steer")
  expect(knownFollowUp("send", "queue")).toBe("queue")
  expect(knownFollowUp(null, "queue")).toBe("queue")
})

test("the follow-up behaviour is looked at with no call on, and kept", () => {
  let stored = "steer" as "steer" | "queue"
  let shown = "send" as "send" | "queue"
  let looks: (() => void) | undefined
  const told: string[] = []
  const watched = watchFollowUp(
    () => shown,
    { Get: () => stored, Set: (value) => void (stored = value) },
    (value) => told.push(value),
    (run) => {
      looks = run
      return () => {}
    },
  )
  watched.look()
  shown = "queue"
  looks?.()
  expect(stored).toBe("queue")
  expect(told).toEqual(["steer", "queue"])
})

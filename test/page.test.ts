import { describe, expect, test } from "bun:test"

import { PAGE_DEMOS, demoPage } from "../gui/demo"
import de from "../gui/locales/de.json"
import en from "../gui/locales/en.json"
import zh from "../gui/locales/zh.json"
import zht from "../gui/locales/zht.json"
import {
  Page,
  entryState,
  localCards,
  modelNotice,
  modelRows,
  selectedModel,
  shortPath,
  voiceFor,
  type SpeechModel,
  type PageData,
} from "../gui/page"
import { entryMenu } from "../gui/ui/model"
import { VoiceProblem, filled } from "../src/shared/entries"

const catalog = en as Record<string, string>
const t = (key: string, variables: Record<string, string | number> = {}) =>
  (catalog[key] ?? key).replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => String(variables[name]))

async function data() {
  return structuredClone(await demoPage("page-general")!.call<PageData>("lists"))
}

/** A page whose server is this test. */
async function opened(answers: Record<string, unknown> = {}) {
  const lists = await data()
  const asked: [method: string, input: Record<string, unknown>][] = []
  const page = new Page(
    {
      now: () => 1_000,
      async call<T>(method: string, input: Record<string, unknown>) {
        asked.push([method, input])
        if (method in answers) return answers[method] as T
        if (method === "save") return { saved: true } as T
        return (method === "lists" ? lists : { states: {} }) as T
      },
    },
    () => {},
  )
  await page.refresh()
  const saved = () => asked.findLast(([method]) => method === "save")?.[1].lists as PageData["lists"]
  return { page, asked, saved }
}

const ids = (entries: { id?: string }[]) => entries.map((entry) => entry.id)

describe("the settings page", () => {
  test("has canned lists for every picture", () => {
    for (const name of PAGE_DEMOS) expect(demoPage(name)).toBeDefined()
    expect(demoPage("listening")).toBeUndefined()
  })

  test("stores the order, the switches and a removal as the server is to have them", async () => {
    const { page, saved } = await opened()
    await page.move("recognition", "whisper", -1)
    expect(ids(saved().recognition)).toEqual(["whisper", "hex", "openai"])
    await page.toggle("engines", "grok", false)
    expect(saved().engines[0]).toMatchObject({ id: "grok", enabled: false })
    // A removal is asked about before it is made.
    await page.remove("speech", "remote")
    expect(page.removing).toBe("speech:remote")
    await page.remove("speech", "remote")
    expect(ids(saved().speech)).toEqual(["qwen", "openai"])
  })

  test("adds an entry once what it needs is filled in, and says what is empty", async () => {
    const { page, saved } = await opened()
    page.edit("speech", "remote")
    await page.commit()
    expect([page.error?.key, page.error?.detail]).toEqual(["page.required", "url"])
    expect(saved()).toBeUndefined()
    page.set("url", " http://192.168.1.20:8765 ")
    page.set("name", "")
    await page.commit()
    expect(saved().speech.at(-1)).toEqual({ kind: "remote", url: "http://192.168.1.20:8765" })
    expect(page.draft).toBeUndefined()
  })

  test("does not replace stored lists that cannot be read with a pick", async () => {
    const lists = { ...(await data()), unreadable: true, problem: "The stored voice settings cannot be read." }
    const { page, saved } = await opened({ lists })
    expect(await page.use("speech", "remote")).toBe(false)
    expect(saved()).toBeUndefined()
    expect(page.error?.detail).toBe(lists.problem)
  })

  test("reads the lists again instead of writing over what another window changed", async () => {
    const { page, asked } = await opened({ save: { saved: false, conflict: true } })
    const before = asked.length
    await page.toggle("engines", "grok", false)
    expect(page.error?.key).toBe("page.conflict")
    expect(asked.slice(before).map(([method]) => method)).toEqual(["save", "lists", "model", "states"])
    expect(page.data?.lists.engines[0].enabled).not.toBe(false)
  })

  test("keeps what was typed when the server will not have it", async () => {
    const { page } = await opened({ save: { saved: false, reason: "speech.3.url: Invalid URL" } })
    page.edit("speech", "remote")
    page.set("url", "nowhere")
    await page.commit()
    expect(page.draft?.values.url).toBe("nowhere")
    expect(page.error).toEqual({ key: "page.saveFailed", detail: "speech.3.url: Invalid URL" })
  })

  test("says in its own words that a save failed for a reason nobody gave", async () => {
    const { page } = await opened({
      get save(): never {
        throw new Error("RPC call failed")
      },
    })
    await page.toggle("engines", "grok", false)
    expect(page.error).toEqual({ key: "page.saveUnknown", detail: "" })
    for (const locale of [de, en, zh, zht]) expect((locale as Record<string, string>)["page.saveUnknown"]).toBeTruthy()
  })

  test("asks before the lists are given up for the plugin options, and gives them up at the second press", async () => {
    const { page, asked } = await opened()
    expect(await page.reset()).toBe(false)
    expect(page.removing).toBe("reset")
    expect(asked.some(([method]) => method === "save")).toBe(false)
    await page.reset()
    expect(asked.findLast(([method]) => method === "save")?.[1]).toMatchObject({ reset: true })
    expect(page.removing).toBeUndefined()
  })

  test("clears a parameter that was emptied, and keeps one the form has no field for", async () => {
    const { page, saved } = await opened()
    page.data!.lists.speech[2] = { ...page.data!.lists.speech[2], integration: "mine", keyEnv: "KEY" }
    page.edit("speech", "openai", "openai")
    page.set("keyEnv", "")
    await page.commit()
    expect(saved().speech[2]).toEqual({
      id: "openai",
      kind: "openai",
      url: "http://192.168.1.10:8000/v1",
      model: "tts-1",
      voice: "nova",
      integration: "mine",
    })
  })

  test("tries an entry only when asked, the draft as it is written", async () => {
    const { page, asked } = await opened({ test: { ready: false, reason: "HTTP 404", ms: 12 } })
    expect(asked.map(([method]) => method)).toEqual(["lists", "model", "states"])
    page.edit("recognition", "whisper")
    page.set("url", "http://192.168.1.20:8177/inference")
    await page.test("recognition")
    expect(asked.at(-1)).toEqual([
      "test",
      { entry: { list: "recognition", value: { kind: "whisper", url: "http://192.168.1.20:8177/inference" } } },
    ])
    expect(page.trials.get("draft")?.reason).toBe("HTTP 404")
  })

  test("says of an entry what is known of it", async () => {
    const lists = await data()
    const state = (input: Partial<Parameters<typeof entryState>[0]>) =>
      entryState({ list: "engines", entry: lists.lists.engines[0], data: lists, states: {}, ...input }, t).text
    expect(state({})).toBe("Out of quota · 14:05")
    const paused = {
      "engines:grok": { code: "unreachable" as const, reason: "503", at: lists.found["engines:grok"].at },
    }
    expect(state({ data: { ...lists, found: paused } })).toBe("Cannot be reached at the moment · 14:05")
    expect(state({ trial: { ready: true, ms: 900, firstSound: 1_400 } })).toBe("Ready · first sound 1.4 s")
    expect(state({ entry: { id: "local", kind: "local" }, states: { "engines:local": { ready: true } } })).toBe("Ready")
    expect(state({ list: "speech", entry: lists.lists.speech[2] })).toBe("Not tested")
    expect(state({ list: "recognition", entry: lists.lists.recognition[2] })).toBe("Off")
  })
})

describe("names in the app", () => {
  const catalogs = { en, zh, zht, de } as Record<string, Record<string, string>>

  test("are one string per language for the product, without OpenCode", () => {
    expect(Object.values(catalogs).map((words) => words.name)).toEqual(["Say So", "Say So", "Say So", "Say So"])
    expect(Object.values(catalogs).flatMap(Object.values).join()).not.toMatch(/OpenCode[ -]Live/)
  })

  test("are translated for an entry that was given none, and kept as typed otherwise", () => {
    const lists = {
      engines: [{ kind: "local" as const }, { kind: "local" as const, name: "Local" }],
      recognition: [],
      speech: [{ kind: "remote" as const, url: "http://x" }],
    }
    const shown = filled(lists, { local: "本地", remote: "朗读服务" })
    expect([...shown.engines, ...shown.speech].map((entry) => entry.name)).toEqual(["本地", "Local", "朗读服务"])
  })
})

describe("edits made one after another", () => {
  /** A page whose server has lists at a revision, and answers each save when told to. */
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- of these tests alone
  async function held() {
    const lists = await data()
    let revision = "r1"
    const saves: { input: Record<string, unknown>; answer(saved: boolean, next?: string): void }[] = []
    const page = new Page(
      {
        now: () => 1_000,
        async call<T>(method: string, input: Record<string, unknown>) {
          if (method === "lists") return { ...structuredClone(lists), revision } as T
          if (method !== "save") return { states: {} } as T
          return new Promise<T>((resolve) =>
            saves.push({
              input,
              answer(saved, next = "") {
                if (saved) revision = next
                resolve((saved ? { saved, revision: next } : { saved, conflict: true }) as T)
              },
            }),
          )
        },
      },
      () => {},
    )
    await page.refresh()
    const bases = () => saves.map((save) => save.input.revision)
    return { page, saves, bases, outside: (next: string) => (revision = next) }
  }

  // oxlint-disable-next-line unicorn/consistent-function-scoping -- of these tests alone
  const turn = () => Bun.sleep(1)

  test("each carry the revision they were made from, the next one that of the edit before it", async () => {
    const { page, saves, bases, outside } = await held()
    const first = page.toggle("engines", "grok", false)
    const second = page.move("recognition", "whisper", -1)
    await turn()
    saves[0].answer(true, "r2")
    // Another window saves before the second edit goes: it was not made from that.
    outside("r9")
    await first
    await turn()
    expect(bases()).toEqual(["r1", "r2"])
    saves[1].answer(false)
    await second
  })

  test("are dropped after a conflict, a reset among them, and the lists are read again", async () => {
    const { page, saves, bases, outside } = await held()
    const first = page.toggle("engines", "grok", false)
    const second = page.move("recognition", "whisper", -1)
    await page.reset()
    const third = page.reset()
    await turn()
    outside("r9")
    saves[0].answer(false)
    expect(await Promise.all([first, second, third])).toEqual([false, false, false])
    expect(bases()).toEqual(["r1"])
    expect(page.data?.revision).toBe("r9")
    expect(page.error?.key).toBe("page.conflict")
  })

  test("that leave the lists as they were before, give their revision again and the next goes from it", async () => {
    const { page, saves, bases, outside } = await held()
    // A revision is made from what the lists hold: moved down and back, it is the first one again.
    const down = page.move("recognition", "hex", 1)
    const back = page.move("recognition", "hex", -1)
    await turn()
    saves[0].answer(true, "r2")
    await turn()
    saves[1].answer(true, "r1")
    await Promise.all([down, back])
    const next = page.toggle("engines", "grok", false)
    await turn()
    expect(bases()).toEqual(["r1", "r2", "r1"])
    saves[2].answer(true, "r3")
    await next
    // Another window puts the lists back to what this page has been past.
    outside("r2")
    await page.refresh(true)
    const after = page.toggle("engines", "grok", true)
    await turn()
    expect(bases().at(-1)).toBe("r2")
    saves[3].answer(true, "r4")
    await after
  })

  test("a reset carries the revision too", async () => {
    const { page, saves, bases } = await held()
    await page.reset()
    const reset = page.reset()
    await turn()
    saves[0].answer(true, "r2")
    await reset
    expect(bases()).toEqual(["r1"])
  })

  test("a form is stored against what it was opened on, moved on only by the page's own edits", async () => {
    const { page, saves, bases, outside } = await held()
    page.edit("speech", "remote")
    page.set("url", "http://192.168.1.20:8765")
    const own = page.toggle("engines", "grok", false)
    await turn()
    saves[0].answer(true, "r2")
    await own
    outside("r9")
    await page.refresh(true)
    const form = page.commit()
    await turn()
    expect(bases()).toEqual(["r1", "r2"])
    saves[1].answer(false)
    await form
  })
})

const folderPage = (name = "page-voices") => demoPage(name)!.call<PageData>("lists")
const said = (shown: PageData, file: string, states = {}) =>
  entryState(
    { list: "speech", entry: shown.lists.speech.find((entry) => entry.file === file)!, data: shown, states },
    t,
  )
const offered = (kept: boolean) => entryMenu({ kept }, t).map((item) => item.id)

describe("the voices of the folder on the settings page", () => {
  test("say whether they can be used, on or off, and why not in the interface's words", async () => {
    const shown = await folderPage()
    const ready = { "speech:voice:Aria": { ready: true } }
    expect(said(shown, "Aria", ready)).toEqual({ text: "Ready", tone: "weak" })
    expect(said(shown, "阿哲 1")).toEqual({ text: "Text 阿哲 1.txt is missing", tone: "weak" })
    expect(said(shown, "旁白")).toEqual({ text: "Its files are gone", tone: "bad" })
    expect(said(await folderPage("page-voices-nomodel"), "小雨").text).toBe(
      "The speech model is not there yet: see above",
    )
    for (const each of [en, zh, zht, de] as Record<string, string>[])
      for (const code of VoiceProblem.options) expect(each[`page.voice.${code}`]).toBeTruthy()
  })

  test("are cards, of which the first that is on is in use", async () => {
    const cards = localCards(await folderPage(), t, { voice: "voice:Aria", state: "loading" })
    expect(cards.filter((card) => card.selected).map((card) => card.id)).toEqual(["voice:小雨"])
    expect(cards.find((card) => card.id === "voice:Aria")?.preview).toBe("loading")
    const broken = cards.find((card) => card.unusable)!
    expect(broken.preview).toBeUndefined()
  })

  test("say on the card of a voice that its model is being loaded", async () => {
    const cards = localCards(await folderPage(), t, undefined, "voice:Aria")
    expect(cards.find((card) => card.id === "voice:Aria")?.line).toBe(catalog["page.voice.loading"])
    expect(cards.filter((card) => card.line === catalog["page.voice.loading"])).toHaveLength(1)
  })

  test("using a voice switches the others off, and each keeps its place", async () => {
    const lists = await folderPage()
    const { page, saved } = await opened({ lists })
    await page.use("speech", "voice:Aria")
    expect(saved().speech.map((entry) => entry.id)).toEqual(lists.lists.speech.map((entry) => entry.id))
    expect(
      saved()
        .speech.filter((entry) => entry.enabled)
        .map((entry) => entry.id),
    ).toEqual(["voice:Aria"])
  })

  test("a voice whose files are there cannot be removed, as it would be listed again", () => {
    expect(offered(true)).toEqual(["edit"])
    expect(offered(false)).toContain("remove")
  })

  test("the folder is shown from the home folder", () => {
    expect(shortPath("/Users/me/.config/opencode-sayso/voices")).toBe("~/.config/opencode-sayso/voices")
    expect(shortPath("/srv/voices")).toBe("/srv/voices")
  })
})

const cardData = (speech: PageData["lists"]["speech"] = [], problems: Record<string, { code: string }> = {}) =>
  ({
    lists: { engines: [], recognition: [], speech },
    names: {},
    voices: { directory: "/v", reveal: "/v", model: true, problems },
  }) as unknown as PageData

const voices = (problems: Record<string, { code: string }> = {}) =>
  cardData(
    [
      { id: "a", kind: "voice", file: "a", enabled: false },
      { id: "b", kind: "voice", file: "b", enabled: false },
      { id: "s", kind: "speaker", speaker: "aria" },
      { id: "r", kind: "openai", url: "http://10.0.0.2:8000/v1", enabled: false },
    ],
    problems,
  )

describe("the models of the Speech tab", () => {
  const model: SpeechModel = {
    supported: true,
    ready: false,
    environment: false,
    uv: true,
    bytes: 3.1e9,
    chosen: false,
    chosenTrained: false,
    system: true,
    from: { address: "https://huggingface.co", by: "default" },
    to: { folder: "/Users/me/.local/share/opencode-sayso/models", by: "default" },
    begun: false,
  }
  const DEFAULT = "/Users/me/hf/models--mlx-community--Qwen3-TTS-12Hz-1.7B-Base-8bit/snapshots/e7dd"
  const TRAINED = { path: "/Users/me/Models/my-voice", speakers: ["aria"] }
  const rows = (change: Partial<SpeechModel>, given = cardData()) => modelRows({ ...model, ...change }, given, t)
  const ready = { ready: true, environment: true, source: "entry" as const, path: DEFAULT }
  const both = { ...ready, custom: TRAINED, chosenTrained: true }
  test("lists each model with its own voices: recordings, a trained model's speakers, a server", () => {
    const given = voices()
    const listed = rows({ ...both, facts: { [DEFAULT]: { precision: "8-bit", bytes: 3.1e9 } } }, given)
    expect(listed.map((row) => [row.name, row.voices, row.records, row.removable])).toEqual([
      ["Qwen3-TTS 1.7B", ["a", "b"], true, false],
      ["my-voice", ["s"], false, true],
      ["openai", ["r"], false, true],
    ])
    expect(listed[0].facts).toBe("Base · 8-bit · 3.1 GB")
    expect(listed[1].facts).toBe("CustomVoice")
    expect(listed[2].facts).toBe(`${t("page.model.server")} · 10.0.0.2:8000`)
  })

  test("says of a Drama 3 model what it is", () => {
    const listed = rows({ ...ready, facts: { [DEFAULT]: { family: "drama3", precision: "8-bit", bytes: 4.15e10 } } })
    expect(listed[0].facts).toBe("Drama 3 · 8-bit · 41.5 GB")
  })

  test("takes the voice last used with a model, else its first that can read", () => {
    const given = voices()
    const base = () => rows(both, given)[0]
    expect(voiceFor(base(), given)).toBe("a")
    given.recent = ["s", "b", "a"]
    expect(voiceFor(base(), given)).toBe("b")
    given.voices!.problems["speech:b"] = { code: "gone" }
    expect(voiceFor(base(), given)).toBe("a")
  })

  test("shows the model of the voice in use, or the one pressed that has none to take", () => {
    const given = voices()
    given.names = { "speech:s": "Aria" }
    const listed = rows(both, given)
    expect(selectedModel(listed, given, undefined).key).toBe("custom")
    // The voice has moved on since the press: the page goes with it.
    expect(selectedModel(listed, given, "base").key).toBe("custom")
    given.voices!.problems = { "speech:a": { code: "noModel" }, "speech:b": { code: "noModel" } }
    expect(selectedModel(listed, given, "base").key).toBe("base")
    expect(modelNotice(listed[0], { ...model, ...both }, given, t)).toBe(t("page.model.reads", { name: "Aria" }))
  })

  test("says what a model without a voice needs, and who reads meanwhile", () => {
    const given = cardData()
    const [base] = rows(ready, given)
    expect(modelNotice(base, model, given, t)).toBe(`${t("page.model.record")} ${t("page.model.untilSystem")}`)
    expect(modelNotice(base, { ...model, system: false }, given, t)).toContain(t("page.model.untilSilent"))
  })

  test("leads a new user: the download with its size", () => {
    const listed = rows({})
    expect(listed).toMatchObject([{ name: "Qwen3-TTS 1.7B", action: "download", records: true }])
    expect(listed[0].facts).toContain("3.7 GB")
    expect(rows({ uv: false })[0].facts).toContain("brew install uv")
  })

  test("offers no model of this computer where none can run", () => {
    expect(rows({ supported: false })).toEqual([])
    expect(rows({ supported: false }, voices()).map((row) => row.type)).toEqual(["server"])
  })

  test("shows how far a download is, and why it failed", () => {
    expect(rows({ work: { step: "model", percent: 42 } })[0]).toMatchObject({ action: "cancel" })
    expect(rows({ work: { step: "model", percent: 42 } })[0].facts).toContain("42%")
    expect(rows({ failure: { code: "stalled" } })[0]).toMatchObject({ action: "retry", tone: "bad" })
    expect(rows({ ready: true, path: DEFAULT })[0]).toMatchObject({ action: "install" })
    // A trained model needs no other: only what runs it.
    expect(rows({ custom: TRAINED }).map((row) => row.action)).toEqual([undefined, "install"])
  })

  test("shows where the model is saved while it is fetched, and once it is", () => {
    const to = "/Users/me/.local/share/opencode-sayso/models/Qwen3-TTS@abc"
    const [fetching] = rows({
      ready: false,
      path: undefined,
      work: { step: "model", percent: 3, source: "ModelScope", folder: to },
    })
    expect(fetching.facts).toContain("ModelScope")
    expect(fetching.facts).toContain("~/.local/share/opencode-sayso/models/Qwen3-TTS@abc")
    const [there] = rows({ ...ready, path: to, source: "downloaded" })
    expect(there.facts).toEndWith("~/.local/share/opencode-sayso/models/Qwen3-TTS@abc")
  })

  test("offers the other source where one that was picked cannot be had", () => {
    const failure = { code: "stalled", source: "hf-mirror.com" } as const
    const [picked] = rows({ ready: false, failure, from: { address: "https://hf-mirror.com", by: "page" } })
    expect(picked.other).toEqual({ address: "https://modelscope.cn", name: "ModelScope" })
    expect(picked.facts).toContain("hf-mirror.com")
    const [other] = rows({ ready: false, failure, from: { address: "https://modelscope.cn", by: "env" } })
    expect(other.other?.name).toBe("Hugging Face")
    const [untouched] = rows({ ready: false, failure, from: { address: "https://huggingface.co", by: "default" } })
    expect(untouched.other).toBeUndefined()
  })

  test("gives a model a voice names a row of its own", () => {
    const listed = rows(ready, cardData([{ id: "v", kind: "voice", file: "a", model: "/Users/me/Models/other" }]))
    expect(listed.map((row) => [row.name, row.voices, row.removable])).toEqual([
      ["Qwen3-TTS 1.7B", [], false],
      ["other", ["v"], false],
    ])
  })

  test("sends a recording with its words, and keeps the form where it is refused", async () => {
    const { page, asked } = await opened({ addVoice: { refused: "length", value: "1.0" } })
    page.addingVoice("/Users/me/Desktop/Robin.wav")
    expect(await page.addVoice("hello")).toBe(false)
    expect(asked.findLast(([method]) => method === "addVoice")?.[1]).toEqual({
      file: "/Users/me/Desktop/Robin.wav",
      words: "hello",
    })
    expect(page.adding).toEqual({ file: "/Users/me/Desktop/Robin.wav", refused: { code: "length", value: "1.0" } })
    const taken = await opened({ addVoice: { added: "Robin" } })
    taken.page.addingVoice("/Users/me/Desktop/Robin.wav")
    expect(await taken.page.addVoice("hello")).toBe(true)
    expect(taken.page.adding).toBeUndefined()
  })

  test("still says why a picked folder was not taken after reading everything again", async () => {
    const refused = { code: "notQwen", path: "/Users/me/Models/other" }
    const { page, asked } = await opened({ model: { ...model, refused } })
    await page.askModel("choose", refused.path)
    // The answer to the state asked for afterwards has no refusal in it.
    expect(asked.map(([method]) => method).lastIndexOf("lists")).toBeGreaterThan(
      asked.findLastIndex(([, input]) => input.action === "choose"),
    )
    expect(page.refused).toEqual(refused)
    page.dismiss()
    expect(page.refused).toBeUndefined()
    await page.askModel("choose", refused.path)
    page.show("general")
    expect(page.refused).toBeUndefined()
  })

  test("drops why a folder was not taken once the page is no longer drawn", async () => {
    const lists = await data()
    const waiting: (() => void)[] = []
    const refused = { code: "notQwen", path: "/Users/me/Models/other" }
    const page = new Page(
      {
        now: () => 1_000,
        call: async <T>(method: string) =>
          (method === "lists" ? lists : method === "model" ? { ...model, refused } : { states: {} }) as T,
        later: (_, run) => (waiting.push(run), () => {}),
      },
      () => {},
    )
    let onScreen = true
    page.redraw = () => onScreen && page.drawn()
    await page.askModel("choose", refused.path)
    waiting.pop()!()
    expect(page.refused).toEqual(refused)
    onScreen = false
    // The last draw was asked for while it was still there.
    waiting.pop()!()
    waiting.pop()!()
    expect(page.refused).toBeUndefined()
  })

  test("keeps what a choice answered through the reading that follows it", async () => {
    const replaces = { folder: "/Users/me/Models/new", kind: "base", old: "/Users/me/Models/old", speakers: [] }
    const answers: Record<string, unknown> = { model: { ...model, replaces } }
    const { page, asked } = await opened(answers)
    await page.askModel("choose", replaces.folder)
    expect(page.replacing).toEqual(replaces as Page["replacing"])
    answers.model = model
    await page.askModel()
    expect(page.replacing).toEqual(replaces as Page["replacing"])
    await page.replace(true)
    expect(asked.findLast(([, input]) => input.action === "choose")?.[1]).toEqual({
      action: "choose",
      folder: replaces.folder,
      replace: true,
    })
    expect(page.replacing).toBeUndefined()
    expect(page.refused).toBeUndefined()
    expect(page.error).toBeUndefined()
  })

  test("still says that a choice failed after reading everything again", async () => {
    const lists = await data()
    const page = new Page(
      {
        now: () => 1_000,
        async call<T>(method: string, input: Record<string, unknown>) {
          if (input.action && input.action !== "state") throw new Error("gone")
          return (method === "lists" ? lists : method === "model" ? model : { states: {} }) as T
        },
      },
      () => {},
    )
    await page.refresh()
    await page.askModel("choose", "/Users/me/Models/other")
    await page.refresh(true)
    expect(page.error?.key).toBe("page.saveUnknown")
  })

  test("is downloaded only when asked, and is looked at again while it is", async () => {
    const asked: string[] = []
    const waiting: (() => void)[] = []
    let work: SpeechModel["work"] = { step: "model", percent: 1 }
    const page = new Page(
      {
        now: () => 1_000,
        async call<T>(method: string, input: Record<string, unknown>) {
          if (method !== "model") return (method === "lists" ? await data() : { states: {} }) as T
          asked.push(input.action as string)
          return { ...model, work: input.action === "state" && asked.length === 1 ? undefined : work } as T
        },
        later: (_, run) => (waiting.push(run), () => {}),
      },
      () => {},
    )
    await page.refresh()
    expect(asked).toEqual(["state"])
    expect(waiting).toEqual([])
    await page.askModel("download")
    work = undefined
    waiting.shift()!()
    await Bun.sleep(10)
    expect(asked.slice(1, 3)).toEqual(["download", "state"])
    expect(waiting).toEqual([])
  })
})

test("a trial and the states of the entries are given 60 seconds", async () => {
  const given: [string, number | undefined][] = []
  const lists = await data()
  const page = new Page(
    {
      now: () => 1_000,
      async call<T>(method: string, _input: Record<string, unknown>, timeout?: number) {
        given.push([method, timeout])
        return (method === "lists" ? lists : { states: {}, ready: true, ms: 0 }) as T
      },
    },
    () => {},
  )
  await page.refresh(true)
  await page.test("speech", "qwen")
  expect(given.filter(([method]) => method === "states" || method === "test")).toEqual([
    ["states", 60],
    ["test", 60],
  ])
})

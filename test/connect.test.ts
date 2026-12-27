import { describe, expect, test } from "bun:test"

import de from "../gui/locales/de.json"
import en from "../gui/locales/en.json"
import zh from "../gui/locales/zh.json"
import zht from "../gui/locales/zht.json"
import { Page, WAYS, entryState, grokForm, isGateway, wayOf, type Connection, type PageData } from "../gui/page"
import { connectionList, takesSignIn } from "../src/server/auth"

const GATEWAY = "https://gateway.example.com/v1"
const SIGN_IN: Connection = { label: "SuperGrok Subscription", kind: "signIn" }
const KEY: Connection = { label: "My xAI key", kind: "key" }
const OWN: Connection = { label: "Gateway", kind: "key" }

const catalog = en as Record<string, string>
const t = (key: string, variables: Record<string, string | number> = {}) =>
  (catalog[key] ?? key).replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => String(variables[name]))

/** The page over these connections, with a Grok engine as stored, its form open. */
async function form(connections: Connection[], stored: Record<string, string> = {}) {
  const engine = { id: "grok", kind: "grok", ...stored }
  const data: PageData = {
    lists: { engines: [engine], recognition: [], speech: [] },
    names: {},
    stored: true,
    connections: { xai: connections },
    detector: { ready: true, ms: 1 },
    found: {},
  }
  let saved: PageData["lists"] | undefined
  const page = new Page(
    {
      now: () => 1_000,
      async call<T>(method: string, input: Record<string, unknown>) {
        if (method === "save") saved = input.lists as PageData["lists"]
        return (method === "lists" ? data : method === "save" ? { saved: true } : { states: {} }) as T
      },
    },
    () => {},
  )
  await page.refresh()
  page.edit("engines", "grok", "grok")
  const shown = () => grokForm(page.draft!, page.data!, t)
  const written = async () => {
    await page.commit()
    return saved?.engines[0]
  }
  return { page, shown, written, engine, data }
}

const values = (choices: { value: string }[]) => choices.map((choice) => choice.value)

describe("a Grok entry's way in", () => {
  test("with nothing connected there is one step, whichever way", async () => {
    const { page, shown } = await form([])
    for (const way of WAYS) {
      page.way(way)
      expect(shown()).toMatchObject({ way, connect: true, choices: [], sent: "" })
    }
  })

  test("shows a sign-in as one, and sends it to xAI", async () => {
    const { shown } = await form([SIGN_IN])
    expect(shown()).toMatchObject({ way: "signIn", connect: false, sent: "Sent to api.x.ai." })
    expect(shown().choices).toEqual([
      { value: "", label: "Automatic: SuperGrok Subscription — sign-in" },
      { value: SIGN_IN.label, label: "SuperGrok Subscription — sign-in" },
    ])
  })

  test("takes a key to be xAI's until an address says it is a gateway's", async () => {
    const { page, shown, written } = await form([KEY])
    expect(shown()).toMatchObject({ way: "key", sent: "Sent to api.x.ai." })
    page.way("gateway")
    expect(shown().sent).toBe("")
    // Without the address the key would go to xAI.
    expect(await written()).toBeUndefined()
    expect([page.error?.key, page.error?.detail]).toEqual(["page.required", "baseURL"])
    page.set("baseURL", GATEWAY)
    expect(shown().sent).toBe("Sent to gateway.example.com.")
    expect(await written()).toEqual({ id: "grok", kind: "grok", baseURL: GATEWAY })
  })

  test("names one of the kind picked where the automatic one is of another", async () => {
    const { page, shown, written } = await form([SIGN_IN, KEY, OWN])
    expect(shown().way).toBe("signIn")
    expect(shown().sent).toBe("Each is tried in turn and sent to api.x.ai. Pick one to send only that one.")
    page.way("key")
    expect(page.draft!.values.connection).toBe(KEY.label)
    expect(values(shown().choices)).toEqual(["", KEY.label, OWN.label])
    page.way("gateway")
    page.set("baseURL", GATEWAY)
    // A sign-in is not among what a gateway is offered.
    expect(shown().choices[0].label).toBe("Automatic: My xAI key — API key first, then the others")
    expect(values(shown().choices)).toEqual(["", KEY.label, OWN.label])
    page.set("connection", OWN.label)
    expect(await written()).toEqual({ id: "grok", kind: "grok", connection: OWN.label, baseURL: GATEWAY })
  })

  test("leaves a gateway's address behind with its way", async () => {
    const { page, written } = await form([SIGN_IN, OWN], { connection: OWN.label, baseURL: GATEWAY })
    page.way("signIn")
    expect(await written()).toEqual({ id: "grok", kind: "grok" })
  })

  test("saves a stored entry as it was", async () => {
    const entries: Record<string, string>[] = [
      {},
      { connection: "Gateway", baseURL: GATEWAY, voice: "eve", model: "grok-voice-latest" },
      { connection: "Gone", baseURL: GATEWAY },
      { baseURL: "https://api.x.ai/v1" },
      { connection: SIGN_IN.label, baseURL: GATEWAY },
    ]
    await Promise.all(
      entries.map(async (stored) => {
        const { written, engine } = await form([SIGN_IN, OWN], stored)
        expect(await written()).toEqual(engine)
      }),
    )
  })

  test("says before a call what cannot work", async () => {
    const { shown, data, engine } = await form([SIGN_IN], { connection: SIGN_IN.label, baseURL: GATEWAY })
    const why = "A SuperGrok sign-in does not work with a gateway. Use the gateway's key."
    expect(shown()).toMatchObject({ way: "gateway", problem: why, sent: "" })
    const row = (entry: Record<string, string>) =>
      entryState({ list: "engines", entry: { ...engine, ...entry }, data, states: {} }, t)
    expect(row({})).toEqual({ text: why, tone: "bad" })
    expect(row({ connection: "Gone" }).text).toBe("“Gone” is not connected")
    data.connections.xai = []
    expect(row({ connection: "" }).text).toBe("Nothing is connected for xAI yet")
  })

  test("counts as a gateway what a sign-in's token is not sent to", () => {
    for (const address of [
      GATEWAY,
      "https://api.x.ai/v1",
      "https://API.x.ai:443/v1/",
      "http://api.x.ai/v1",
      "https://api.x.ai:8443/v1",
      "https://api.x.ai.example.com/v1",
      "https://api.x.ai@gateway.example.com/v1",
    ])
      expect([address, isGateway(address)]).toEqual([address, !takesSignIn(address)])
    expect(isGateway("")).toBe(false)
    expect(wayOf({ list: "engines", kind: "grok", values: { baseURL: "nowhere" } }, {} as PageData)).toBe("gateway")
  })

  test("is worded in every language", () => {
    const keys = Object.keys(en).filter((key) =>
      /^page\.(way|connect|connection|sent|grok|field\.(way|gateway))/.test(key),
    )
    for (const locale of [de, zh, zht])
      for (const key of keys) expect([key, !!(locale as Record<string, string>)[key]]).toEqual([key, true])
  })
})

describe("the connections the page is told of", () => {
  test("are each by label and kind, the active one first, with nothing they hold", async () => {
    const connections = [
      { type: "env", name: "XAI_API_KEY" },
      { type: "credential", id: "1", label: "My xAI key", method: "key" },
      { type: "credential", id: "2", label: "SuperGrok Subscription", method: "oauth" },
    ]
    const ctx = {
      integration: {
        get: async () => ({ data: { connections } }),
        connection: {
          active: async () => connections[2],
          resolve: async () => {
            throw new Error("no key is asked for")
          },
        },
      },
    } as never
    expect(await connectionList(ctx)).toEqual([SIGN_IN, { label: "XAI_API_KEY", kind: "env" }, KEY])
  })
})

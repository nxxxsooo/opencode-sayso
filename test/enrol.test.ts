import { describe, expect, test } from "bun:test"

import { CHECK, Enrol, guard, READING } from "../gui/call/enrol"
import { fakeCall, LOCATION, settle } from "./support/call"

/** A reading under way, with the window around it faked. */
async function reading(server: { busy?: boolean; taken?: boolean; prompt?: boolean; dropped?: boolean } = {}) {
  const f = fakeCall()
  // The system is asking whether the microphone may be used, and nobody has answered.
  if (server.prompt) f.helper.start = () => new Promise<void>(() => {})
  // The relay is gone by the time the helper asks for it: a call has started.
  if (server.taken)
    f.helper.connect = async () => {
      server.busy = true
      throw new Error("cannot reach the audio relay")
    }
  const asked: string[] = []
  const enrol = new Enrol(
    f.host,
    {
      call: async (action) => {
        asked.push(action)
        f.calls.push(`server.${action}`)
        if (server.busy)
          return {
            enrolled: false,
            busy: true,
            reading: false,
            ...(action === "start" ? { reason: "A call is on" } : {}),
          }
        return { enrolled: action === "finish", url: "ws://x/", token: "t", reading: !server.dropped }
      },
      location: () => LOCATION,
      prepare: async () => {},
      calling: () => f.core.active,
      showing: () => true,
    },
    () => {},
  )
  let route = { kind: "settings", settingsPage: "opencode-sayso.voice" }
  guard(enrol, f.core, () => route, f.host.timers)
  // With the prompt up, the recording is still being set up when this returns.
  if (server.prompt) void enrol.record()
  else await enrol.record()
  await settle()
  expect(enrol.phase).toBe(server.busy ? "idle" : server.prompt ? "opening" : "reading")
  /** Goes elsewhere, and lets the moment it takes to be noticed pass. */
  const go = async (kind: string, settingsPage = "") => {
    route = { kind, settingsPage }
    await f.clock.advance(200)
  }
  return { f, enrol, asked, go }
}

/** The microphone is closed and nothing was saved. */
function givenUp(r: Awaited<ReturnType<typeof reading>>) {
  expect(r.enrol.phase).toBe("idle")
  expect(r.f.calls).toContain("helper.kill")
  expect(r.asked).not.toContain("finish")
}

describe("a reading of his voice", () => {
  test("stops recording at its limit and saves nothing until he says so", async () => {
    const r = await reading()
    await r.f.clock.advance(READING * 1_000 + 1_000)
    expect(r.enrol.phase).toBe("full")
    expect(r.f.running()).toBe(false)
    expect(r.asked).toEqual(["start"])
    await r.enrol.finish()
    expect(r.asked).toEqual(["start", "finish"])
    expect(r.enrol.enrolled).toBe(true)
  })

  test("is given up when the settings are left", async () => {
    const r = await reading()
    await r.go("settings", "opencode-sayso.voice")
    expect(r.enrol.phase).toBe("reading")
    await r.go("session")
    givenUp(r)
  })

  test("is given up when another settings page is opened", async () => {
    const r = await reading()
    await r.go("settings", "general")
    givenUp(r)
  })

  test("is given up when a call starts", async () => {
    const r = await reading()
    await r.f.core.start({ sessionID: "main", location: LOCATION })
    givenUp(r)
  })

  test("is given up when its link is lost", async () => {
    const r = await reading()
    r.f.event({ type: "disconnected", reason: "closed" })
    givenUp(r)
  })

  test("is given up when the helper reports an error, which is shown", async () => {
    const r = await reading()
    r.f.event({ type: "error", message: "The microphone is gone", fatal: true })
    givenUp(r)
    expect(r.enrol.error).toBe("The microphone is gone")
  })

  test("is not begun while a call is on elsewhere, and says so", async () => {
    const r = await reading({ busy: true })
    expect(r.enrol.busy).toBe(true)
    expect(r.enrol.error).toBeUndefined()
  })

  test("opens the microphone only once the server has taken the reading on", async () => {
    const r = await reading()
    const at = (name: string) => r.f.calls.indexOf(name)
    expect(r.asked[0]).toBe("start")
    expect(at("server.start")).toBeGreaterThanOrEqual(0)
    expect(at("server.start")).toBeLessThan(at("helper.start"))
  })

  test("never opens it when a call elsewhere is on by the time the server has loaded", async () => {
    const r = await reading({ busy: true })
    expect(r.f.calls).not.toContain("helper.start")
  })

  test("closes it when a call elsewhere takes the reading while it opens", async () => {
    const server = { busy: false, taken: true }
    const r = await reading(server)
    expect(r.f.calls).toContain("helper.kill")
    expect(r.enrol.busy).toBe(true)
    expect(r.enrol.error).toBeUndefined()
  })

  test("ends the helper when a call elsewhere takes the reading while the system still asks", async () => {
    const server = { prompt: true, busy: false }
    const r = await reading(server)
    await r.f.clock.advance(1_000)
    expect(r.enrol.phase).toBe("opening")
    server.busy = true
    await r.f.clock.advance(500)
    expect(r.f.calls).toContain("helper.kill")
    expect(r.enrol.phase).toBe("idle")
    expect(r.enrol.busy).toBe(true)
    expect(r.f.clock.pending()).toBe(1)
  })

  test("ends the helper when the server lets go of the reading for any other reason", async () => {
    const server = { prompt: true, dropped: false }
    const r = await reading(server)
    server.dropped = true
    await r.f.clock.advance(500)
    expect(r.f.calls).toContain("helper.kill")
    expect(r.enrol.phase).toBe("idle")
    expect(r.enrol.busy).toBe(false)
  })

  test("says so when a call elsewhere ends it", async () => {
    const server = { busy: false }
    const r = await reading(server)
    server.busy = true
    r.f.event({ type: "disconnected", reason: "closed" })
    await settle()
    expect(r.enrol.phase).toBe("idle")
    expect(r.enrol.busy).toBe(true)
  })
})

/** A page whose server has the speaker model to fetch first, as far as the test says. */
function fetchingPage() {
  const f = fakeCall()
  const server: { download?: number; failure?: "stalled" | "download" } = { download: 0 }
  const enrol = new Enrol(
    f.host,
    {
      call: async (action) => {
        f.calls.push(`server.${action}`)
        // The reading is held from when it is taken on.
        const answer = { enrolled: false, busy: false, reading: true }
        if (server.failure) return { ...answer, failure: server.failure }
        if (server.download !== undefined) return { ...answer, download: server.download }
        return action === "start" ? { ...answer, url: "ws://x/", token: "t" } : answer
      },
      location: () => LOCATION,
      prepare: async () => {},
      calling: () => false,
      showing: () => true,
    },
    () => {},
  )
  return { f, enrol, server }
}

describe("getting ready for a reading", () => {
  test("shows how far the model's download is, and reads once it is there", async () => {
    const { f, enrol, server } = fetchingPage()
    void enrol.record()
    await settle()
    server.download = 42
    await f.clock.advance(1_000)
    expect(enrol.phase).toBe("opening")
    expect(enrol.download).toBe(42)
    expect(f.calls).not.toContain("helper.start")
    server.download = undefined
    await f.clock.advance(1_000)
    expect(enrol.phase).toBe("reading")
    expect(enrol.download).toBeUndefined()
  })

  test("says that the download failed, and can be tried again", async () => {
    const { f, enrol, server } = fetchingPage()
    void enrol.record()
    await settle()
    server.failure = "stalled"
    await f.clock.advance(1_000)
    expect(enrol.phase).toBe("idle")
    expect(enrol.failure).toBe("stalled")
    server.failure = undefined
    server.download = undefined
    await enrol.record()
    expect(enrol.phase).toBe("reading")
    expect(enrol.failure).toBeUndefined()
  })

  test("stops asking once it is cancelled", async () => {
    const { f, enrol } = fetchingPage()
    void enrol.record()
    await settle()
    enrol.cancel()
    const asked = f.calls.length
    await f.clock.advance(5_000)
    expect(f.calls).toContain("server.cancel")
    expect(f.calls).toHaveLength(asked)
  })

  for (const [step, access, hang] of [
    ["helper", "allowed", "access"],
    ["permission", "undetermined", "start"],
    ["microphone", "allowed", "start"],
    ["connecting", "allowed", "connect"],
  ] as const) {
    test(`says what it waits for after ten seconds: ${step}`, async () => {
      const { f, enrol, server } = fetchingPage()
      server.download = undefined
      f.helper.access = async () => ({ microphone: access, app: "OpenCode" })
      f.helper[hang] = () => new Promise<never>(() => {})
      void enrol.record()
      await settle()
      await f.clock.advance(9_000)
      expect(enrol.slow).toBe(false)
      await f.clock.advance(1_000)
      expect(enrol.slow).toBe(true)
      expect(enrol.step).toBe(step)
      enrol.cancel()
      expect(enrol.slow).toBe(false)
    })
  }
})

/**
 * A page on screen whose server can be made to hold an answer. Leaving it is not noticed by the
 * page's own watch until time passes, so what stops the microphone is the reading itself.
 */
function heldPage(server: { download?: number } = {}) {
  const f = fakeCall()
  let route = { kind: "settings", settingsPage: "opencode-sayso.voice" }
  let release: (() => void) | undefined
  let holding: string | undefined
  const enrol = new Enrol(
    f.host,
    {
      call: async (action) => {
        f.calls.push(`server.${action}`)
        if (holding === action) await new Promise<void>((resolve) => (release = resolve))
        const answer = { enrolled: true, on: true, reading: true }
        if (server.download !== undefined && action !== "cancel") return { ...answer, download: server.download }
        return action === "start" ? { ...answer, url: "ws://x/", token: "t" } : answer
      },
      location: () => LOCATION,
      prepare: async () => {},
      calling: () => false,
      showing: () => route.kind === "settings" && route.settingsPage === "opencode-sayso.voice",
    },
    () => {},
  )
  guard(enrol, f.core, () => route, f.host.timers)
  return {
    f,
    enrol,
    server,
    hold: (action: string) => (holding = action),
    async release() {
      holding = undefined
      release?.()
      await settle()
    },
    leave: () => (route = { kind: "session", settingsPage: "" }),
    opened: () => f.calls.filter((call) => call === "helper.start").length,
  }
}

describe("a page that is left before the microphone opens", () => {
  const ways: [string, (enrol: Enrol) => Promise<void>][] = [
    ["record", (enrol) => enrol.record()],
    ["试一下", (enrol) => enrol.record("check")],
    ["switching on", (enrol) => enrol.toggle(true)],
  ]
  for (const [name, begin] of ways)
    test(`never opens it: ${name}`, async () => {
      const page = heldPage()
      page.hold("start")
      void begin(page.enrol)
      await settle()
      page.leave()
      await page.release()
      expect(page.opened()).toBe(0)
      expect(page.enrol.phase).toBe("idle")
    })

  test("never opens it: record again, while the cancel is outstanding", async () => {
    const page = heldPage()
    await page.enrol.record()
    await settle()
    page.hold("cancel")
    void page.enrol.again()
    await settle()
    page.leave()
    await page.f.clock.advance(1_000)
    await page.release()
    expect(page.opened()).toBe(1)
    expect(page.enrol.phase).toBe("idle")
  })

  test("never opens it: another tab chosen while the cancel is outstanding", async () => {
    const page = heldPage()
    await page.enrol.record()
    await settle()
    page.hold("cancel")
    void page.enrol.again()
    await settle()
    // What the page does when another of its tabs is chosen.
    page.enrol.cancel()
    await page.release()
    expect(page.opened()).toBe(1)
  })

  test("never opens it: retry after the model's download", async () => {
    const page = heldPage({ download: 10 })
    void page.enrol.record()
    await settle()
    page.server.download = undefined
    page.hold("start")
    await page.f.clock.advance(1_000)
    page.leave()
    await page.release()
    expect(page.opened()).toBe(0)
  })

  test("closes it at once when it is left while it opens", async () => {
    const page = heldPage()
    let open!: () => void
    const start = page.f.helper.start
    page.f.helper.start = async (...args) => {
      await start.apply(page.f.helper, args)
      await new Promise<void>((resolve) => (open = resolve))
    }
    void page.enrol.record()
    await settle()
    page.leave()
    open()
    await settle()
    expect(page.f.calls).toContain("helper.kill")
    expect(page.f.calls).not.toContain("helper.connect")
    expect(page.enrol.phase).toBe("idle")
  })
})

/** A page with a voice read in, whose server says `match` to what is tried. */
function enrolledPage(match: "yes" | "no" | "short" = "yes") {
  const f = fakeCall()
  let on = true
  const enrol = new Enrol(
    f.host,
    {
      call: async (action) => {
        f.calls.push(`server.${action}`)
        if (action === "on" || action === "off") on = action === "on"
        return {
          enrolled: true,
          on,
          reading: true,
          ...(action === "start" ? { url: "ws://x/", token: "t" } : {}),
          ...(action === "check" ? { match } : {}),
        }
      },
      location: () => LOCATION,
      prepare: async () => {},
      calling: () => false,
      showing: () => true,
    },
    () => {},
  )
  return { f, enrol }
}

describe("a voice that is read in", () => {
  test("is switched off and on without reading", async () => {
    const { f, enrol } = enrolledPage()
    await enrol.refresh()
    expect(enrol.on).toBe(true)
    await enrol.toggle(false)
    expect(enrol.on).toBe(false)
    await enrol.toggle(true)
    expect(enrol.on).toBe(true)
    expect(f.calls).toEqual(["server.state", "server.off", "server.on"])
  })

  test("is tried with a sentence, which ends by itself and says whether it matched", async () => {
    const { f, enrol } = enrolledPage("no")
    await enrol.record("check")
    await settle()
    expect(enrol.phase).toBe("reading")
    await f.clock.advance(CHECK * 1_000)
    await settle()
    expect(f.calls).toContain("server.check")
    expect(f.calls).not.toContain("server.finish")
    expect(enrol.phase).toBe("idle")
    expect(enrol.result).toBe("no")
  })

  test("is read again only once the server has let go of the reading before", async () => {
    const { f, enrol } = enrolledPage()
    await enrol.record()
    await settle()
    await enrol.again()
    await settle()
    const asked = f.calls.filter((call) => call.startsWith("server."))
    expect(asked.slice(-2)).toEqual(["server.cancel", "server.start"])
    expect(enrol.phase).toBe("reading")
  })

  test("switching on with no voice read in begins the reading", async () => {
    const { f, enrol, server } = fetchingPage()
    server.download = undefined
    await enrol.toggle(true)
    expect(f.calls[0]).toBe("server.start")
  })
})

describe("a command the helper refuses", () => {
  test("a link refused because a call began says that a call is on", async () => {
    const server = { busy: false }
    const f = fakeCall()
    f.helper.connect = async () => {
      server.busy = true
      const message = "no audio relay answers"
      // As the helper link does it: the command's failure, then the event.
      f.event({ type: "error", id: 3, message, fatal: false })
      throw new Error(message)
    }
    const enrol = new Enrol(
      f.host,
      {
        call: async () =>
          server.busy ? { enrolled: false, busy: true } : { enrolled: false, url: "ws://x/", token: "t" },
        location: () => LOCATION,
        prepare: async () => {},
        calling: () => false,
        showing: () => true,
      },
      () => {},
    )
    await enrol.record()
    await settle()
    expect(enrol.busy).toBe(true)
    expect(enrol.error).toBeUndefined()
  })

  test("a refused question about access does not end the reading", async () => {
    const f = fakeCall()
    f.helper.access = async () => {
      f.event({ type: "error", id: 1, message: "no", fatal: false })
      throw new Error("no")
    }
    const enrol = new Enrol(
      f.host,
      {
        call: async () => ({ enrolled: false, url: "ws://x/", token: "t" }),
        location: () => LOCATION,
        prepare: async () => {},
        calling: () => false,
        showing: () => true,
      },
      () => {},
    )
    await enrol.record()
    expect(enrol.phase).toBe("reading")
  })
})

import { describe, expect, test } from "bun:test"

import {
  NOTE_FOR,
  clockTime,
  HEARTBEAT_EVERY,
  HEARTBEATS_MISSED,
  NO_INPUT_AFTER,
  SPEAKING_TAIL,
} from "../gui/call/core"
import { HelperError, HelperLink } from "../gui/call/helper"
import { MESSAGES } from "../gui/call/messages"
import { MIC_KEY } from "../gui/call/mickey"
import { spaceTalks } from "../gui/call/mickey"
import de from "../gui/locales/de.json"
import en from "../gui/locales/en.json"
import zh from "../gui/locales/zh.json"
import zht from "../gui/locales/zht.json"
import { readerName, stripView } from "../gui/ui/model"
import { LOCATION, STARTED, deferred, fakeCall, settle } from "./support/call"

const NO_SOUND =
  "No sound is arriving from USB Microphone. Check that it is switched on and not muted, " +
  "or choose another microphone in your system's sound settings."

describe("a microphone that delivers nothing", () => {
  test("is named after five seconds of digital silence, and the warning goes when sound arrives", async () => {
    const f = fakeCall()
    await f.live()
    await f.levels(NO_INPUT_AFTER - 100, { silent: true })
    expect(f.core.state.noInput).toBeUndefined()
    await f.levels(200, { silent: true })
    expect(f.core.state.noInput).toBe("USB Microphone")
    expect(f.notices().at(-1)).toBe(`error: ${NO_SOUND}`)
    expect(f.toasts).toEqual([{ message: NO_SOUND, kind: "no-input" }])

    // It is said once, however long the silence lasts.
    await f.levels(20_000, { silent: true })
    expect(f.notices().filter((notice) => notice.includes("No sound"))).toHaveLength(1)
    expect(f.toasts).toHaveLength(1)

    await f.levels(50, { silent: false, input: 0.4 })
    expect(f.core.state.noInput).toBeUndefined()
    expect(f.notices().some((notice) => notice.includes("No sound"))).toBe(false)
    expect(f.core.state.levels.input).toBe(0.4)

    // And again if it dies again.
    await f.levels(NO_INPUT_AFTER + 50, { silent: true })
    expect(f.core.state.noInput).toBe("USB Microphone")
    expect(f.toasts).toHaveLength(2)
  })

  test("is another device after a change: named afresh, and its silence counted from then", async () => {
    const f = fakeCall()
    await f.live()
    await f.levels(NO_INPUT_AFTER + 100, { silent: true })
    expect(f.core.state.noInput).toBe("USB Microphone")

    f.says({ type: "microphone", name: "AirPods", rate: 24_000, channels: 1 })
    expect(f.core.state.devices).toEqual({ input: "AirPods", output: "MacBook Speakers" })
    expect(f.core.state.noInput).toBeUndefined()
    expect(f.notices().some((notice) => notice.includes("No sound"))).toBe(false)

    await f.levels(NO_INPUT_AFTER - 100, { silent: true })
    expect(f.core.state.noInput).toBeUndefined()
    await f.levels(200, { silent: true })
    expect(f.core.state.noInput).toBe("AirPods")
  })

  test("is not confused with a quiet room, which noise suppression turns into silence", async () => {
    const f = fakeCall()
    await f.live()
    // Nothing left after processing, but the device does deliver its faint noise.
    await f.levels(30_000, { silent: false, input: 0, mic: 0 })
    expect(f.core.state.noInput).toBeUndefined()
    expect(f.toasts).toEqual([])
  })

  test("needs the silence to be unbroken", async () => {
    const f = fakeCall()
    await f.live()
    for (let round = 0; round < 5; round++) {
      // oxlint-disable-next-line no-await-in-loop
      await f.levels(NO_INPUT_AFTER - 500, { silent: true })
      // oxlint-disable-next-line no-await-in-loop
      await f.levels(50, { silent: false, input: 0.2 })
    }
    expect(f.core.state.noInput).toBeUndefined()
  })

  test("is not warned about while muted, and the count starts over after unmuting", async () => {
    const f = fakeCall()
    await f.live()
    f.core.toggleMute()
    await f.levels(30_000, { silent: true })
    expect(f.core.state.noInput).toBeUndefined()

    f.core.toggleMute()
    await f.levels(NO_INPUT_AFTER - 100, { silent: true })
    expect(f.core.state.noInput).toBeUndefined()
    await f.levels(200, { silent: true })
    expect(f.core.state.noInput).toBe("USB Microphone")

    // Muting takes the warning away: that silence is the user's own doing.
    f.core.toggleMute()
    expect(f.core.state.noInput).toBeUndefined()
    expect(f.notices().some((notice) => notice.includes("No sound"))).toBe(false)
  })

  test("is forgotten when the call ends", async () => {
    const f = fakeCall()
    await f.live()
    await f.levels(NO_INPUT_AFTER + 50, { silent: true })
    await f.core.stop()
    expect(f.core.state.noInput).toBeUndefined()
    expect(f.core.state.levels.input).toBe(0)
  })

  test("an older helper that does not say is never warned about", async () => {
    const f = fakeCall()
    await f.live()
    for (let passed = 0; passed < 10_000; passed += 50) {
      // oxlint-disable-next-line no-await-in-loop
      await f.clock.advance(50)
      f.event({ type: "levels", mic: 0, speaker: 0, muted: false })
    }
    expect(f.core.state.noInput).toBeUndefined()
  })
})

describe("microphone access", () => {
  test("a refusal ends the attempt before Grok is called, and names the app", async () => {
    const f = fakeCall({ access: { microphone: "denied", app: "OpenCode" } })
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.core.state.phase).toBe("error")
    expect(f.core.state.error).toBe(
      "Microphone access is turned off for OpenCode. Allow it in System Settings › Privacy & Security › Microphone, then call again.",
    )
    expect(f.calls).toEqual(["helper.spawn", "helper.access", "helper.close"])
    expect(f.running()).toBe(false)
  })

  test("while the system asks, Grok is not called; once allowed the call goes on", async () => {
    const f = fakeCall({ access: { microphone: "undetermined", app: "OpenCode" } })
    const opened = deferred<void>()
    f.helper.start = () => opened.promise
    const starting = f.core.start({ sessionID: "main", location: LOCATION })
    await settle()
    f.event({ type: "access", microphone: "asking", app: "OpenCode" })
    expect(f.core.state.asking).toBe("OpenCode")
    expect(f.notices().at(-1)).toBe(
      "info: macOS is asking whether OpenCode may use the microphone. Allow it to start the call.",
    )
    await f.clock.advance(60_000)
    expect(f.calls).toEqual(["helper.spawn", "helper.access", "helper.start"])

    f.event({ type: "audio", input: { name: "MacBook Microphone" }, output: { name: "MacBook Speakers" } })
    opened.resolve()
    await starting
    expect(f.core.state.asking).toBeUndefined()
    expect(f.core.state.phase).toBe("live")
    expect(f.calls.slice(3)).toEqual(["rpc.start main", "rpc.screen none", "helper.connect"])
  })

  test("answering no ends the attempt cleanly, with nothing started on the server", async () => {
    const f = fakeCall({ access: { microphone: "undetermined", app: "OpenCode" } })
    f.helper.start = async () => {
      throw f.denied()
    }
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.core.state.phase).toBe("error")
    expect(f.core.state.error).toStartWith("Microphone access is turned off for OpenCode.")
    expect(f.calls.some((call) => call.startsWith("rpc."))).toBe(false)
    expect(f.running()).toBe(false)
  })

  test("a file as the microphone needs nobody's leave", async () => {
    const f = fakeCall({ access: { microphone: "denied" }, audio: { input: { file: "speech.wav" } } })
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.core.state.phase).toBe("live")
    expect(f.calls).not.toContain("helper.access")
  })

  test("a helper of another version ends the attempt with what to do, and no call is asked of the server", async () => {
    const f = fakeCall()
    f.host.helper = ((make) => (callbacks) => {
      const link = make(callbacks)
      const error = new HelperError("protocol 2")
      error.code = "helper-mismatch"
      const ready = Promise.reject(error)
      ready.catch(() => undefined)
      return Object.assign(link, { ready })
    })(f.host.helper)
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.core.state.error).toBe(MESSAGES.helperMismatch)
    expect(f.calls.filter((call) => call.startsWith("rpc."))).toEqual([])
    expect(f.running()).toBe(false)
  })

  test("a helper too old to say is started as before", async () => {
    const f = fakeCall()
    f.helper.access = async () => {
      throw new Error("invalid command: unknown variant `access`")
    }
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.core.state.phase).toBe("live")
  })
})

describe("automatic gain", () => {
  test("is asked of the helper as the switch stands when the call starts", async () => {
    for (const autoGain of [false, true]) {
      const f = fakeCall()
      f.host.autoGain = () => autoGain
      const asked: unknown[] = []
      f.helper.start = async (options) => void asked.push(options?.autoGain)
      // oxlint-disable-next-line no-await-in-loop -- one case after another
      await f.live()
      expect(asked).toEqual([autoGain])
    }
  })
})

function over(f: ReturnType<typeof fakeCall>) {
  expect(f.running()).toBe(false)
  expect(f.core.active).toBe(false)
  // No heartbeat or other timer is left.
  expect(f.clock.pending()).toBe(0)
}

function walkie() {
  const f = fakeCall()
  f.host.pushToTalk = () => true
  return f
}
const mutes = (f: ReturnType<typeof fakeCall>) => f.calls.filter((call) => call.startsWith("helper.mute"))
async function press(f: ReturnType<typeof fakeCall>, ms: number) {
  f.core.micKey()
  await f.clock.advance(ms)
  f.event({ type: "released" })
}

async function turns() {
  for (let turn = 0; turn < 20; turn++) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve()
  }
}

describe("push to talk", () => {
  test("mutes the helper before it opens a microphone", async () => {
    const f = walkie()
    await f.live()
    expect(f.core.state.muted).toBe(true)
    expect(f.calls.indexOf("helper.mute true")).toBeGreaterThan(-1)
    expect(f.calls.indexOf("helper.mute true")).toBeLessThan(f.calls.indexOf("helper.start"))
    expect(mutes(f)).toEqual(["helper.mute true"])
  })

  test("a tap opens the microphone until the next one", async () => {
    const f = walkie()
    await f.live()
    await press(f, 50)
    await f.clock.advance(MIC_KEY.tap)
    expect(f.core.state.muted).toBe(false)
    await press(f, 50)
    expect(f.core.state.muted).toBe(true)
  })

  test("two quick taps end where they began", async () => {
    const f = walkie()
    await f.live()
    await press(f, 20)
    await press(f, 20)
    await f.clock.advance(MIC_KEY.tap)
    expect(f.core.state.muted).toBe(true)
    expect(mutes(f)).toEqual(["helper.mute true", "helper.mute false", "helper.mute true"])
  })

  test("a press is said to stop a reading only once it is a hold", async () => {
    const f = walkie()
    await f.live()
    const holds = () => f.calls.filter((call) => call.startsWith("rpc.hold"))
    f.core.toggleMute()
    f.core.toggleMute()
    await press(f, 50)
    await press(f, 50)
    await turns()
    expect(holds()).toEqual(["rpc.hold true", "rpc.hold false tap"])
    f.calls.length = 0
    await press(f, MIC_KEY.tap)
    await turns()
    expect(holds()).toEqual(["rpc.hold true", "rpc.hold true stops", "rpc.hold false"])
  })

  test("a hold talks from the moment the key goes down and ends muted", async () => {
    const f = walkie()
    await f.live()
    f.core.micKey()
    expect(f.core.state.muted).toBe(false)
    await f.clock.advance(MIC_KEY.tap)
    f.event({ type: "released" })
    expect(f.core.state.muted).toBe(true)
  })

  test("a hold while the microphone is open mutes for as long as it lasts", async () => {
    const f = walkie()
    await f.live()
    await press(f, 50)
    f.core.micKey()
    await f.clock.advance(MIC_KEY.tap)
    expect(f.core.state.muted).toBe(true)
    f.event({ type: "released" })
    expect(f.core.state.muted).toBe(false)
  })

  test("the next call starts muted again, and a call started again stays as it was", async () => {
    const f = walkie()
    await f.live()
    f.core.toggleMute()
    await f.core.restart({})
    expect(f.core.state.muted).toBe(false)
    await f.core.stop()
    await f.live()
    expect(f.core.state.muted).toBe(true)
  })

  test("switched on during a call it mutes at once", async () => {
    const f = fakeCall()
    await f.live()
    f.core.muteForTalk()
    expect(f.core.state.muted).toBe(true)
    expect(mutes(f)).toEqual(["helper.mute true"])
  })

  test("shows waiting for the key in the yellow of any mute, with the hint", async () => {
    const f = walkie()
    await f.live()
    const view = stripView({
      state: f.core.state,
      stage: f.core.stage(),
      sessionID: "main",
      sessionTitle: undefined,
      can: { ok: true },
      now: f.clock.timers.now(),
      dismissed: false,
      talkKey: true,
      t: (key) => key,
    })!
    expect(view).toMatchObject({ title: "ui.pushWaiting", tone: "warning", muted: true })
  })
})

describe("a press never outlives the helper that watches it", () => {
  test("the key does nothing while the call is connecting and no helper is there", async () => {
    const f = walkie()
    const prepared = deferred<void>()
    const starting = f.core.start({ sessionID: "main", location: LOCATION, prepare: () => prepared.promise })
    f.core.micKey()
    expect(f.core.state.muted).toBe(true)
    prepared.resolve()
    await starting
    expect(f.core.state.muted).toBe(true)
    expect(f.calls.filter((call) => call.startsWith("helper.mute"))).toEqual(["helper.mute true"])
    // Nothing is left waiting for a release: the key works.
    f.core.micKey()
    expect(f.core.state.muted).toBe(false)
  })

  test("the key opens no microphone while the call is connecting, though the helper is there", async () => {
    const f = walkie()
    const connected = deferred<void>()
    f.helper.connect = () => connected.promise
    const starting = f.core.start({ sessionID: "main", location: LOCATION })
    await turns()
    expect(f.calls).toContain("helper.connect")
    f.core.micKey()
    expect(f.core.state.muted).toBe(true)
    expect(f.calls).not.toContain("helper.mute false")
    connected.resolve()
    await starting
    f.core.micKey()
    expect(f.core.state.muted).toBe(false)
  })

  for (const muted of [true, false]) {
    test(`a call started again while the key is held is ${muted ? "muted" : "open"}, as before the press`, async () => {
      const f = walkie()
      await f.live()
      if (!muted) f.core.toggleMute()
      f.core.micKey()
      await f.clock.advance(MIC_KEY.tap)
      f.calls.length = 0
      await f.core.restart({})
      expect(f.core.state.muted).toBe(muted)
      // The key may still be down: its repeat opens nothing, and the new helper is asked about it.
      f.core.micKey()
      expect(f.core.state.muted).toBe(muted)
      expect(f.calls).toContain("helper.hold")
      f.event({ type: "released" })
      f.core.micKey()
      expect(f.core.state.muted).toBe(!muted)
    })
  }

  test("a press while the call is ending opens nothing", async () => {
    const f = walkie()
    await f.live()
    const stopped = deferred<unknown>()
    f.server.stop = () => stopped.promise
    const stopping = f.core.stop()
    f.core.micKey()
    expect(f.core.state.muted).toBe(true)
    stopped.resolve({})
    await stopping
  })

  test("speech heard during a short press mutes again on release", async () => {
    const f = walkie()
    await f.live()
    f.core.micKey()
    await f.levels(100, { silent: false, mic: 0.6 })
    f.event({ type: "released" })
    expect(f.core.state.muted).toBe(true)
    await settle()
    expect(f.calls.filter((call) => call.startsWith("rpc.hold"))).toEqual([
      "rpc.hold true",
      "rpc.hold true stops",
      "rpc.hold false",
    ])
  })
})

describe("every way a call ends leaves nothing running", () => {
  test("hanging up", async () => {
    const f = fakeCall()
    await f.live()
    await f.clock.advance(90_000)
    await f.core.stop()
    expect(f.calls.slice(-2)).toEqual(["rpc.stop call", "helper.close"])
    expect(f.core.state.phase).toBe("idle")
    expect(f.notices().at(-1)).toBe("info: Call ended after 2 min.")
    expect(f.toasts).toEqual([{ message: "Call ended after 2 min.", kind: "ended" }])
    over(f)
  })

  test("the window closing, the plugin being disabled or reloaded, the app quitting", async () => {
    const f = fakeCall()
    await f.live()
    await f.core.dispose()
    expect(f.calls.slice(-2)).toEqual(["rpc.stop call", "helper.close"])
    expect(f.listening()).toBe(false)
    over(f)
    // Nothing can start a call on what is left.
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.core.active).toBe(false)
  })

  test("the helper crashing", async () => {
    const f = fakeCall()
    await f.live()
    f.exit(101, "stream error")
    await settle()
    expect(f.core.state.phase).toBe("error")
    expect(f.core.state.error).toBe("Audio stopped unexpectedly: stream error")
    expect(f.calls).toContain("rpc.stop call")
    expect(f.toasts).toEqual([{ message: "Audio stopped unexpectedly: stream error", kind: "failed" }])
    over(f)
  })

  test("the helper that cannot be started", async () => {
    const f = fakeCall()
    f.helper.start = async () => {
      throw new Error("no microphone found")
    }
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.core.state.error).toBe("no microphone found")
    // The call the server had set up meanwhile is taken down again.
    expect(f.calls).toContain("rpc.stop call")
    over(f)
  })

  test("the server going away", async () => {
    const f = fakeCall()
    await f.live()
    f.server.alive = () => Promise.reject(new Error("fetch failed"))
    await f.clock.advance(HEARTBEAT_EVERY * HEARTBEATS_MISSED)
    expect(f.core.state.phase).toBe("error")
    expect(f.core.state.error).toBe(
      "Lost contact with the OpenCode server, so the call was ended. Start it again once the server is back.",
    )
    over(f)
  })

  test("the server answering nothing at all", async () => {
    const f = fakeCall()
    await f.live()
    f.server.alive = () => new Promise(() => {})
    f.server.stop = () => new Promise(() => {})
    await f.clock.advance(HEARTBEAT_EVERY * (HEARTBEATS_MISSED + 1))
    expect(f.core.state.error).toStartWith("Lost contact with the OpenCode server")
    over(f)
  })

  test("the server restarting and no longer knowing the call", async () => {
    const f = fakeCall()
    await f.live()
    f.server.alive = async () => ({ active: false })
    await f.clock.advance(HEARTBEAT_EVERY)
    expect(f.core.state.phase).toBe("idle")
    expect(f.notices().at(-1)).toBe("info: Call ended (call closed) after under a minute.")
    over(f)
  })

  test("the connection to Grok dropping", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({
      name: "state",
      callID: "call",
      state: "error",
      message: "The connection to Grok dropped: closed (1006)",
      code: "dropped",
      detail: "closed (1006)",
    })
    await settle()
    expect(f.core.state.error).toBe("The connection to Grok dropped: closed (1006)")
    over(f)
  })

  test("another window taking the call over, which the ended call says", async () => {
    const f = fakeCall()
    await f.live()
    await f.clock.advance(10_000)
    f.emit({ name: "state", callID: "call", state: "closed", message: "Moved to another window", code: "moved" })
    await settle()
    expect(f.core.state.phase).toBe("idle")
    expect(f.notices().at(-1)).toBe("info: Call ended (moved to another window) after under a minute.")
    // The server ended it already; it is not asked to again.
    expect(f.calls).not.toContain("rpc.stop call")
    over(f)
  })

  test("taking a call over from another window, which the new call says", async () => {
    const f = fakeCall()
    f.server.start = async () => ({ ...(await Promise.resolve(STARTED_MOVED)) })
    await f.live()
    expect(f.notices()).toContain("info: This call replaced the one in another window.")
    expect(f.core.state.phase).toBe("live")
  })

  test("the audio link closing without a word from the server", async () => {
    const f = fakeCall()
    await f.live()
    f.event({ type: "disconnected" })
    await f.clock.advance(2_000)
    expect(f.core.state.error).toBe("The audio link to OpenCode closed")
    over(f)
  })

  test("the audio link closing just before the server says why, with the next call started at once", async () => {
    const f = fakeCall()
    await f.live()
    f.event({ type: "disconnected" })
    f.emit({ name: "state", callID: "call", state: "closed", message: "Moved to another window", code: "moved" })
    await settle()
    expect(f.core.state.phase).toBe("idle")
    // Nothing is left waiting to hang up on whatever comes next.
    over(f)
    await f.live()
    await f.clock.advance(3_000)
    expect(f.core.state.phase).toBe("live")
    expect(f.core.state.error).toBeUndefined()
    await f.core.stop()
    over(f)
  })

  test("late word about the call before does not end the next attempt", async () => {
    const f = fakeCall()
    await f.live()
    await f.core.stop("Audio stopped unexpectedly: it was ended")
    expect(f.core.state).toMatchObject({ phase: "error", callID: "call" })

    // The next call waits for the server, as it does while the system asks for the microphone.
    const started = deferred<typeof STARTED>()
    f.server.start = () => started.promise
    const starting = f.core.start({ sessionID: "main", location: LOCATION })
    await settle()
    expect(f.core.state).toMatchObject({ phase: "connecting", sessionID: "main" })
    // Nothing of the call before is left to be mistaken for this one.
    expect(f.core.state.callID).toBeUndefined()
    expect(f.core.state.error).toBeUndefined()
    expect(f.core.state.voice).toBeUndefined()
    expect(f.core.state.devices).toBeUndefined()
    f.emit({ name: "state", callID: "call", state: "error", message: "The audio helper disconnected" })
    f.emit({ name: "link", callID: "call", state: "reconnecting" })
    f.emit({ name: "transcript", callID: "call", role: "user", text: "from the old call", final: true })
    await settle()
    expect(f.core.state.phase).toBe("connecting")
    expect(f.running()).toBe(true)
    expect(f.core.state.entries.some((entry) => entry.kind === "user")).toBe(false)

    started.resolve({ ...STARTED, callID: "next" })
    await starting
    expect(f.core.state).toMatchObject({ phase: "live", callID: "next" })
    await f.core.stop()
    over(f)
  })

  test("an event for another call changes nothing", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "state", callID: "other", state: "error", message: "not ours" })
    await settle()
    expect(f.core.state.phase).toBe("live")
    expect(f.running()).toBe(true)
  })

  test("a reason the interface has no words for is shown as the server put it", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "state", callID: "call", state: "error", message: "Something new", code: "unheard-of" })
    await settle()
    expect(f.core.state.error).toBe("Something new")
  })
})

const STARTED_MOVED = {
  callID: "call",
  url: "ws://127.0.0.1:1/",
  token: "one-time-token",
  model: "grok-voice-latest",
  voice: "claudia",
  call: 2,
  moved: true,
}

describe("the connection to Grok dropping and being made again", () => {
  const DROPPED = "The connection to Grok dropped: closed (1006)"

  test("shows as connecting again, says why, and keeps the call, its helper and its transcript", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "transcript", callID: "call", role: "user", text: "Run the tests.", final: true })
    await f.clock.advance(60_000)
    const liveAt = f.core.state.liveAt

    f.emit({ name: "link", callID: "call", state: "reconnecting", detail: "closed (1006)" })
    expect(f.core.state).toMatchObject({ phase: "reconnecting", callID: "call" })
    expect(f.core.stage()).toBe("connecting")
    expect(f.notices().at(-1)).toBe(`error: ${DROPPED}. Reconnecting…`)
    expect(f.toasts).toEqual([{ message: `${DROPPED}. Reconnecting…`, kind: "reconnecting" }])
    expect(f.running()).toBe(true)
    expect(f.core.active).toBe(true)
    // The window goes on telling the server it is there, and a silent line is no dead microphone.
    await f.levels(10_000, { silent: true })
    expect(f.core.state.noInput).toBeUndefined()
    expect(f.calls.filter((call) => call.startsWith("rpc.st") || call.startsWith("helper."))).toEqual([
      "helper.spawn",
      "helper.access",
      "helper.start",
      "rpc.start main",
      "helper.connect",
    ])

    f.emit({ name: "link", callID: "call", state: "restored" })
    expect(f.core.state).toMatchObject({ phase: "live", liveAt })
    // The new connection has not heard what was said before: the user may speak.
    expect(f.core.stage()).toBe("listening")
    expect(f.notices().at(-1)).toBe("info: Reconnected. Go on; you may have to repeat what you said last.")
    expect(f.core.state.entries.some((entry) => entry.kind === "user" && entry.text === "Run the tests.")).toBe(true)

    // The call's length is counted from when it first connected.
    await f.clock.advance(60_000)
    await f.core.stop()
    expect(f.notices().at(-1)).toBe("info: Call ended after 2 min.")
    over(f)
  })

  test("that fails ends the call as any failure does", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "link", callID: "call", state: "reconnecting", detail: "closed (1006)" })
    f.emit({
      name: "state",
      callID: "call",
      state: "error",
      code: "dropped",
      detail: "closed (1006). Connecting again failed: Grok refused the call (503)",
    })
    await settle()
    expect(f.core.state).toMatchObject({ phase: "error" })
    expect(f.core.state.error).toBe(`${DROPPED}. Connecting again failed: Grok refused the call (503)`)
    over(f)
  })

  test("can be hung up on while it is being made", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "link", callID: "call", state: "reconnecting", detail: "closed (1006)" })
    await f.core.stop()
    expect(f.calls.slice(-2)).toEqual(["rpc.stop call", "helper.close"])
    expect(f.core.state).toMatchObject({ phase: "idle" })
    // Word that it came back after all changes nothing.
    f.emit({ name: "link", callID: "call", state: "restored" })
    expect(f.core.state.phase).toBe("idle")
    over(f)
  })

  test("before the helper has its audio link does not make the call live early", async () => {
    const f = fakeCall()
    const connected = deferred<void>()
    f.helper.connect = () => connected.promise
    const starting = f.core.start({ sessionID: "main", location: LOCATION })
    await settle()
    expect(f.core.state.callID).toBe("call")
    f.emit({ name: "link", callID: "call", state: "reconnecting", detail: "closed (1006)" })
    connected.resolve()
    await starting
    expect(f.core.state.phase).toBe("reconnecting")
    f.emit({ name: "link", callID: "call", state: "restored" })
    expect(f.core.state.phase).toBe("live")
    await f.core.stop()
    over(f)
  })

  test("in another call changes nothing", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "link", callID: "other", state: "reconnecting" })
    expect(f.core.state.phase).toBe("live")
    expect(f.toasts).toEqual([])
    await f.core.stop()
  })
})

describe("starting a call again, as for another voice", () => {
  test("ends it and starts it in the call's own session and place, whatever is on screen", async () => {
    const f = fakeCall()
    await f.core.start({ sessionID: "main", location: { directory: "/project/a" } })
    const prepared: string[] = []
    await f.core.restart({ voice: "eve", prepare: async (location) => void prepared.push(location.directory) })
    expect(f.calls.filter((call) => call.startsWith("rpc."))).toEqual([
      "rpc.start main",
      "rpc.screen none",
      "rpc.stop call",
      "rpc.start main as eve",
    ])
    expect(prepared).toEqual(["/project/a"])
    expect(f.core.state).toMatchObject({ phase: "live", sessionID: "main", location: { directory: "/project/a" } })
    expect(f.running()).toBe(true)
    await f.core.stop()
    over(f)
  })

  test("does nothing when no call is running", async () => {
    const f = fakeCall()
    await f.core.restart({ voice: "eve" })
    expect(f.calls).toEqual([])
    expect(f.core.state.phase).toBe("idle")
  })
})

describe("what the call is doing", () => {
  test("connecting, listening and speaking are told apart", async () => {
    const f = fakeCall()
    expect(f.core.stage()).toBe("idle")
    const connected = deferred<void>()
    f.helper.connect = () => connected.promise
    const starting = f.core.start({ sessionID: "main", location: LOCATION })
    await settle()
    expect(f.core.stage()).toBe("connecting")
    connected.resolve()
    await starting
    expect(f.core.stage()).toBe("listening")

    f.emit({ name: "transcript", callID: "call", role: "user", text: "what time is it", final: false })
    expect(f.core.stage()).toBe("listening")
    f.emit({ name: "transcript", callID: "call", role: "user", text: "What time is it?", final: true })
    expect(f.core.stage()).toBe("listening")

    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "It is", final: false })
    f.event({ type: "levels", input: 0, mic: 0, speaker: 0.5, silent: false })
    expect(f.core.stage()).toBe("speaking")
    // A pause in the reply is still the reply, far longer than the tail a finished one is given;
    // it is over when the server closes the turn.
    await f.levels(SPEAKING_TAIL * 4, { silent: false, speaker: 0 })
    expect(f.core.stage()).toBe("speaking")
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "It is noon.", final: true })
    await f.levels(400, { silent: false, speaker: 0 })
    expect(f.core.stage()).toBe("listening")

    f.emit({ name: "activity", callID: "call", busy: true, label: "editing files" })
    expect(f.core.state.mainActivity).toBe("editing files")
  })
})

type Where = { sessionID?: string; remote?: boolean }

const strip = (f: ReturnType<typeof fakeCall>, where: Where = { sessionID: "main" }) =>
  stripView({
    state: f.core.state,
    stage: f.core.stage(),
    sessionID: "sessionID" in where ? where.sessionID : "main",
    sessionTitle: undefined,
    can: { ok: true },
    now: 0,
    dismissed: false,
    remote: where.remote,
    t: (key) => key,
  })!

/** What the strip says: its wording, and separately its indicator. */
function shown(f: ReturnType<typeof fakeCall>, where?: Where) {
  const view = strip(f, where)
  return { words: `${view.title} / ${view.detail}`, indicator: view.indicator }
}

/** What the strip offers to do. */
const actions = (f: ReturnType<typeof fakeCall>, where?: Where) => strip(f, where).actions

/**
 * A reply as the helper reports it, 20 times a second: words of 300 ms, 150 ms between them,
 * and 700 ms between sentences. Returns what the strip showed at every report.
 */
async function reply(f: ReturnType<typeof fakeCall>, sentences: number, look = shown) {
  const seen: ReturnType<typeof shown>[] = []
  const report = async (ms: number, speaker: number) => {
    for (let passed = 0; passed < ms; passed += 50) {
      // One report after the other, as they arrive.
      // oxlint-disable-next-line no-await-in-loop
      await f.levels(50, { silent: false, speaker })
      seen.push(look(f))
    }
  }
  for (let sentence = 0; sentence < sentences; sentence++) {
    for (let word = 0; word < 5; word++) {
      // oxlint-disable-next-line no-await-in-loop
      await report(300, 0.25 + 0.1 * (word % 3))
      // oxlint-disable-next-line no-await-in-loop
      await report(150, 0.02)
    }
    // oxlint-disable-next-line no-await-in-loop
    await report(700, 0)
  }
  return seen
}

function distinct(values: string[]) {
  return [...new Set(values)]
}

describe("the strip while Grok is speaking", () => {
  test("says so for the whole reply, through the pauses between words and sentences", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "transcript", callID: "call", role: "user", text: "讲讲这个选项。", final: true })
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "它决定", final: false })
    const seen = await reply(f, 3)
    expect(distinct(seen.map((view) => view.words))).toEqual(["ui.reading / ui.speakingDetail"])
    expect(distinct(seen.map((view) => view.indicator))).toEqual(["voice"])

    // The reply has been heard to the end: the server closes the turn and the speaker is silent.
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "它决定重连几次。", final: true })
    await f.levels(400, { silent: false, speaker: 0 })
    expect(shown(f).words).toBe("ui.listening / ui.listeningDirect")
  })

  test("goes on saying so through a pause when a task or a notice came in the middle of the reply", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "测试都通过了，", final: false })
    await reply(f, 1)
    // The message's task changes its status while its answer is read.
    f.emit({ name: "task", callID: "call", taskID: "task_1", text: "帮我跑一遍测试。", status: "done" })
    f.emit({ name: "notice", callID: "call", message: "Reconnected." })
    // A pause between two sentences, longer than the tail a finished reply is given.
    await f.levels(1_000, { silent: false, speaker: 0 })
    expect(f.core.stage()).toBe("speaking")
  })

  test("stops saying so when the reply is cut off, once the last of its sound has had its tail and no sooner", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "它决定", final: false })
    // The last frame before the cut is audible; the server closes the turn at that moment.
    await f.levels(300, { silent: false, speaker: 0.4 })
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "它决定", final: true })
    await f.levels(SPEAKING_TAIL - 50, { silent: false, speaker: 0 })
    expect(f.core.stage()).toBe("speaking")
    await f.levels(100, { silent: false, speaker: 0 })
    expect(f.core.stage()).toBe("listening")
  })

  test("a reply that is still open is said to be spoken through a pause that would end a closed one", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "它决定", final: false })
    await f.levels(300, { silent: false, speaker: 0.4 })
    await f.levels(SPEAKING_TAIL + 50, { silent: false, speaker: 0 })
    expect(f.core.stage()).toBe("speaking")
  })

  test("keeps one wording from muting to unmuting, and shows Grok's voice in the indicator only", async () => {
    const f = fakeCall()
    await f.live()
    f.core.toggleMute()
    const before = shown(f)
    expect(before.words).toBe("ui.muted / ui.mutedDirect")
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "它决定", final: false })
    const seen = await reply(f, 3)
    expect(distinct(seen.map((view) => view.words))).toEqual(["ui.muted / ui.mutedDirect"])
    expect(distinct(seen.map((view) => view.indicator))).toEqual(["voice"])
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "它决定重连几次。", final: true })
    await f.levels(400, { silent: false, speaker: 0 })
    expect(shown(f)).toEqual({ words: "ui.muted / ui.mutedDirect", indicator: "flat" })
    f.core.toggleMute()
    expect(shown(f).words).toBe("ui.listening / ui.listeningDirect")
  })
})

/** A live call. */
const direct = async () => {
  const f = fakeCall()
  await f.live()
  return f
}
const draft = (
  f: ReturnType<typeof fakeCall>,
  state: "speaking" | "holding" | "muted" | "parked",
  text: string,
  id = "one",
) => f.emit({ name: "draft", callID: "call", id, state, text, until: 1_500 })

describe("a local call that listens with Grok", () => {
  test("says on the strip that speech goes to xAI", async () => {
    const f = await direct()
    f.emit({ name: "using", callID: "call", engine: "Local", voice: "Sam", toXai: true })
    expect(shown(f).words).toContain("ui.toXai")
  })
})

describe("a live call and what is said in it", () => {
  test("says where the words go, and tells the server what is on screen as it changes", async () => {
    const f = fakeCall()
    f.core.screen({ sessionID: "main" })
    await f.live()
    expect(f.notices().at(-1)).toBe(
      'info: Connected. What you say goes to the session on screen. Say "hang up" or run /voice to end the call.',
    )
    f.core.screen({ sessionID: "other" })
    f.core.screen({ sessionID: "other" })
    f.core.screen({ sessionID: "far", remote: true })
    f.core.screen({})
    expect(f.calls.filter((call) => call.startsWith("rpc.screen"))).toEqual([
      "rpc.screen main",
      "rpc.screen other",
      "rpc.screen far (remote)",
      "rpc.screen none",
    ])
  })

  test("is told of a new session's page and what is chosen there, and passes on the session made for it", async () => {
    const f = fakeCall()
    const page = { id: "draft_1", directory: "/project", agent: "build" }
    f.core.screen({ page })
    await f.core.start({ page, location: LOCATION })
    expect(f.started[0]).toMatchObject({ sessionID: undefined, page })
    f.core.screen({ page })
    f.core.screen({ page: { ...page, agent: "plan" } })
    f.emit({ name: "opened", callID: "call", sessionID: "ses_new", page: "draft_1" })
    f.emit({ name: "draft", callID: "call", id: "one", state: "sent", text: "跑测试。", sessionID: "ses_new" })
    expect(f.calls.filter((call) => call.startsWith("rpc.screen") || call.startsWith("opened"))).toEqual([
      "rpc.screen page draft_1 build",
      "rpc.screen page draft_1 plan",
      "opened draft_1 ses_new",
    ])
    expect(f.core.state.sent?.sessionID).toBe("ses_new")
  })

  test("keeps why no session could be made with the words", async () => {
    const f = await direct()
    f.emit({
      name: "draft",
      callID: "call",
      id: "one",
      state: "parked",
      text: "跑测试。",
      reason: "failed",
      detail: "No model",
    })
    expect(f.core.state.draft).toMatchObject({ state: "parked", reason: "failed", detail: "No model" })
  })

  test("is told the follow-up behaviour as the call starts and when it changes", async () => {
    const f = fakeCall()
    f.core.followUp("queue")
    f.core.screen({ sessionID: "main" })
    await f.core.start({ sessionID: "main", location: LOCATION })
    f.core.followUp("queue")
    f.core.followUp("steer")
    expect(f.calls.filter((call) => call.startsWith("rpc.screen"))).toEqual([
      "rpc.screen main queue",
      "rpc.screen main steer",
    ])
  })

  test("shows what the user is saying, then that it is about to go, with the ways to send and to drop it", async () => {
    const f = await direct()
    expect(shown(f).words).toBe("ui.listening / ui.listeningDirect")
    draft(f, "speaking", "")
    expect(shown(f).words).toBe("ui.listening / ui.listeningDirect")
    draft(f, "speaking", "帮我跑")
    expect(shown(f).words).toBe("ui.hearing / 帮我跑")
    draft(f, "holding", "帮我跑一遍测试。")
    expect(shown(f).words).toBe("ui.holding / 帮我跑一遍测试。")
    expect(actions(f).slice(0, 2)).toEqual(["send", "discard"])
    await f.core.draft("send")
    await f.core.draft("discard")
    expect(f.calls.filter((call) => call.startsWith("rpc.draft"))).toEqual([
      "rpc.draft send one",
      "rpc.draft discard one",
    ])
    f.emit({ name: "draft", callID: "call", id: "one", state: "sent", text: "帮我跑一遍测试。", sessionID: "main" })
    expect(f.core.state.draft).toBeUndefined()
    expect(actions(f)).not.toContain("send")
    // Their words are in the session; nobody on the line is thinking about them.
    f.emit({ name: "task", callID: "call", taskID: "task_1", text: "帮我跑一遍测试。", status: "queued" })
    expect(f.core.stage()).toBe("listening")
    // With nothing waiting there is nothing to send by hand.
    await f.core.draft("send")
    expect(f.calls.filter((call) => call.startsWith("rpc.draft"))).toHaveLength(2)
  })

  test("keeps the message being made when word of an earlier one comes late", async () => {
    const f = await direct()
    draft(f, "holding", "给登录页的。", "a")
    draft(f, "holding", "给文档的。", "b")
    for (const state of ["sent", "dropped"] as const)
      f.emit({ name: "draft", callID: "call", id: "a", state, text: "给登录页的。", reason: "failed" })
    expect(f.core.state.draft).toMatchObject({ id: "b", text: "给文档的。" })
    await f.core.draft("discard")
    expect(f.calls).toContain("rpc.draft discard b")
    f.emit({ name: "draft", callID: "call", id: "b", state: "sent", text: "给文档的。" })
    expect(f.core.state.draft).toBeUndefined()
  })

  test("holds the microphone open for as long as the key is held, and tells the server", async () => {
    const f = await direct()
    f.core.toggleMute()
    f.core.micKey()
    f.core.micKey()
    await f.clock.advance(MIC_KEY.tap)
    f.event({ type: "released" })
    expect(f.core.state.muted).toBe(true)
    await settle()
    expect(f.calls.filter((call) => /^(helper\.(hold|mute)|rpc\.hold)/.test(call))).toEqual([
      "helper.mute true",
      "helper.mute false",
      "helper.hold",
      "rpc.hold true",
      "rpc.hold true stops",
      "helper.mute true",
      "rpc.hold false",
    ])
  })

  test("tells the server of the key and the mute in the order they happened", async () => {
    const f = await direct()
    const answered = deferred<void>()
    f.host.rpc.mute = async (_callID, muted) => {
      f.calls.push(`rpc.mute ${muted}`)
      await answered.promise
    }
    f.core.toggleMute()
    f.core.micKey()
    f.event({ type: "released" })
    const told = () => f.calls.filter((call) => /^rpc\.(mute|hold)/.test(call))
    expect(told()).toEqual(["rpc.mute true"])
    answered.resolve()
    await settle()
    expect(told()).toEqual(["rpc.mute true", "rpc.mute false", "rpc.hold true", "rpc.hold false tap"])
  })

  test("tells the server when the microphone is muted and unmuted", async () => {
    const f = await direct()
    f.core.toggleMute()
    f.core.toggleMute()
    await settle()
    expect(f.calls.filter((call) => call.startsWith("rpc.mute"))).toEqual(["rpc.mute true", "rpc.mute false"])
  })

  test("takes the voice of the engine it has moved to, by name and on its card", async () => {
    const f = fakeCall()
    f.server.start = async () => ({ ...STARTED, engine: "local" as const, voice: "Aria" })
    await f.live()
    f.emit({ name: "link", callID: "call", state: "restored", engine: "cloud", voice: "claudia" })
    expect(f.core.state.voice).toBe("claudia")
    expect(readerName(f.core.state)).toBe("Claudia")
  })

  test("keeps the message being made in sight while muted, with the ways to send and drop it", async () => {
    const f = await direct()
    draft(f, "speaking", "帮我跑")
    f.core.toggleMute()
    expect(shown(f).words).toBe("ui.hearing / 帮我跑")
    draft(f, "muted", "帮我跑")
    expect(shown(f).words).toBe("ui.heldMuted / 帮我跑")
    expect(actions(f).slice(0, 2)).toEqual(["send", "discard"])
  })

  test("takes a short press of the key for mute and unmute", async () => {
    const f = await direct()
    f.core.micKey()
    f.event({ type: "released" })
    await f.clock.advance(MIC_KEY.tap)
    expect(f.core.state.muted).toBe(true)
  })

  for (const [what, fails] of [
    ["the window loses focus", (f: ReturnType<typeof fakeCall>) => f.core.micKeyLost()],
    ["the helper reports an error", (f: ReturnType<typeof fakeCall>) => f.event({ type: "error", message: "no" })],
    ["the helper loses the call", (f: ReturnType<typeof fakeCall>) => f.event({ type: "disconnected" })],
  ] as const) {
    test(`ends muted when ${what} while the key mutes`, async () => {
      const f = await direct()
      f.core.micKey()
      await f.clock.advance(MIC_KEY.tap)
      fails(f)
      f.event({ type: "released" })
      expect(f.core.state.muted).toBe(true)
      expect(f.calls.filter((call) => call.startsWith("helper.mute"))).toEqual(["helper.mute true", "helper.mute true"])
      // Only the user opens it again.
      f.core.toggleMute()
      expect(f.core.state.muted).toBe(false)
    })
  }

  test("says which words went nowhere, and why", async () => {
    const f = await direct()
    const dropped = (reason: "nothing" | "withdrawn" | "no_session" | "remote" | "failed" | "permission") => {
      draft(f, "holding", "把按钮改成红色。")
      f.emit({
        name: "draft",
        callID: "call",
        id: "one",
        state: "dropped",
        text: reason === "nothing" ? "" : "把按钮改成红色。",
        reason,
        detail: reason === "failed" ? "Session not found" : undefined,
      })
      expect(f.core.state.draft).toBeUndefined()
      return f.notices().at(-1)
    }
    const before = f.notices().length
    dropped("nothing")
    expect(f.notices()).toHaveLength(before)
    expect(dropped("withdrawn")).toBe("info: Withdrawn, not sent: “把按钮改成红色。”")
    expect(dropped("no_session")).toBe("error: Not sent, because no session was opened: “把按钮改成红色。”")
    expect(dropped("remote")).toBe(
      "error: Not sent, because the session on screen is on another server: “把按钮改成红色。”",
    )
    expect(dropped("failed")).toBe("error: Not sent (Session not found): “把按钮改成红色。”")
    expect(dropped("permission")).toContain("a permission request was waiting")
  })

  test("asks for a session when words wait for one, and says so where voice cannot reach", async () => {
    const f = await direct()
    draft(f, "parked", "帮我跑一遍测试。")
    expect(shown(f).words).toBe("ui.parked / ui.parkedDetail")
    expect(actions(f)[0]).toBe("discard")
    f.emit({
      name: "draft",
      callID: "call",
      id: "one",
      state: "dropped",
      text: "帮我跑一遍测试。",
      reason: "no_session",
    })
    expect(shown(f, { remote: true }).words).toBe("ui.listening / ui.remoteDetail")
    expect(shown(f, { sessionID: undefined }).words).toBe("ui.listening / ui.noSessionDetail")
  })

  test("is the same call above every session: nowhere to go back to", async () => {
    const f = await direct()
    expect(actions(f, { sessionID: "other" })).not.toContain("goToCall")
    expect(shown(f, { sessionID: "other" }).words).toBe("ui.listening / ui.listeningDirect")
  })

  test("names the reading of an answer as that, and shows the session's work while it waits", async () => {
    const f = await direct()
    f.emit({ name: "activity", callID: "call", busy: true, label: "running a command" })
    expect(shown(f).words).toBe("ui.listening / ui.opencode")
    f.emit({ name: "transcript", callID: "call", role: "assistant", text: "测试都通过了。", final: false })
    f.event({ type: "levels", input: 0, mic: 0, speaker: 0.5, silent: false })
    expect(shown(f)).toEqual({ words: "ui.reading / ui.opencode", indicator: "voice" })
    f.emit({ name: "activity", callID: "call", busy: false })
    expect(shown(f).words).toBe("ui.reading / ui.speakingDetail")
  })

  test("mutes when told to by voice, and stays muted if told twice", async () => {
    const f = await direct()
    f.emit({ name: "control", callID: "call", action: "mute" })
    f.emit({ name: "control", callID: "call", action: "mute" })
    expect(f.core.state.muted).toBe(true)
    expect(f.calls.filter((call) => call.startsWith("helper.mute"))).toEqual(["helper.mute true"])
  })

  test("forgets what was being said when the call ends", async () => {
    const f = await direct()
    draft(f, "holding", "帮我跑一遍测试。")
    await f.core.stop()
    expect(f.core.state.draft).toBeUndefined()
  })
})

describe("what he is told when the voice service is not there", () => {
  const KEYS = [
    "readUnavailable",
    "askUnread",
    "hearingUnavailable",
    "readInstead",
    "startUnavailable",
    "startNoQuota",
    "startNoQuotaUntil",
    "failureNoQuota",
    "failureNoQuotaUntil",
  ] as const

  test("is said in the app's words, not the server's", async () => {
    const f = fakeCall()
    await f.live()
    for (const code of KEYS.slice(0, 5))
      f.emit({ name: "notice", callID: "call", message: "HTTP 500 at 10.0.0.1", code })
    await settle()
    expect(f.notices().slice(-5)).toEqual(KEYS.slice(0, 5).map((key) => `error: ${MESSAGES[key]}`))
  })

  test("also when the call cannot start", async () => {
    const f = fakeCall()
    f.host.rpc.start = () =>
      Promise.reject({ _tag: "RpcError", type: "unavailable", message: "whisper at 10.0.0.1: Unable to connect" })
    await f.core.start({ sessionID: "main", location: LOCATION })
    await settle()
    expect(f.core.state.error).toBe(MESSAGES.startUnavailable)
  })

  test("is there in all four languages, with no address in it", () => {
    for (const locale of [de, en, zh, zht])
      for (const key of KEYS) expect((locale as Record<string, string>)[key]).toMatch(/^(?!.*(:\/\/|\d\.\d)).+/)
    for (const key of KEYS) expect((en as Record<string, string>)[key]).toBe(MESSAGES[key])
  })
})

describe("words left out as someone else's voice", () => {
  test("can be sent once, from the strip or the transcript, and newer ones take the strip", async () => {
    const f = fakeCall()
    await f.live()
    const out = (id: string, text: string) =>
      f.emit({ name: "draft", callID: "call", id, state: "dropped", reason: "voice", text })
    out("draft_1", "中午吃什么？")
    out("draft_2", "下午开会。")
    expect(f.core.state.leftOut).toMatchObject({ id: "draft_2", text: "下午开会。" })
    await f.core.keep("draft_1")
    expect(f.core.state.leftOut?.id).toBe("draft_2")
    await f.core.keep("draft_2")
    expect(f.core.state.leftOut).toBeUndefined()
    expect(f.calls.filter((call) => call.startsWith("rpc.draft"))).toEqual([
      "rpc.draft keep draft_1",
      "rpc.draft keep draft_2",
    ])
    expect(f.core.state.entries.filter((entry) => entry.kind === "notice" && entry.keep)).toEqual([])
  })
})

describe("what the strip says when something is not there", () => {
  for (const code of ["readUnavailable", "askUnread", "hearingUnavailable", "readInstead"] as const) {
    test(`says ${code} for a while, over what else it would say`, async () => {
      const f = fakeCall()
      await f.live()
      f.emit({ name: "notice", callID: "call", message: "HTTP 500", code })
      await settle()
      expect(strip(f)).toMatchObject({ detail: code, important: true })
      await f.clock.advance(NOTE_FOR)
      expect(strip(f).detail).not.toBe(code)
    })
  }

  test("says it from the start of a call that begins without its voice", async () => {
    const f = fakeCall()
    const start = f.host.rpc.start
    f.host.rpc.start = async (input, location) => ({ ...(await start(input, location)), codes: ["readUnavailable"] })
    await f.live()
    expect(strip(f).detail).toBe("readUnavailable")
    expect(f.notices()).toContain(`error: ${MESSAGES.readUnavailable}`)
  })

  const until = new Date(2026, 11, 26, 4, 1).getTime()

  test("says that the quota is gone and local is too, and when the quota returns", async () => {
    /* oxlint-disable no-await-in-loop -- one case after another */
    for (const [data, said] of [
      [{ unreachable: true }, MESSAGES.startNoGrok],
      [{ lack: "hexMissing" }, MESSAGES.startLacking.replace("{{why}}", MESSAGES["lack.hexMissing"])],
      [
        { lack: "noRecognizer", keyless: true },
        MESSAGES.startLackingKeyless.replace("{{why}}", MESSAGES["lack.noRecognizer"]),
      ],
      [{ quota: true }, MESSAGES.startNoQuota],
      [{ quota: true, until }, MESSAGES.startNoQuotaUntil.replace("{{time}}", clockTime(until))],
    ] as const) {
      const f = fakeCall()
      f.host.rpc.start = () => Promise.reject({ _tag: "RpcError", type: "unavailable", message: "503", data })
      await f.core.start({ sessionID: "main", location: LOCATION })
      await settle()
      expect(f.core.state.error).toBe(said)
    }
    /* oxlint-enable no-await-in-loop */
    expect(clockTime(until)).toBe("12/26 04:01")
  })

  test("says the same when a running call ends for it", async () => {
    const f = fakeCall()
    await f.live()
    f.emit({ name: "state", callID: "call", state: "error", code: "noQuotaUntil", detail: String(until) })
    await settle()
    expect(f.core.state.error).toBe(MESSAGES.failureNoQuotaUntil.replace("{{time}}", clockTime(until)))
  })
})

describe("a voice whose model is being loaded", () => {
  test("is said on the strip until it takes over, and what did not load is told", async () => {
    const f = await direct()
    f.emit({
      name: "using",
      callID: "call",
      engine: "Local",
      voice: "Robin",
      loading: "Aria",
      loadingID: "speaker:aria",
    })
    expect(f.core.state.using).toMatchObject({ voice: "Robin", loading: "Aria", loadingID: "speaker:aria" })
    expect(shown(f).words).toContain("ui.voiceLoading")
    const fallback = { list: "speech" as const, code: "notLoaded" as const, from: "Aria", to: "Robin", reason: "no" }
    f.emit({ name: "using", callID: "call", engine: "Local", voice: "Robin", fallback })
    expect(f.core.state.using).toEqual({ engine: "Local", voice: "Robin" })
    expect(shown(f).words).toContain("ui.note.notLoaded")
  })
})

const hungUpReading = async () => {
  const f = await direct()
  f.server.stop = async () => ({ stopped: false, reading: true })
  await f.core.hangUp()
  return f
}

describe("hanging up while something is being read", () => {
  test("closes the microphone at once and stays to read, with a stop button", async () => {
    const f = await hungUpReading()
    expect(f.calls).toContain("helper.deafen")
    expect(f.calls).not.toContain("helper.close")
    expect(f.core.active).toBe(true)
    expect(f.core.state.phase).toBe("reading")
    expect(shown(f)).toEqual({ words: "ui.finishingReading / ui.finishingDetail", indicator: "voice" })
    expect(actions(f)).toEqual(["stop"])
  })

  test("has no microphone to mute or open, and is not started again", async () => {
    const f = await hungUpReading()
    const before = f.calls.length
    f.core.toggleMute()
    f.core.micKey()
    await f.core.restart({})
    await turns()
    expect(f.calls.slice(before)).toEqual([])
    expect(f.core.state.phase).toBe("reading")
  })

  test("is over when the server says the passage has been read", async () => {
    const f = await hungUpReading()
    f.emit({ name: "state", callID: "call", state: "closed" })
    await turns()
    over(f)
    expect(f.core.state.phase).not.toBe("reading")
  })

  for (const [how, stop] of [
    ["the stop button", (f: ReturnType<typeof fakeCall>) => f.core.stop()],
    ["hanging up again", (f: ReturnType<typeof fakeCall>) => f.core.hangUp()],
  ] as const)
    test(`ends at once with ${how}`, async () => {
      const f = await hungUpReading()
      f.server.stop = async () => ({ stopped: true })
      await stop(f)
      await turns()
      over(f)
    })

  test("gives way to a new call", async () => {
    const f = await hungUpReading()
    f.server.stop = async () => ({ stopped: true })
    await f.core.start({ sessionID: "main", location: LOCATION } as never)
    expect(f.calls).toContain("helper.close")
    expect(f.core.state.phase).not.toBe("reading")
  })

  test("whose end is told before the hang-up is answered, ends cleanly", async () => {
    const f = await direct()
    const answered = deferred<unknown>()
    f.server.stop = () => answered.promise
    const hanging = f.core.hangUp()
    f.emit({ name: "state", callID: "call", state: "reading" })
    f.emit({ name: "state", callID: "call", state: "closed" })
    f.event({ type: "disconnected" })
    answered.resolve({ stopped: false, reading: true })
    await hanging
    await f.clock.advance(3_000)
    over(f)
    expect(f.core.state.phase).toBe("idle")
  })

  test("gives way to a new call asked for while it is closing", async () => {
    const f = await hungUpReading()
    const closed = deferred<void>()
    f.helper.close = () => closed.promise
    f.emit({ name: "state", callID: "call", state: "closed" })
    f.helper.close = async () => {}
    const starting = f.core.start({ sessionID: "main", location: LOCATION })
    await turns()
    closed.resolve()
    await starting
    expect(f.calls.filter((call) => call.startsWith("rpc.start"))).toHaveLength(2)
    expect(f.core.active).toBe(true)
    expect(f.core.state.phase).not.toBe("reading")
  })

  test("by voice, closes the microphone when the server says so", async () => {
    const f = await direct()
    f.emit({ name: "state", callID: "call", state: "reading" })
    expect(f.calls).toContain("helper.deafen")
    expect(f.core.state.phase).toBe("reading")
  })

  test("is just hanging up when nothing is being read", async () => {
    const f = await direct()
    await f.core.hangUp()
    over(f)
  })
})

/** A call whose hang-up the server has not answered yet. */
async function beingHungUp() {
  const f = fakeCall()
  await f.live()
  const answered = deferred<unknown>()
  f.server.stop = () => answered.promise
  const hanging = f.core.toggle(() => f.core.start({ sessionID: "main", location: LOCATION }))
  f.server.stop = async () => ({ stopped: true })
  expect(f.core.state.phase).toBe("closing")
  const tap = () => f.core.toggle(() => f.core.start({ sessionID: "main", location: LOCATION }))
  const started = () => f.calls.filter((call) => call.startsWith("rpc.start")).length
  return { f, hanging, tap, started, answer: () => answered.resolve({ stopped: true }) }
}

describe("asking for a call in the moment of hanging up", () => {
  test("starts one once the last has ended, and only one for two presses", async () => {
    const { f, hanging, tap, started, answer } = await beingHungUp()
    const presses = [tap(), tap()]
    await turns()
    expect(started()).toBe(1)
    answer()
    await Promise.all([hanging, ...presses])
    expect(started()).toBe(2)
    expect(f.core.state.phase).not.toBe("closing")
    expect(f.core.active).toBe(true)
  })

  test("is withdrawn by hanging up again", async () => {
    const { f, hanging, tap, started, answer } = await beingHungUp()
    const pressed = tap()
    const again = f.core.hangUp()
    answer()
    await Promise.all([hanging, pressed, again])
    expect(started()).toBe(1)
    expect(f.core.active).toBe(false)
  })
})

describe("the space bar that talks from outside the strip", () => {
  const free = { talking: true, route: "session", typing: false, dialog: false }

  test("works in a session and on a new session's page", () => {
    expect(spaceTalks(free)).toBe(true)
    expect(spaceTalks({ ...free, route: "draft" })).toBe(true)
  })

  test("does nothing on a page that shows no call, where the microphone would open unseen", () => {
    for (const route of ["settings", "home", "automations", "something new"])
      expect(spaceTalks({ ...free, route })).toBe(false)
  })

  test("is left to whatever else could mean it", () => {
    expect(spaceTalks({ ...free, typing: true })).toBe(false)
    expect(spaceTalks({ ...free, dialog: true })).toBe(false)
    expect(spaceTalks({ ...free, talking: false })).toBe(false)
  })
})

/** The real helper link, over a pipe the test answers on and can break. */
function piped(f: ReturnType<typeof fakeCall>) {
  const pipe = { broken: false }
  f.host.helper = (callbacks) => {
    const link = new HelperLink(callbacks, f.clock.timers)
    const say = (event: Record<string, unknown>) => link.output(`${JSON.stringify(event)}\n`)
    link.attach({
      write(line) {
        if (pipe.broken) throw new Error("audio helper is not running")
        const { type, id } = JSON.parse(line) as { type: string; id: number }
        if (type === "access") say({ type: "access", id, microphone: "allowed" })
        if (type === "start") say({ type: "audio", id })
        if (type === "connect") say({ type: "connected", id })
        if (type === "close") link.exit(0)
      },
      kill: () => link.exit(null),
    })
    // A process says nothing before it has been handed over.
    queueMicrotask(() => say({ type: "ready", protocol: 3 }))
    return link
  }
  return pipe
}

/** A live call that was hung up while reading, whose helper is slow to go. */
async function reading() {
  const f = fakeCall()
  await f.live()
  f.emit({ name: "state", callID: "call", state: "reading" })
  const gone = deferred<void>()
  f.helper.close = () => gone.promise
  return { f, gone }
}

describe("what arrives while a call is being taken down", () => {
  test("a stop waits for the end already under way", async () => {
    const { f, gone } = await reading()
    f.emit({ name: "state", callID: "call", state: "closed" })
    let stopped = false
    void f.core.stop().then(() => (stopped = true))
    await settle()
    expect(stopped).toBe(false)
    gone.resolve()
    await settle()
    expect(stopped).toBe(true)
    expect(f.core.active).toBe(false)
  })

  test("a start waiting for the call to end returns when the interface goes meanwhile", async () => {
    const f = fakeCall()
    await f.live()
    const gone = deferred<void>()
    f.helper.close = () => gone.promise
    void f.core.stop()
    await settle()
    let returned = false
    void f.core.start({ sessionID: "main", location: LOCATION }).then(() => (returned = true))
    void f.core.dispose()
    await settle()
    gone.resolve()
    await settle()
    expect(returned).toBe(true)
  })

  test("a broken helper pipe does not stop the call from ending", async () => {
    const f = fakeCall()
    const pipe = piped(f)
    await f.live()
    expect(f.core.state.phase).toBe("live")
    f.core.micKey()
    pipe.broken = true
    void f.core.stop()
    await settle()
    // A helper that cannot be told to go is ended after a moment.
    await f.clock.advance(5_000)
    expect(f.core.state.phase).toBe("idle")
  })

  test("a broken helper pipe does not stop a hang-up from reaching the server", async () => {
    const f = fakeCall()
    const pipe = piped(f)
    await f.live()
    pipe.broken = true
    void f.core.hangUp()
    await settle()
    // A helper that cannot be told to go is ended after a moment.
    await f.clock.advance(5_000)
    expect(f.calls).toContain("rpc.stop call")
    expect(f.core.state.phase).toBe("idle")
  })

  test("a link that fails takes down the call the server has set up", async () => {
    const f = fakeCall()
    f.helper.connect = async () => {
      throw new Error("the audio relay refused the helper")
    }
    await f.core.start({ sessionID: "main", location: LOCATION })
    expect(f.calls).toContain("rpc.stop call")
    expect(f.core.state.phase).toBe("error")
    expect(f.core.state.error).toBe("the audio relay refused the helper")
  })

  test("a reading that ends before the hang-up is answered does not bring the call back", async () => {
    const f = fakeCall()
    await f.live()
    const gone = deferred<void>()
    const answered = deferred<unknown>()
    f.helper.close = () => gone.promise
    f.server.stop = () => answered.promise
    void f.core.hangUp()
    f.emit({ name: "state", callID: "call", state: "closed" })
    answered.resolve({ reading: true })
    await settle()
    expect(f.core.state.phase).not.toBe("live")
    gone.resolve()
    await settle()
    expect(f.core.state.phase).toBe("idle")
  })

  test("a second hang-up is not undone by the answer to the first", async () => {
    const f = fakeCall()
    await f.live()
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    f.server.stop = () => first.promise
    void f.core.hangUp()
    f.server.stop = () => second.promise
    void f.core.hangUp()
    first.resolve({ reading: true })
    await settle()
    expect(f.core.state.phase).toBe("closing")
    second.resolve({})
    await settle()
    expect(f.core.state.phase).toBe("idle")
  })

  test("a heartbeat does not turn a failure into an orderly end", async () => {
    const f = fakeCall()
    await f.live()
    const answered = deferred<unknown>()
    f.server.stop = () => answered.promise
    f.server.alive = async () => ({ active: false })
    void f.core.stop("The microphone is gone")
    await f.clock.advance(HEARTBEAT_EVERY)
    answered.resolve({})
    await settle()
    expect(f.core.state.phase).toBe("error")
    expect(f.core.state.error).toBe("The microphone is gone")
  })

  test("a restart does not revive a call that is ending", async () => {
    const f = fakeCall()
    await f.live()
    void f.core.hangUp()
    void f.core.restart({})
    await settle()
    expect(f.started).toHaveLength(1)
    expect(f.core.state.phase).toBe("idle")
  })

  test("a hang-up during a restart withdraws it", async () => {
    const f = fakeCall()
    await f.live()
    const answered = deferred<unknown>()
    f.server.stop = () => answered.promise
    void f.core.restart({})
    void f.core.hangUp()
    answered.resolve({})
    await settle()
    expect(f.started).toHaveLength(1)
    expect(f.core.state.phase).toBe("idle")
  })

  test("a helper that goes in good order while connecting ends the attempt", async () => {
    const f = fakeCall()
    const opened = deferred<void>()
    f.helper.start = () => opened.promise
    void f.core.start({ sessionID: "main", location: LOCATION })
    await settle()
    f.exit(0)
    await settle()
    expect(f.core.active).toBe(false)
  })
})

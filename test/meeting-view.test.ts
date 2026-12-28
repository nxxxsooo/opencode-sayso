/** What the strip says of a meeting, and which buttons it offers. */
import { describe, expect, test } from "bun:test"

import { meetingButton, meetingView, movingView, offerView } from "../gui/meeting"
import type { MeetingState } from "../src/shared/meeting"

const t = (key: string) => key
const state = (patch: Partial<MeetingState> = {}): MeetingState => ({
  sessionID: "ses_a",
  directory: "/project",
  title: "Consulting",
  phase: "listening",
  startedAt: 0,
  thinking: false,
  ...patch,
})
const view = (
  patch: Partial<MeetingState> = {},
  input: { sessionID?: string; now?: number; nothingNew?: boolean } = {},
) => meetingView({ state: state(patch), sessionID: "ses_a", now: 10_000, t, ...input })

const switching = (patch: Partial<MeetingState> = {}) =>
  meetingView({ state: state(patch), sessionID: "ses_a", now: 10_000, switchable: true, t }).actions

describe("meeting strip", () => {
  test("listening offers the three cues and the end", () => {
    expect(view()).toMatchObject({
      title: "meeting.listening",
      indicator: "listen",
      detail: "00:10",
      help: "meeting.listeningNote",
      actions: ["cue", "end"],
    })
  })

  test("a cue the user is already answering, or an old one, is shown dim", () => {
    const cue = { id: "c1", kind: "warn" as const, label: "Careful: ", text: "no price", at: 1_000 }
    expect(view({ cue }).cue).toEqual({
      text: "Careful: no price",
      age: "meeting.ago",
      dim: false,
      late: false,
    })
    expect(view({ cue: { ...cue, late: true } })).toMatchObject({ cue: { dim: true, late: true } })
    expect(view({ cue }, { now: 120_000 }).cue?.dim).toBe(true)
  })

  test("another conversation is told where the cues go, without them", () => {
    const shown = view(
      { cue: { id: "c2", kind: "ask", label: "Ask: ", text: "stock?", at: 0 } },
      { sessionID: "ses_b" },
    )
    expect(shown).toMatchObject({ title: "meeting.listening", detail: "meeting.cuesIn", actions: ["go", "end"] })
    expect(shown.cue).toBeUndefined()
  })

  test("each problem has its way out", () => {
    const actions = (problem: MeetingState["problem"]) => view({ problem }).actions
    expect(actions("recording")).toEqual(["record", "end"])
    expect(actions("model")).toEqual(["retry", "end"])
    expect(actions("modelChanged")).toEqual(["back", "end"])
    expect(actions("quiet")).toEqual(["still", "end"])
    expect(actions("gone")).toEqual(["end"])
    expect(view({ problem: "noThem" })).toMatchObject({ tone: "warning", title: "meeting.noThem" })
  })

  test("an unfinished meeting offers the minutes or only the tools", () => {
    expect(view({ phase: "unfinished" }).actions).toEqual(["minutes", "dismiss"])
    expect(view({ phase: "unfinished", problem: "tools", detail: "x" }).detail).toBe("meeting.toolsOff")
  })

  test("elsewhere an unfinished meeting is one line that can be closed", () => {
    const shown = view({ phase: "unfinished", detail: "Step interrupted" }, { sessionID: "ses_b" })
    expect(shown).toMatchObject({ title: "meeting.unfinishedElsewhere", important: false, actions: ["close"] })
    expect(shown.detail).toBeUndefined()
  })

  test("the composer's button ends the meeting, as it ends a call", () => {
    expect(meetingButton(state(), "ses_a", t)).toMatchObject({ kind: "live", label: "meeting.action.end" })
    expect(meetingButton(state(), "ses_b", t)).toMatchObject({ kind: "live", label: "meeting.endElsewhere" })
    expect(meetingButton(state({ phase: "writing" }), "ses_a", t)).toMatchObject({ kind: "closing", disabled: true })
    expect(meetingButton(state({ phase: "unfinished" }), "ses_a", t)).toBeUndefined()
    expect(meetingButton(undefined, "ses_a", t)).toBeUndefined()
  })

  test("thinking and a button that brought nothing are said beside the clock", () => {
    expect(view({ thinking: true })).toMatchObject({ indicator: "work", detail: "00:10 · ui.thinking" })
    expect(view({}, { nothingNew: true }).detail).toBe("00:10 · meeting.nothingNew")
  })

  test("nothing is offered while it is wrapping up", () => {
    expect(view({ phase: "writing" })).toMatchObject({ indicator: "work", actions: [] })
  })

  test("its first seconds say where the words go, then the clock", () => {
    expect(view({ model: "Main" }, { now: 2_000 }).detail).toBe("meeting.sentTo")
    expect(view({ model: "Main" }, { now: 10_000 }).detail).toBe("00:10")
  })

  test("the way to a call comes first, so that no other button moves, and only while it is calm", () => {
    expect(switching()).toEqual(["call", "cue", "end"])
    for (const problem of ["noThem", "recording", "model"] as const)
      expect(switching({ problem })).not.toContain("call")
    for (const phase of ["starting", "writing", "unfinished"] as const)
      expect(switching({ phase })).not.toContain("call")
  })

  test("on the way to a meeting or a call it says so, and what can be given up", () => {
    const moving = { to: "meeting" as const, sessionID: "ses_a", directory: "/project" }
    expect(movingView(moving, "ses_a", t)).toMatchObject({ title: "meeting.starting", indicator: "work", actions: [] })
    expect(movingView({ ...moving, to: "call" }, "ses_b", t)).toMatchObject({
      title: "meeting.switch.writing",
      actions: ["go", "cancel"],
    })
  })

  test("the offer to sit in has its button and a way to turn it down", () => {
    expect(offerView({ title: "Design sync" }, t)).toMatchObject({
      title: "meeting.offer",
      actions: ["sitIn", "quiet"],
    })
    expect(offerView({ title: "" }, t).title).toBe("meeting.offerUntitled")
  })
})

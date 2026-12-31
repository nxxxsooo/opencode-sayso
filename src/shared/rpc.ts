/**
 * The `sayso` contract both plugins share. Wire names, fields and error tags are the
 * published ones; the schemas are checked against the host's portable definition, not built
 * with a runtime helper from that package.
 */
import type { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"

import {
  ConnectionKind,
  DefaultNames,
  EngineEntry,
  Lack,
  Lists,
  RecognitionEntry,
  SpeechEntry,
  VoiceProblem,
} from "./entries"
import { Cue, HexMeeting, MeetingRefusal, MeetingSheet, MeetingState, MeetingWords } from "./meeting"

const language = z.string().regex(/^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,8})*)$/)
const speed = z.number().min(0.7).max(1.5)
const hold = z.number().min(0.5).max(3)

/** How a call is asked to go, besides the voice. Unsaid, the server uses speed 1, auto, no polishing. */
export const CallSettings = z.object({
  speed,
  language,
  polish: z.boolean(),
  hold: hold.optional(),
  autoGain: z.boolean().optional(),
})
export type CallSettings = z.infer<typeof CallSettings>

export const NewPage = z.object({
  id: z.string(),
  directory: z.string(),
  agent: z.string().optional(),
  model: z
    .object({
      providerID: z.string(),
      id: z.string(),
      variant: z.string().optional(),
    })
    .optional(),
})
export type NewPage = z.infer<typeof NewPage>

export const EngineSide = z.enum(["cloud", "local"])
export type EngineSide = z.infer<typeof EngineSide>

export const ListName = z.enum(["engines", "recognition", "speech"])
export type ListName = z.infer<typeof ListName>

export const Fallback = z.object({
  list: ListName,
  code: z.enum(["quota", "unreachable", "keyless", "failed", "notLoaded"]),
  from: z.string(),
  to: z.string(),
  reason: z.string(),
})
export type Fallback = z.infer<typeof Fallback>

export const Using = z.object({
  engine: z.string(),
  voice: z.string(),
  loading: z.string().optional(),
  loadingID: z.string().optional(),
  switching: z.string().optional(),
  toXai: z.boolean().optional(),
})
export type Using = z.infer<typeof Using>

export const Trial = z.object({
  ready: z.boolean(),
  reason: z.string().optional(),
  ms: z.number(),
  firstSound: z.number().optional(),
})
export type Trial = z.infer<typeof Trial>

export const FollowUp = z.enum(["steer", "queue"])
export type FollowUp = z.infer<typeof FollowUp>

export const DraftState = z.enum(["speaking", "holding", "muted", "parked", "sent", "dropped"])
export type DraftState = z.infer<typeof DraftState>

export const DropReason = z.enum([
  "nothing",
  "withdrawn",
  "no_session",
  "remote",
  "failed",
  "permission",
  "unheard",
  "voice",
  "screen",
])
export type DropReason = z.infer<typeof DropReason>

export const TaskStatus = z.enum(["queued", "running", "done", "failed", "cancelled"])
export type TaskStatus = z.infer<typeof TaskStatus>

const none = z.object({})
const known = z.object({ known: z.boolean() })
const started = z.object({ started: z.boolean() })

const unavailable = z.object({
  quota: z.boolean().optional(),
  unreachable: z.boolean().optional(),
  lack: Lack.optional(),
  keyless: z.boolean().optional(),
  until: z.number().optional(),
})

const readCode = z.enum(["readUnavailable", "inMeeting", "answerChanged", "nothingToRead"])
const previewCode = z.enum(["inCall", "readUnavailable", "inMeeting"])
/** An ID of OpenCode's or of a reading. */
const id = z.string().max(200)
/** A stretch of an answer: `Place` in `src/server/replay.ts`. */
const place = z.object({
  passage: z.number().int().nonnegative().max(100_000),
  at: z.number().int().nonnegative().max(1_000_000),
})
const readAnswer = {
  started: z.boolean(),
  reason: z.string().optional(),
  url: z.string().optional(),
  token: z.string().optional(),
}

const modelRefuse = z.enum([
  "notFolder",
  "noConfig",
  "notQwen",
  "voiceDesign",
  "noSpeakers",
  "incomplete",
  "notBase",
  "several",
])
const modelProblem = z.enum(["notFolder", "noConfig", "notQwen", "voiceDesign", "noSpeakers", "incomplete", "notBase"])

const setup = z.object({
  engines: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: z.enum(["grok", "local"]),
      enabled: z.boolean(),
      ready: z.boolean().optional(),
    }),
  ),
  voice: z.string(),
  localVoice: z.string().optional(),
  local: z.object({ ready: z.boolean(), reason: z.string().optional() }).optional(),
  problem: z.string().optional(),
})

const tested = z.discriminatedUnion("list", [
  z.object({ list: z.literal("engines"), value: EngineEntry }),
  z.object({ list: z.literal("recognition"), value: RecognitionEntry }),
  z.object({ list: z.literal("speech"), value: SpeechEntry }),
])

export const SaySo = {
  id: "sayso",
  methods: {
    start: {
      input: z.object({
        sessionID: z.string().optional(),
        page: NewPage.optional(),
        voice: z.string().optional(),
        settings: CallSettings.optional(),
        names: DefaultNames.optional(),
        engine: z.string().optional(),
      }),
      output: z.object({
        callID: z.string(),
        url: z.string(),
        token: z.string(),
        model: z.string(),
        voice: z.string(),
        engine: EngineSide,
        switched: z.boolean().optional(),
        using: Using,
        fallbacks: z.array(Fallback),
        call: z.number(),
        notices: z.array(z.string()).optional(),
        codes: z.array(z.string()).optional(),
        moved: z.boolean().optional(),
      }),
      errors: {
        not_signed_in: z.object({ reason: z.string() }),
        rejected: none,
        unavailable,
      },
    },
    stop: {
      input: z.object({ callID: z.string(), finish: z.boolean().optional() }),
      output: z.object({ stopped: z.boolean(), reading: z.boolean().optional() }),
    },
    status: {
      input: z.object({ names: DefaultNames.optional() }),
      output: z.object({
        signedIn: z.boolean(),
        callID: z.string().optional(),
        sessionID: z.string().optional(),
        helper: z.string().optional(),
        helperMissing: z.string().optional(),
        polish: z.enum(["Claude", "Grok"]).nullable().optional(),
        setup,
      }),
    },
    alive: {
      input: z.object({ callID: z.string() }),
      output: z.object({ active: z.boolean() }),
    },
    lists: {
      input: z.object({ names: DefaultNames.optional() }),
      output: z.object({
        lists: Lists,
        names: z.record(z.string(), z.string()),
        revision: z.string(),
        stored: z.boolean(),
        unreadable: z.boolean().optional(),
        connections: z.record(z.string(), z.array(z.object({ label: z.string(), kind: ConnectionKind }))),
        detector: Trial,
        found: z.record(z.string(), z.object({ code: Fallback.shape.code, reason: z.string(), at: z.number() })),
        voices: z.object({
          directory: z.string(),
          reveal: z.string(),
          problem: z.string().optional(),
          model: z.boolean(),
          problems: z.record(z.string(), z.object({ code: VoiceProblem, value: z.string().optional() })),
        }),
        problem: z.string().optional(),
        recent: z.array(z.string()).optional(),
      }),
    },
    addVoice: {
      input: z.object({ file: z.string(), words: z.string() }),
      output: z.object({
        added: z.string().optional(),
        refused: z.enum(["unreadable", "notWav", "length", "emptyText", "name", "taken", "failed"]).optional(),
        value: z.string().optional(),
      }),
    },
    adopt: {
      input: z.object({ dryRun: z.boolean().optional() }),
      output: z.object({
        directory: z.string(),
        adopted: z.array(z.string()),
        skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
        before: z.array(SpeechEntry),
        after: z.array(SpeechEntry),
        backup: z.string().optional(),
      }),
    },
    save: {
      input: z.object({
        lists: z.unknown().optional(),
        revision: z.string().optional(),
        reset: z.boolean().optional(),
      }),
      output: z.object({
        saved: z.boolean(),
        reason: z.string().optional(),
        conflict: z.boolean().optional(),
        revision: z.string().optional(),
      }),
    },
    states: {
      input: none,
      output: z.object({
        states: z.record(
          z.string(),
          z.object({ ready: z.boolean(), reason: z.string().optional(), lack: Lack.optional() }),
        ),
      }),
    },
    voice: {
      input: z.object({ voice: z.string() }),
      output: z.object({ saved: z.boolean(), reason: z.string().optional() }),
    },
    mine: {
      input: z.object({
        action: z.enum(["state", "start", "finish", "check", "cancel", "remove", "on", "off"]),
      }),
      output: z.object({
        enrolled: z.boolean(),
        on: z.boolean(),
        chinese: z.boolean(),
        match: z.enum(["yes", "no", "short"]).optional(),
        url: z.string().optional(),
        token: z.string().optional(),
        reason: z.string().optional(),
        busy: z.boolean(),
        reading: z.boolean(),
        download: z.number().optional(),
        failure: z.enum(["stalled", "download"]).optional(),
      }),
    },
    model: {
      input: z.object({
        action: z.enum(["state", "download", "cancel", "choose", "reset", "from", "to"]),
        folder: z.string().optional(),
        endpoint: z.string().optional(),
        replace: z.boolean().optional(),
      }),
      output: z.object({
        supported: z.boolean(),
        ready: z.boolean(),
        source: z.enum(["chosen", "option", "entry", "downloaded", "cache"]).optional(),
        path: z.string().optional(),
        environment: z.boolean(),
        uv: z.boolean(),
        bytes: z.number(),
        work: z
          .object({
            step: z.enum(["env", "model"]),
            percent: z.number().optional(),
            source: z.string().optional(),
            folder: z.string().optional(),
          })
          .optional(),
        failure: z
          .object({
            code: z.enum(["stalled", "download", "differs", "disk", "env", "noUv", "folder"]),
            detail: z.string().optional(),
            source: z.string().optional(),
          })
          .optional(),
        chosen: z.boolean(),
        chosenTrained: z.boolean(),
        system: z.boolean(),
        custom: z.object({ path: z.string(), speakers: z.array(z.string()) }).optional(),
        from: z.object({ address: z.string(), by: z.enum(["page", "option", "env", "default"]) }),
        to: z.object({ folder: z.string(), by: z.enum(["page", "env", "default"]) }),
        facts: z.record(
          z.string(),
          z.object({
            precision: z.string().optional(),
            bytes: z.number().optional(),
            family: z.literal("drama3").optional(),
          }),
        ),
        replaces: z
          .object({
            folder: z.string(),
            kind: z.enum(["base", "custom"]),
            old: z.string(),
            speakers: z.array(z.string()),
          })
          .optional(),
        refused: z.object({ code: modelRefuse, path: z.string() }).optional(),
        begun: z.boolean(),
        problem: z.object({ code: modelProblem, path: z.string() }).optional(),
      }),
    },
    test: { input: z.object({ entry: tested }), output: Trial },
    play: { input: z.object({ entry: SpeechEntry }), output: Trial },
    settings: {
      input: CallSettings.partial().extend({ callID: z.string() }),
      output: z.object({ applied: z.boolean() }),
    },
    replay: {
      input: z.object({ callID: z.string(), sessionID: z.string(), messageID: z.string() }),
      output: started,
    },
    passages: {
      // With `copied`, the text of the session's answers, for the app to find what was copied in.
      input: z.object({ sessionID: id, messageID: id.optional(), copied: z.boolean().optional() }),
      output: z.object({
        turn: z.string().optional(),
        revision: z.string().optional(),
        passages: z.array(
          z.object({ sections: z.array(place.pick({ at: true }).extend({ title: z.string(), to: z.number() })) }),
        ),
        holding: z.array(z.number()),
        next: place.optional(),
        answers: z
          .array(
            z.object({
              turn: z.string(),
              revision: z.string(),
              units: z.array(place.extend({ message: z.string(), source: z.string() })),
            }),
          )
          .optional(),
      }),
    },
    read: {
      input: z.object({
        callID: z.string().optional(),
        sessionID: id,
        messageID: id,
        readID: id,
        from: place.optional(),
        to: place.optional(),
        revision: z.string().max(64).optional(),
        speed: speed.optional(),
        engine: z.string().optional(),
      }),
      output: z.object({ ...readAnswer, readID: z.string().optional(), code: readCode.optional() }),
    },
    preview: {
      input: z.object({
        callID: z.string().optional(),
        voice: z.string(),
        text: z.string(),
        readID: z.string(),
        speed: speed.optional(),
      }),
      output: z.object({ ...readAnswer, code: previewCode.optional() }),
    },
    unread: {
      input: z.object({ callID: z.string().optional(), readID: z.string().optional() }),
      output: none,
    },
    // Pauses a reading or goes on with it, or moves to another of its sections.
    control: {
      input: z.object({
        callID: z.string().optional(),
        readID: id,
        action: z.enum(["toggle", "previous", "next"]),
        // With no call on: the ID it is read by from here, and how.
        next: id.optional(),
        speed: speed.optional(),
        engine: z.string().optional(),
      }),
      // `ended`: there is nothing further to read.
      output: z.object({ ...readAnswer, code: readCode.optional(), ended: z.boolean().optional() }),
    },
    screen: {
      input: z.object({
        callID: z.string(),
        sessionID: z.string().optional(),
        remote: z.boolean().optional(),
        page: NewPage.optional(),
        from: z.string().optional(),
        followUp: FollowUp.optional(),
      }),
      output: known,
    },
    hold: {
      input: z.object({
        callID: z.string(),
        open: z.boolean(),
        tap: z.boolean().optional(),
        stops: z.boolean().optional(),
      }),
      output: known,
    },
    mute: {
      input: z.object({ callID: z.string(), muted: z.boolean() }),
      output: known,
    },
    draft: {
      input: z.object({
        callID: z.string(),
        action: z.enum(["send", "discard", "keep"]),
        id: z.string(),
      }),
      output: z.object({ done: z.boolean() }),
    },
    meetings: { input: none, output: z.object({ meetings: z.array(MeetingState) }) },
    meetingHex: { input: none, output: HexMeeting },
    meetingSheet: { input: z.object({ sessionID: z.string() }), output: MeetingSheet },
    meetingStart: {
      input: z.object({ sessionID: z.string(), words: MeetingWords.optional() }),
      output: MeetingState,
      errors: { refused: z.object({ why: MeetingRefusal }) },
    },
    meetingEnd: {
      input: z.object({ sessionID: z.string(), minutes: z.boolean() }),
      output: known,
    },
    meetingCue: {
      input: z.object({ sessionID: z.string() }),
      output: z.object({ cue: Cue.optional() }),
    },
    meetingRetry: { input: z.object({ sessionID: z.string() }), output: none },
    meetingRecord: {
      input: z.object({ sessionID: z.string() }),
      output: none,
      errors: { refused: z.object({ why: MeetingRefusal }) },
    },
  },
  events: {
    state: {
      schema: z.object({
        callID: z.string(),
        state: z.enum(["closed", "error", "reading"]),
        message: z.string().optional(),
        code: z.string().optional(),
        detail: z.string().optional(),
      }),
    },
    transcript: {
      schema: z.object({
        callID: z.string(),
        role: z.enum(["user", "assistant"]),
        text: z.string(),
        final: z.boolean(),
      }),
    },
    task: {
      schema: z.object({
        callID: z.string(),
        taskID: z.string(),
        text: z.string(),
        status: TaskStatus,
        detail: z.string().optional(),
      }),
    },
    activity: {
      schema: z.object({
        callID: z.string(),
        busy: z.boolean(),
        label: z.string().optional(),
      }),
    },
    meeting: { schema: MeetingState },
    notice: {
      schema: z.object({
        callID: z.string(),
        message: z.string(),
        code: z.string().optional(),
      }),
    },
    link: {
      schema: z.object({
        callID: z.string(),
        state: z.enum(["reconnecting", "restored"]),
        detail: z.string().optional(),
        engine: EngineSide.optional(),
        switched: z.boolean().optional(),
        voice: z.string().optional(),
        missed: z.boolean().optional(),
      }),
    },
    draft: {
      schema: z.object({
        callID: z.string(),
        id: z.string(),
        state: DraftState,
        text: z.string(),
        sessionID: z.string().optional(),
        reason: DropReason.optional(),
        detail: z.string().optional(),
        until: z.number().optional(),
      }),
    },
    using: {
      schema: Using.extend({
        callID: z.string(),
        fallback: Fallback.optional(),
        moved: z.boolean().optional(),
      }),
    },
    opened: {
      schema: z.object({ callID: z.string(), sessionID: z.string(), page: z.string() }),
    },
    replaying: {
      schema: z.object({ callID: z.string(), messageID: z.string().optional() }),
    },
    // The reading of a call that can be controlled; with no `readID` there is none.
    controls: {
      schema: z.object({ callID: z.string(), readID: z.string().optional(), paused: z.boolean().optional() }),
    },
    reading: {
      schema: z.object({
        readID: z.string(),
        state: z.enum(["playing", "standIn", "done", "stopped", "failed"]),
        message: z.string().optional(),
        code: z.enum(["grokDown", "grokDownSystem"]).optional(),
      }),
    },
    control: {
      schema: z.object({ callID: z.string(), action: z.enum(["mute"]) }),
    },
  },
} satisfies Rpc.PortableDefinition

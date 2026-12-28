import type { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"

import {
  ConnectionKind,
  Lack,
  DefaultNames,
  EngineEntry,
  Lists,
  RecognitionEntry,
  SpeechEntry,
  VoiceProblem,
} from "./entries"
import { Cue, HexMeeting, MeetingRefusal, MeetingSheet, MeetingState, MeetingWords } from "./meeting"

/** Type-only stand-in for Rpc.define, so the terminal bundle does not pull in the schema runtime. */
function define<const D extends Rpc.PortableDefinition>(definition: D): D {
  return definition
}

export const Role = z.enum(["user", "assistant"])

/** "error" ends the call with a failure; "closed" ends it normally. */
/** `reading`: hung up, and the passage that was being read is still being read. */
export const CallState = z.enum(["closed", "error", "reading"])
export type CallState = z.infer<typeof CallState>

export const TaskStatus = z.enum(["queued", "running", "done", "failed", "cancelled"])
export type TaskStatus = z.infer<typeof TaskStatus>

/**
 * How a call works. In "direct" the user's words go to the session on screen and its answers
 * are read back, with nothing in between; in "conversation" Grok talks with the user and
 * passes requests on.
 */
export const Mode = z.enum(["direct", "conversation"])
export type Mode = z.infer<typeof Mode>

/** Where the message the user is making stands. */
export const DraftState = z.enum(["speaking", "holding", "muted", "parked", "sent", "dropped"])
export type DraftState = z.infer<typeof DraftState>

/** Why words did not become a message. */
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

/**
 * A new session's page: a composer with no session yet. What the user says on it makes the
 * session, with the folder, agent and model chosen there.
 */
export const NewPage = z.object({
  /** The interface's name for the page. */
  id: z.string(),
  directory: z.string(),
  agent: z.string().optional(),
  model: z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() }).optional(),
})
export type NewPage = z.infer<typeof NewPage>

/** How the user wants a call to go, besides the voice. */
export const CallSettings = z.object({
  speed: z.number().min(0.7).max(1.5),
  /** "auto", or a BCP-47 code the transcription is told to expect. */
  language: z.string().regex(/^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,8})*)$/),
  /** Send a tidied version of the user's words below the words themselves. */
  polish: z.boolean(),
  /** Direct mode: seconds a message is held for more. Unsaid, the `hold` option decides. */
  hold: z.number().min(0.5).max(3).optional(),
  /** The helper raises the microphone, which the levels for what counts as sound go with. */
  autoGain: z.boolean().optional(),
})
export type CallSettings = z.infer<typeof CallSettings>

/** Who listens and speaks on a call. */
export const Engine = z.enum(["cloud", "local"])
export type Engine = z.infer<typeof Engine>

export const ListName = z.enum(["engines", "recognition", "speech"])

/**
 * One entry of a list stood in for another. `code` is why, by name: no quota or account left
 * ("quota"), the service cannot serve now ("unreachable"), no key connected ("keyless"), or anything else ("failed").
 */
export const Fallback = z.object({
  list: ListName,
  /** "notLoaded": the voice chosen did not load, so the one before it reads on. */
  code: z.enum(["quota", "unreachable", "keyless", "failed", "notLoaded"]),
  from: z.string(),
  to: z.string(),
  reason: z.string(),
})
export type Fallback = z.infer<typeof Fallback>
/** What is listening and speaking, by the names of the entries. */
export const Using = z.object({
  engine: z.string(),
  voice: z.string(),
  /** The voice that was chosen, while its model is loaded, and the id of its entry. */
  loading: z.string().optional(),
  loadingID: z.string().optional(),
  /** The engine the user changed to during the call, while it is being reached. */
  switching: z.string().optional(),
  /** The local engine listens with Grok: what is said is sent to xAI. */
  toXai: z.boolean().optional(),
})
export type Using = z.infer<typeof Using>

/** What a trial of an entry found: ready, or why not, and how long it took. */
export const Trial = z.object({
  ready: z.boolean(),
  reason: z.string().optional(),
  ms: z.number(),
  /** Of a speaker: how long its first sound took. */
  firstSound: z.number().optional(),
})
export type Trial = z.infer<typeof Trial>

/**
 * Contract between the terminal plugin (audio, UI) and the server plugin
 * (the Grok connection and key, OpenCode session bridge).
 */
export const SaySo = define({
  id: "sayso",
  methods: {
    start: {
      input: z.object({
        /** Left out on a new session's page, where only a direct call can start. */
        sessionID: z.string().optional(),
        page: NewPage.optional(),
        voice: z.string().optional(),
        /** Forget earlier calls for this session. */
        fresh: z.boolean().optional(),
        /** By default speed 1, language "auto", no polishing. */
        settings: CallSettings.optional(),
        names: DefaultNames.optional(),
        /** The id of the one engine to use for this call, in place of the list's order. */
        engine: z.string().optional(),
      }),
      output: z.object({
        callID: z.string(),
        /** The loopback audio relay the helper connects to, with its one-time token. */
        url: z.string(),
        token: z.string(),
        model: z.string(),
        voice: z.string(),
        mode: Mode,
        engine: Engine,
        /** An engine before the one in use could not take the call. */
        switched: z.boolean().optional(),
        using: Using,
        fallbacks: z.array(Fallback),
        /** 1 for the first call in this session. */
        call: z.number(),
        /** The last lines of the previous call, for context in the UI. */
        previous: z.array(z.object({ role: Role, text: z.string() })),
        /** Things to tell the user, e.g. a voice that is not available. */
        notices: z.array(z.string()).optional(),
        /** More of them by name, for the interface to say in its own words. */
        codes: z.array(z.string()).optional(),
        /** A call in another window was ended to make room for this one. */
        moved: z.boolean().optional(),
      }),
      errors: {
        not_signed_in: z.object({ reason: z.string() }),
        rejected: z.object({}),
        /** The local engine could not be had; interfaces say so in their own words. */
        unavailable: z.object({
          quota: z.boolean().optional(),
          unreachable: z.boolean().optional(),
          /** Nothing of the local engine can listen: what to set up, and whether Grok has no key either. */
          lack: Lack.optional(),
          keyless: z.boolean().optional(),
          until: z.number().optional(),
        }),
      },
    },
    stop: {
      /** `finish`: the user hangs up, and a passage being read is read to its end. */
      input: z.object({ callID: z.string(), finish: z.boolean().optional() }),
      output: z.object({ stopped: z.boolean(), reading: z.boolean().optional() }),
    },
    status: {
      /** `names`: what entries without a name of their own are called in the asking interface. */
      input: z.object({ names: DefaultNames.optional() }),
      output: z.object({
        signedIn: z.boolean(),
        callID: z.string().optional(),
        sessionID: z.string().optional(),
        /**
         * The audio helper built with this plugin, for an interface that cannot look for it
         * itself. The interface starts it; the server never does.
         */
        helper: z.string().optional(),
        /** Direct mode: whose model would polish a message; null when there is none for it. */
        polish: z.enum(["Claude", "Grok"]).nullable().optional(),
        /** Why there is no helper to start. */
        helperMissing: z.string().optional(),
        /** The engines in their order and what else the call's settings show. */
        setup: z.object({
          engines: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              kind: z.enum(["grok", "local"]),
              enabled: z.boolean(),
              /** It has what a call needs: a key, or a local engine that is set up. */
              ready: z.boolean().optional(),
            }),
          ),
          /** The voice of the first cloud engine. */
          voice: z.string(),
          /** The first speaker of the local engine. */
          localVoice: z.string().optional(),
          /** Direct mode: whether the local engine is set up. `reason` says why it is not. */
          local: z.object({ ready: z.boolean(), reason: z.string().optional() }).optional(),
          /** What is wrong with the plugin options or the stored lists. */
          problem: z.string().optional(),
        }),
      }),
    },
    /** The three lists as they are in effect, with what an editor of them needs. */
    lists: {
      input: z.object({ names: DefaultNames.optional() }),
      output: z.object({
        /** As written: a name or a switch that was not given is not filled in. */
        lists: Lists,
        /** The name of each entry, by "list:id". */
        names: z.record(z.string(), z.string()),
        /** They are the plugin's own, no longer what the plugin options say. */
        revision: z.string(),
        stored: z.boolean(),
        /** There are stored lists that cannot be read: `lists` are the plugin options. */
        unreadable: z.boolean().optional(),
        /** Each integration's connections, the active one first. Never a key. */
        connections: z.record(z.string(), z.array(z.object({ label: z.string(), kind: ConnectionKind }))),
        detector: Trial,
        /** What was last found wrong with an entry, by "list:id", and when. */
        found: z.record(z.string(), Fallback.pick({ code: true, reason: true }).extend({ at: z.number() })),
        voices: z.object({
          /** The folder of voices, and what to show in the file manager to open it. */
          directory: z.string(),
          reveal: z.string(),
          /** Why the folder cannot be used. */
          problem: z.string().optional(),
          /** A Qwen model is set for its voices. */
          model: z.boolean(),
          /** Why a voice of it cannot be spoken, by "speech:id". */
          problems: z.record(z.string(), z.object({ code: VoiceProblem, value: z.string().optional() })),
        }),
        problem: z.string().optional(),
        /** The voices chosen before, the latest first. */
        recent: z.array(z.string()).optional(),
      }),
    },
    /** Copies a WAV recording and the words said in it into the voices folder, both or neither. */
    addVoice: {
      input: z.object({ file: z.string(), words: z.string() }),
      output: z.object({
        /** The name of the voice. */
        added: z.string().optional(),
        refused: z.enum(["unreadable", "notWav", "length", "emptyText", "name", "taken", "failed"]).optional(),
        value: z.string().optional(),
      }),
    },
    /** Copies the recordings of the qwen entries into the voices folder, and lists them from there. */
    adopt: {
      /** `dryRun`: only says what would be done. */
      input: z.object({ dryRun: z.boolean().optional() }),
      output: z.object({
        directory: z.string(),
        adopted: z.array(z.string()),
        skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
        /** The speech list as it was and as it is, or would be. */
        before: z.array(SpeechEntry),
        after: z.array(SpeechEntry),
        /** Where the lists as they were are kept. */
        backup: z.string().optional(),
      }),
    },
    /** Stores the lists, or drops them for the plugin options. They apply from the next call. */
    save: {
      input: z.object({
        lists: z.unknown().optional(),
        /** Which lists these were made from: from others than the ones there are, nothing is stored. */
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
    /** What can be told of each entry, by "list:id", without a paid call or a sound. */
    states: {
      input: z.object({}),
      output: z.object({
        states: z.record(
          z.string(),
          z.object({ ready: z.boolean(), reason: z.string().optional(), lack: Lack.optional() }),
        ),
      }),
    },
    /** The voice of the first cloud engine that is on. */
    voice: {
      input: z.object({ voice: z.string() }),
      /** `reason`: why it was not stored, where that is for the user to know. */
      output: z.object({ saved: z.boolean(), reason: z.string().optional() }),
    },
    /**
     * "Only my voice". `start` takes a reading: the helper connects to what is returned, and
     * `finish` keeps the voice of it, as numbers and no sound, on this computer.
     */
    mine: {
      input: z.object({ action: z.enum(["state", "start", "finish", "check", "cancel", "remove", "on", "off"]) }),
      output: z.object({
        enrolled: z.boolean(),
        /** A voice is read in and switched on. */
        on: z.boolean(),
        /** Chinese is among the system's languages, which decides what there is to read. */
        chinese: z.boolean(),
        /** What the sentence said to try the voice was taken for. */
        match: z.enum(["yes", "no", "short"]).optional(),
        url: z.string().optional(),
        token: z.string().optional(),
        reason: z.string().optional(),
        /** A call is on, in some project: nothing can be read in. */
        busy: z.boolean(),
        /** This project's reading is still held: its relay is up. */
        reading: z.boolean(),
        /** How far the speaker model's download is, in percent, while there is one. */
        download: z.number().optional(),
        /** Why the last download ended without the model. */
        failure: z.enum(["stalled", "download"]).optional(),
      }),
    },
    /**
     * The speech model that reads aloud on this computer, and what runs it. `download` makes
     * what is missing; `choose` takes a folder in place of the default, or a trained model.
     */
    model: {
      input: z.object({
        /** `from` and `to` pick where the default model is fetched from and into; `to` alone is its own folder. */
        action: z.enum(["state", "download", "cancel", "choose", "reset", "from", "to"]),
        folder: z.string().optional(),
        endpoint: z.string().optional(),
        /** The folder picked may take the place of the model that is there. */
        replace: z.boolean().optional(),
      }),
      output: z.object({
        supported: z.boolean(),
        /** The model the recordings are read with is there. */
        ready: z.boolean(),
        source: z.enum(["chosen", "option", "entry", "downloaded", "cache"]).optional(),
        path: z.string().optional(),
        /** The environment that runs a model is there. */
        environment: z.boolean(),
        uv: z.boolean(),
        /** How much the default model is to fetch. */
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
        /** A folder was chosen on the page, and among those one of a trained model. */
        chosen: z.boolean(),
        chosenTrained: z.boolean(),
        /** The system has a voice of its own to read with. */
        system: z.boolean(),
        custom: z.object({ path: z.string(), speakers: z.array(z.string()) }).optional(),
        from: z.object({ address: z.string(), by: z.enum(["page", "option", "env", "default"]) }),
        to: z.object({ folder: z.string(), by: z.enum(["page", "env", "default"]) }),
        /** By the folder of each model that is here. */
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
        /** Why the folder just picked was not taken. */
        refused: z
          .object({
            code: z.enum([
              "notFolder",
              "noConfig",
              "notQwen",
              "voiceDesign",
              "noSpeakers",
              "incomplete",
              "notBase",
              "several",
            ]),
            path: z.string(),
          })
          .optional(),
        /** A download into that folder was begun and not finished. */
        begun: z.boolean(),
        problem: z
          .object({
            code: z.enum(["notFolder", "noConfig", "notQwen", "voiceDesign", "noSpeakers", "incomplete", "notBase"]),
            path: z.string(),
          })
          .optional(),
      }),
    },
    /** Asks an entry, as it is written here, whether it can be used. It makes no sound. */
    test: {
      input: z.object({
        entry: z.union([
          z.object({ list: z.literal("engines"), value: EngineEntry }),
          z.object({ list: z.literal("recognition"), value: RecognitionEntry }),
          z.object({ list: z.literal("speech"), value: SpeechEntry }),
        ]),
      }),
      output: Trial,
    },
    /** Speaks a short sentence with a speech entry, on this computer's speaker. */
    play: {
      input: z.object({ entry: SpeechEntry }),
      output: Trial,
    },
    /** Changes a running call's settings, without starting it again. */
    settings: {
      input: CallSettings.partial().extend({ callID: z.string() }),
      /** False when part of the change is not in effect on this call. */
      output: z.object({ applied: z.boolean() }),
    },
    /**
     * Direct mode: read the passage of an answer again, at once. The server takes it from the
     * session itself. Not started when there is no such passage to be had.
     */
    replay: {
      input: z.object({ callID: z.string(), sessionID: z.string(), messageID: z.string() }),
      output: z.object({ started: z.boolean() }),
    },
    /**
     * Reads all of an answer that a voice can say. With a direct call, in its voice and in turn.
     * With none, by the speech list alone: the helper takes the link that is returned.
     */
    read: {
      input: z.object({
        callID: z.string().optional(),
        sessionID: z.string(),
        messageID: z.string(),
        /** Names this reading, for the stop and for what is said of it. */
        readID: z.string(),
        /** With no call on; a call has its own. */
        speed: CallSettings.shape.speed.optional(),
        /** With no call on: the engine a call would be on, by the id of its entry. */
        engine: z.string().optional(),
      }),
      output: z.object({
        started: z.boolean(),
        reason: z.string().optional(),
        /** The reason by name, for an interface that says it in its own language. */
        code: z.enum(["readUnavailable", "inMeeting"]).optional(),
        readID: z.string().optional(),
        url: z.string().optional(),
        token: z.string().optional(),
      }),
    },
    /**
     * Says one sentence in a voice without choosing it. How it goes is told by "reading". In a
     * direct call on this computer's voice it is said in turn there; else the helper takes the
     * link that is returned.
     */
    preview: {
      input: z.object({
        callID: z.string().optional(),
        /** The id of the voice's entry. */
        voice: z.string(),
        text: z.string(),
        readID: z.string(),
        speed: CallSettings.shape.speed.optional(),
      }),
      output: z.object({
        started: z.boolean(),
        reason: z.string().optional(),
        /** "inCall": a call is on whose connection cannot say it. "inMeeting": nothing is read aloud then. */
        code: z.enum(["inCall", "readUnavailable", "inMeeting"]).optional(),
        url: z.string().optional(),
        token: z.string().optional(),
      }),
    },
    unread: {
      /** Without a `readID`, whatever is being read or looked for stops. */
      input: z.object({ callID: z.string().optional(), readID: z.string().optional() }),
      output: z.object({}),
    },
    /** Heartbeat from the window that owns the call; calls whose window goes quiet are ended. */
    alive: {
      input: z.object({ callID: z.string() }),
      output: z.object({ active: z.boolean() }),
    },
    say: {
      input: z.object({ callID: z.string(), text: z.string() }),
      output: z.object({ sent: z.boolean() }),
    },
    /**
     * Direct mode: what the interface that owns the call has on screen now. What the user says
     * goes to the session that was on screen when they began to say it.
     */
    screen: {
      input: z.object({
        callID: z.string(),
        sessionID: z.string().optional(),
        /** The session is on another server, which the call cannot reach. */
        remote: z.boolean().optional(),
        page: NewPage.optional(),
        /** The id of a new session's page that was typed on and sent, and is this session now. */
        from: z.string().optional(),
      }),
      output: z.object({ known: z.boolean() }),
    },
    /**
     * Direct mode: the microphone key is held open, or has been let go. While it is held no
     * pause ends a message.
     */
    hold: {
      /** `tap`: the key was only tapped, so letting go sends nothing. `stops`: the press is a hold. */
      input: z.object({
        callID: z.string(),
        open: z.boolean(),
        tap: z.boolean().optional(),
        stops: z.boolean().optional(),
      }),
      output: z.object({ known: z.boolean() }),
    },
    /** Direct mode: the microphone was muted or unmuted. Muted, no message goes on its own. */
    mute: {
      input: z.object({ callID: z.string(), muted: z.boolean() }),
      output: z.object({ known: z.boolean() }),
    },
    /** Direct mode: send the message that is waiting now, or drop it, or send one left out. */
    draft: {
      /**
       * `id` names the message that was meant: once it has gone, nothing is done. `keep` sends the
       * words of `id`, which were left out as someone else's.
       */
      input: z.object({ callID: z.string(), action: z.enum(["send", "discard", "keep"]), id: z.string() }),
      output: z.object({ done: z.boolean() }),
    },
    /** Meeting mode. What is under way here, also what a crash or a restart left unfinished. */
    meetings: {
      input: z.object({}),
      output: z.object({ meetings: z.array(MeetingState) }),
    },
    /** What Hex is recording. It starts nothing, Hex included. */
    meetingHex: {
      input: z.object({}),
      output: HexMeeting,
    },
    meetingSheet: {
      input: z.object({ sessionID: z.string() }),
      output: MeetingSheet,
    },
    meetingStart: {
      input: z.object({
        sessionID: z.string(),
        words: MeetingWords.optional(),
      }),
      output: MeetingState,
      errors: { refused: z.object({ why: MeetingRefusal }) },
    },
    /** `minutes: false` only gives the tools back. */
    meetingEnd: {
      input: z.object({ sessionID: z.string(), minutes: z.boolean() }),
      output: z.object({ known: z.boolean() }),
    },
    meetingCue: {
      input: z.object({ sessionID: z.string() }),
      output: z.object({ cue: Cue.optional() }),
    },
    /** Cues again after the model failed, was changed, or a long quiet, on the meeting's model. */
    meetingRetry: {
      input: z.object({ sessionID: z.string() }),
      output: z.object({}),
    },
    /** Records again after Hex stopped. */
    meetingRecord: {
      input: z.object({ sessionID: z.string() }),
      output: z.object({}),
      errors: { refused: z.object({ why: MeetingRefusal }) },
    },
  },
  events: {
    meeting: {
      schema: MeetingState,
    },
    state: {
      schema: z.object({
        callID: z.string(),
        state: CallState,
        /** Why, in English. */
        message: z.string().optional(),
        /** The same reason by name, for an interface that says it in its own language. */
        code: z.string().optional(),
        /** What the named reason is about, e.g. what the connection reported. */
        detail: z.string().optional(),
      }),
    },
    notice: {
      /** `code` names the message, for an interface that says it in its own language. */
      schema: z.object({ callID: z.string(), message: z.string(), code: z.string().optional() }),
    },
    /**
     * The connection to Grok dropped and is being made again, or is back. The call goes on:
     * same call ID, same audio link. `detail` is what the connection reported when it dropped.
     */
    link: {
      schema: z.object({
        callID: z.string(),
        state: z.enum(["reconnecting", "restored"]),
        detail: z.string().optional(),
        /** With "restored": the local voice has taken the call over from Grok. */
        engine: Engine.optional(),
        switched: z.boolean().optional(),
        /** With "restored" and `engine`: the voice that reads from now on. */
        voice: z.string().optional(),
        /** Words were lost with the connection that went: the user is to say them again. */
        missed: z.boolean().optional(),
      }),
    },
    transcript: {
      schema: z.object({
        callID: z.string(),
        role: Role,
        /** The whole turn so far. An empty final turn was never heard and is removed. */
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
    /**
     * Direct mode: the message the user is making. It is "speaking" while they talk, "holding"
     * once they stop until it goes at `until`, "parked" while no session is on screen, and
     * ends as "sent" or "dropped".
     */
    draft: {
      schema: z.object({
        callID: z.string(),
        /** Names one message: what is said of another does not concern it. */
        id: z.string(),
        state: DraftState,
        /** Their words so far. */
        text: z.string(),
        sessionID: z.string().optional(),
        reason: DropReason.optional(),
        detail: z.string().optional(),
        until: z.number().optional(),
      }),
    },
    /** What listens and speaks has changed, and why. */
    using: {
      /** `moved`: the call went over to another engine as the user chose it. */
      schema: Using.extend({ callID: z.string(), fallback: Fallback.optional(), moved: z.boolean().optional() }),
    },
    /** Direct mode: a session was made for what was said on a new session's page. */
    opened: {
      schema: z.object({ callID: z.string(), sessionID: z.string(), page: z.string() }),
    },
    /** Direct mode: the answer that is being read again, or that none is. */
    replaying: {
      schema: z.object({ callID: z.string(), messageID: z.string().optional() }),
    },
    /** How a reading with no call on ended. */
    reading: {
      schema: z.object({
        readID: z.string(),
        state: z.enum(["playing", "standIn", "done", "stopped", "failed"]),
        message: z.string().optional(),
        code: z.enum(["grokDown", "grokDownSystem"]).optional(),
      }),
    },
    /** Direct mode: something the user asked of the interface by voice. */
    control: {
      schema: z.object({ callID: z.string(), action: z.enum(["mute"]) }),
    },
    activity: {
      schema: z.object({
        callID: z.string(),
        scope: z.enum(["voice", "main"]),
        busy: z.boolean(),
        label: z.string().optional(),
      }),
    },
  },
})

import { existsSync } from "node:fs"

import { Plugin } from "@opencode/plugin"

import { otherSource } from "../../gui/sources"
import { Lists, chosen, filled, type Engine, type Filed, type SpeechEntry, choose as switchTo } from "../shared/entries"
import type { MeetingRefusal } from "../shared/meeting"
import { SaySo, type Fallback } from "../shared/rpc"
import { findHelper } from "../tui/helper"
import { connectionList, resolveAuth } from "./auth"
import { Bridge, HeldVoice } from "./bridge"
import { background, historyFrom, quote, type HistoryEntry } from "./context"
import { silero } from "./detector"
import { SENTENCE, type Screen } from "./direct"
import { DIRECT_INSTRUCTIONS, openDirect, type Emit } from "./directcall"
import { callOn, callsIn, Ears, stopReadings } from "./ears"
import { ELEVENLABS, addIntegration } from "./elevenlabs"
import { gated } from "./gate"
import { grokSpeaker } from "./grok-speech"
import { expand } from "./handoff"
import { hearingLack, localConfig, notSetUp, speakerAmong, type VoiceState } from "./kinds"
import { LIMITS } from "./limits"
import { Line, heardOfLeft, type Left } from "./line"
import { SECRET_INTEGRATION, loadLists, resetLists, saveLists } from "./lists"
import { connectLocal, Deaf } from "./local"
import { CallLog, securePastLogs, stateDirectory } from "./log"
import { Refused, meetingOn, meetings } from "./meeting"
import { factsOf, locate, models, sizeOf, type ModelProblem, sourceOf } from "./model"
import { readOptions } from "./options"
import { PHRASES_HEARD } from "./phrases"
import { UNAVAILABLE, familyOf, findModel, polisher } from "./polish"
import { kept } from "./preview"
import { loadPrompt } from "./prompt"
import { readable } from "./prose"
import { Reader } from "./reader"
import {
  ConnectError,
  DEFAULT_BASE_URL,
  DEFAULT_FALLBACK_VOICE,
  DEFAULT_MODEL,
  DEFAULT_VOICE,
  connectGrok,
  realtimeURL,
  redact,
  type Upstream,
} from "./realtime"
import { startRelay } from "./relay"
import { passageOf, readingOf } from "./replay"
import { systemChinese } from "./system"
import { systemSpeaker } from "./system-voice"
import { SESSION_TOOLS, runTool, voiceToolActs, voiceToolConfirms, voiceToolLabel, voiceToolReports } from "./tools"
import { detectorState, playEntry, statesOf, testEntry } from "./trial"
import { Tuning } from "./tuning"
import { levels, Unheard } from "./unheard"
import {
  adoptVoices,
  backupLists,
  addRecording,
  chosenModels,
  expand as fromHome,
  recentVoices,
  rememberVoices,
  localModels,
  saveModels,
  downloadSettings,
  saveDownload,
} from "./voices"

const UNJUDGED = "Whose voice it is cannot be told, so everything is let through"
/** Why a call is on the local voice, by why the engine before it did not take it. */
const LOCAL_FOR: Partial<Record<Fallback["code"], { message: string; code: string }>> = {
  quota: { message: "Grok's quota is used up, so this call uses the local voice.", code: "localQuota" },
  unreachable: {
    message: "Grok cannot be reached at the moment, so this call uses the local voice.",
    code: "localUnreachable",
  },
  keyless: { message: "Grok has no API key connected, so this call uses the local voice.", code: "localKeyless" },
}
const NO_ENGINE = "No engine is switched on for this call."

type Cloud = Extract<Engine, { kind: "grok" }>

interface Call {
  callID: string
  /** None for a direct call begun on a new session's page. */
  sessionID?: string
  tuning: Tuning
  /** Whether this call can tidy messages; where it should and cannot, the user is told. */
  polishable(): Promise<boolean>
  /** Last heartbeat from the window that owns the call. */
  seenAt: number
  /** `code` names the reason for interfaces that put it in their own words; see END_CODES. */
  end(reason?: string, failed?: boolean, code?: string, detail?: string): void
  /** Conversation mode: a message typed to Grok. */
  say?(text: string): void
  /** Direct mode: what the interface shows, and what the user does to the waiting message by hand. */
  screen?(screen: Screen): void
  act?(action: "send" | "discard" | "keep", id: string): boolean | void
  keyed?(open: boolean, tap?: boolean, stops?: boolean): void
  muted?(muted: boolean): void
  wait?(hold: number): void
  replay?(sessionID: string, messageID: string, pieces: readonly string[]): void
  stopReading?(): void
  /** Hangs up, and reads a passage under way to its end. False where the call is over already. */
  hangUp?(): boolean
  /** False when this call's connection cannot say it. */
  preview?(voice: string, text: string, readID: string): boolean
  stopPreview?(readID?: string): void
  /** The lists were changed while the call is on. */
  update?(lists: Filed): void
}

/** What is waited for no longer than a start has, and given up with it. */
function within<T>(work: Promise<T>, until: number, cancel: AbortSignal) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(Math.max(1, until - Date.now()))])
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) return stop()
    signal.addEventListener("abort", stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

/** A whole number of milliseconds within bounds, or the default. */
function milliseconds(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.min(max, Math.max(min, value)))
    : fallback
}

/**
 * Told to Grok first on a connection that replaces one that dropped. It is said aloud only
 * when the user has something to do about it: they were cut off, or a reply broke off.
 */
function reconnected(dropped: { unanswered: boolean; broken: boolean; hearing: readonly string[] }) {
  const spoken = dropped.unanswered || dropped.broken
  const say = dropped.unanswered
    ? "Tell the user in one short sentence that the line dropped and you are back, and that they may have to repeat what they said last."
    : dropped.broken
      ? "Tell the user in one short sentence that the line dropped for a moment and you are back."
      : "The user missed nothing, so do not mention it."
  const hearing = dropped.hearing.length
    ? ` What had arrived of your last reply is still being played to them, so do not say it again: ${quote(dropped.hearing.join(" "))}.`
    : ""
  return {
    spoken,
    text: `The connection carrying this call dropped for a moment and has been made again. It is the same call, and what was said so far is in your instructions. ${say}${hearing} Whatever you were about to do when it dropped was not done unless a later message says so: do not take it up again until the user asks. A permission request is decided on screen only.`,
  }
}

/** An entry as it was written, with what was found of it in the voices folder. */
function withReference(lists: Filed, value: SpeechEntry) {
  if (value.kind !== "voice" && value.kind !== "speaker") return value
  const same = lists.speech.find((entry) =>
    value.kind === "voice"
      ? entry.kind === "voice" && entry.file === value.file
      : entry.kind === "speaker" && entry.speaker === value.speaker,
  )
  return { ...value, found: same?.found }
}

/** A reason a meeting could not be done, as the interface is told it. */
const refusing = async <T, E>(
  work: () => Promise<T>,
  error: (name: "refused", message: string, data: { why: MeetingRefusal }) => E,
) => {
  try {
    return await work()
  } catch (cause) {
    if (cause instanceof Refused) return error("refused", cause.message, { why: cause.why })
    throw cause
  }
}

/** RPC payloads must be JSON: drop keys whose value is undefined. */
function defined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

export default Plugin.define({
  id: "opencode-sayso",
  async setup(ctx) {
    await addIntegration(ctx)
    const { options, problem } = readOptions(ctx.options)
    const { mode } = options
    await securePastLogs()
    const silence = milliseconds(options.silence, SENTENCE.silence, 200, 5_000)
    const hold = milliseconds(options.hold, SENTENCE.hold, 0, 10_000)
    /** Stops the local voice of a call that is still being set up. */
    let pending: AbortController | undefined
    let active: Call | undefined
    /** Calls still being set up: there is a call from the moment one is asked for. */
    let connecting = 0
    const claimCall = () => {
      connecting++
      return { [Symbol.dispose]: () => void connecting-- }
    }
    const forgetCalls = callsIn(() => connecting > 0 || active !== undefined)
    let attempts = 0
    /** The reading asked for last, and the one that was started: a stop names one of them. */
    let wanted: string | undefined
    let sounding: string | undefined
    /** The preview asked for last, and the one the call was given: apart from the readings. */
    let asked: string | undefined
    let trying: string | undefined
    /** The last change to the lists under way: they are changed one at a time. */
    let writing: Promise<unknown> = Promise.resolve()
    const inTurn = <T>(run: () => Promise<T>) => {
      const next = writing.then(run, run)
      writing = next
      return next
    }
    /** What was last found wrong with an entry, for the settings to show. */
    const found = new Map<string, { code: Fallback["code"]; reason: string; at: number }>()
    const wrong = (list: string, id: string, code: Fallback["code"], reason: string) =>
      found.set(`${list}:${id}`, { code, reason, at: Date.now() })
    // Calls outlive a window that crashes or is killed (the server is shared), so the
    // window sends heartbeats and abandoned calls are ended rather than left running.
    const reaper = setInterval(() => {
      if (active && Date.now() - active.seenAt > LIMITS.orphanAfter)
        active.end("The window that started the call closed", false, "abandoned")
    }, LIMITS.sweepEvery)
    reaper.unref?.()
    // A request from a call is stored as the user's words. What else the coding agent is to
    // know about it rides in the message's metadata and is added here, for the model only.
    const expanding = await ctx.session.hook("context", (input) => expand(input.messages))

    const reader = new Reader((state) => void registration.events.emit("reading", state))
    const ears = new Ears({ directory: stateDirectory() })
    /** "Only my voice" as the settings page is told of it. */
    const mineState = async () => ({
      enrolled: await ears.enrolled(),
      on: ears.on(),
      busy: callOn(),
      reading: ears.holding(),
      chinese: await systemChinese(),
    })
    const meetingLog = options.log === false ? undefined : new CallLog("meeting")
    const sitting = meetings({
      ctx,
      calling: callOn,
      emit: (state) => void registration.events.emit("meeting", state),
      log: (entry) => meetingLog?.write(entry),
    })
    const registration = await ctx.rpc.register(SaySo, {
      status: async (input) => {
        const { lists, problem: unread } = await loadLists(ctx, options, input.names)
        const grok = lists.engines.filter((engine): engine is Cloud => engine.kind === "grok" && engine.enabled)
        const keyed = await Promise.all(grok.map(async (engine) => (await resolveAuth(ctx, engine)).ok))
        const reason = notSetUp(lists)
        let helper: string | undefined
        let helperMissing: string | undefined
        try {
          helper = findHelper()
        } catch (cause) {
          helperMissing = cause instanceof Error ? cause.message : String(cause)
        }
        // Only a direct call has messages to tidy.
        const model = mode === "direct" ? await findModel(ctx, options.polishModel) : undefined
        const first = grok[0]
        return defined({
          polish: mode === "direct" ? (model ? familyOf(model) : null) : undefined,
          // With a local engine on, a start says itself what is lacking.
          signedIn:
            keyed.some(Boolean) || (mode === "direct" && lists.engines.some((e) => e.kind === "local" && e.enabled)),
          setup: defined({
            engines: lists.engines.map(({ id, name, kind, enabled }) => ({
              id,
              name,
              kind,
              enabled,
              ready:
                kind === "local"
                  ? mode === "direct" && !reason
                  : (keyed[grok.findIndex((each) => each.id === id)] ?? false),
            })),
            voice: first?.voice ?? DEFAULT_VOICE,
            localVoice: chosen(lists.speech)?.name,
            local: mode === "direct" ? defined({ ready: !reason, reason }) : undefined,
            problem: problem ?? unread,
          }),
          callID: active?.callID,
          sessionID: active?.sessionID,
          helper,
          helperMissing,
        })
      },

      lists: async (input) => {
        const { lists, written, revision, stored, voices, problem: unread } = await loadLists(ctx, options, input.names)
        const names = Object.fromEntries(
          (["engines", "recognition", "speech"] as const).flatMap((list) =>
            lists[list].map((entry) => [`${list}:${entry.id}`, entry.name]),
          ),
        )
        const named = [...lists.recognition, ...lists.speech].flatMap((entry) => {
          if (entry.kind === "elevenlabs") return [entry.integration ?? ELEVENLABS.integration]
          return entry.kind === "openai" && entry.integration ? [entry.integration] : []
        })
        const integrations = [...new Set(["xai", SECRET_INTEGRATION, ...named])]
        const listed = await Promise.all(integrations.map((id) => connectionList(ctx, id)))
        return defined({
          lists: written,
          revision,
          names,
          stored,
          connections: Object.fromEntries(integrations.map((id, index) => [id, listed[index]])),
          detector: await detectorState(options.detector),
          found: Object.fromEntries(found),
          voices: defined({
            directory: voices.directory,
            reveal: voices.reveal,
            problem: voices.problem,
            model: voices.model !== undefined,
            problems: voices.problems,
          }),
          problem: problem ?? unread,
          recent: await recentVoices(ctx),
          ...(unread ? { unreadable: true } : {}),
        })
      },

      save: (input) =>
        inTurn(async () => {
          // Made from lists that are not the ones any more, it would write over the change.
          const stale = async () => input.revision !== (await loadLists(ctx, options)).revision
          if (input.reset) {
            if (await stale()) return { saved: false, conflict: true }
            await resetLists(ctx)
          } else if (input.lists) {
            const read = Lists.safeParse(input.lists)
            if (!read.success) {
              const wrongs = read.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
              return { saved: false, reason: wrongs.join("; ") }
            }
            const before = await loadLists(ctx, options)
            if (input.revision !== before.revision) return { saved: false, conflict: true }
            await saveLists(ctx, read.data)
            const was = chosen(before.lists.speech)?.id
            const now = chosen(read.data.speech)?.id
            if (now && now !== was) await rememberVoices(ctx, now, was)
          }
          const now = await loadLists(ctx, options)
          active?.update?.(now.lists)
          return { saved: true, revision: now.revision }
        }),

      adopt: ({ dryRun }) =>
        inTurn(async () => {
          const { written, voices } = await loadLists(ctx, options, undefined, { look: dryRun })
          const move = (only: boolean) => adoptVoices(written.speech, voices.directory, voices.model, { dryRun: only })
          let moved = await move(true)
          let backup: string | undefined
          if (!dryRun && moved.adopted.length) {
            backup = await backupLists(voices.directory, written)
            moved = await move(false)
            if (moved.adopted.length) await saveLists(ctx, { ...written, speech: moved.speech })
          }
          const { speech: after, adopted, skipped } = moved
          return defined({ directory: voices.directory, adopted, skipped, before: written.speech, after, backup })
        }),

      voice: (input) =>
        inTurn(async () => {
          const { written, problem: unread } = await loadLists(ctx, options)
          // Saving these would put the plugin options in place of what is stored.
          if (unread) return { saved: false, reason: unread }
          const at = written.engines.findIndex((engine) => engine.kind === "grok" && engine.enabled !== false)
          const engine = written.engines[at]
          if (engine?.kind !== "grok") return { saved: false }
          written.engines[at] = { ...engine, voice: input.voice }
          await saveLists(ctx, written)
          return { saved: true }
        }),

      addVoice: (input) =>
        inTurn(async () => {
          const { voices } = await loadLists(ctx, options)
          const result = await addRecording(voices.directory, input.file, input.words)
          if ("added" in result) active?.update?.((await loadLists(ctx, options)).lists)
          return result
        }),

      model: (input) =>
        inTurn(async () => {
          let refused: { code: ModelProblem | "several"; path: string } | undefined
          let replaces: { folder: string; kind: "base" | "custom"; old: string; speakers: string[] } | undefined
          if (input.action === "choose" && input.folder) {
            const held = await locate(input.folder)
            const { folder } = held
            if ("problem" in held) refused = { code: held.problem, path: folder }
            else {
              const { written } = await loadLists(ctx, options)
              const local = await localModels(ctx, options, written.speech)
              const old = local[held.kind]
              // A model of the same kind is not put out of its place without a word.
              if (old && old.model !== folder && !input.replace) {
                const speakers =
                  held.kind === "custom"
                    ? local.custom!.speakers.filter((speaker) => !held.speakers.includes(speaker))
                    : []
                replaces = { folder, kind: held.kind, old: old.model, speakers }
              } else await saveModels(ctx, { ...(await chosenModels(ctx)), [held.kind]: folder })
            }
          }
          if (input.action === "reset") {
            // One folder is removed; with none named, all that were chosen.
            const left = input.folder
              ? Object.entries(await chosenModels(ctx)).filter(([, held]) => held !== input.folder)
              : []
            await saveModels(ctx, Object.fromEntries(left))
          }
          if ((input.action === "from" || input.action === "to") && !models.work()) {
            const before = await downloadSettings(ctx)
            if (input.action === "to") await saveDownload(ctx, { ...before, folder: input.folder })
            else if (input.endpoint && /^https?:\/\/[^/\s]+/.test(input.endpoint))
              await saveDownload(ctx, { ...before, endpoint: input.endpoint.replace(/\/+$/, "") })
            // What failed was with the place before.
            models.cancel()
          }
          if (input.action === "cancel") models.cancel()
          const read = async () => {
            const { written } = await loadLists(ctx, options)
            const local = await localModels(ctx, options, written.speech)
            return {
              local,
              ready: !!local.base && existsSync(local.base.model),
              environment: local.python ? existsSync(local.python) : models.environment(),
            }
          }
          let now = await read()
          // A call that is on takes the folder chosen as it takes another voice.
          if (input.action === "choose" || input.action === "reset")
            active?.update?.((await loadLists(ctx, options)).lists)
          const picked = await downloadSettings(ctx)
          const from = sourceOf(picked.endpoint, options.modelMirror)
          if (input.action === "download") {
            await models.start({
              endpoint: from.address,
              // A source somebody picked is not changed for them.
              ...(from.by === "default" ? { fallback: otherSource(from.address) } : {}),
              folder: picked.folder,
              // A trained model needs no other: only what runs it.
              model: !now.ready && !(now.local.custom && !now.environment),
              environment: !now.environment,
            })
            now = await read()
          }
          const { local, ready, environment } = now
          const named = (await loadLists(ctx, options)).lists.speech.map((entry) =>
            entry.kind === "voice" || entry.kind === "qwen" ? entry.model : undefined,
          )
          const folders = [local.base?.model, local.custom?.model, ...named].filter((each) => each !== undefined)
          return defined({
            supported: models.supported,
            ready,
            source: local.base?.source,
            path: local.base?.model,
            environment,
            uv: models.hasUv(),
            bytes: sizeOf(models.manifest),
            work: models.work(),
            failure: models.failure(),
            chosen: !!(local.chosen.base || local.chosen.custom),
            chosenTrained: !!local.chosen.custom,
            system: !!systemSpeaker(),
            from,
            to: {
              folder: picked.folder ?? models.folder,
              by: picked.folder
                ? ("page" as const)
                : process.env.XDG_DATA_HOME
                  ? ("env" as const)
                  : ("default" as const),
            },
            begun: models.begun(picked.folder),
            replaces,
            facts: Object.fromEntries(folders.map((folder) => [folder, factsOf(fromHome(folder))])),
            custom: local.custom && { path: local.custom.model, speakers: local.custom.speakers },
            refused,
            problem: local.problem,
          })
        }),

      test: async (input) => {
        const { lists } = await loadLists(ctx, options)
        // A voice of the folder is found by the name of its files.
        const entry =
          input.entry.list === "speech"
            ? { list: input.entry.list, value: withReference(lists, input.entry.value) }
            : input.entry
        const result = await testEntry(ctx, options.detector, lists, entry)
        const [value] = filled({ engines: [], recognition: [], speech: [], [input.entry.list]: [input.entry.value] })[
          input.entry.list
        ]
        // A new entry, still being written, has nothing to hang it on.
        const id = input.entry.value.id && value.id
        if (id && result.ready) found.delete(`${input.entry.list}:${id}`)
        else if (id) wrong(input.entry.list, id, "failed", result.reason ?? "")
        return result
      },

      states: async () => ({ states: await statesOf(ctx, (await loadLists(ctx, options)).lists) }),

      play: async (input) => {
        if (meetingOn())
          return { ready: false, ms: 0, reason: "Not played during a meeting: Hex would hear it as them." }
        return playEntry(ctx, withReference((await loadLists(ctx, options)).lists, input.entry))
      },

      mine: async ({ action }) => {
        try {
          const link = action === "start" ? await ears.start() : undefined
          const match = action === "check" ? await ears.check() : undefined
          if (action === "finish") await ears.finish()
          if (action === "cancel") ears.cancel()
          if (action === "remove") await ears.remove()
          if (action === "on" || action === "off") ears.setOn(action === "on")
          return { ...(await mineState()), ...ears.downloading(), ...link, ...(match ? { match } : {}) }
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause)
          return { ...(await mineState()), reason }
        }
      },

      start: async (input, { signal, error }) => {
        if (problem) return error("rejected", problem, {})
        await recovered
        // Looked at and claimed in one go: a meeting asked for at the same moment finds one or the other.
        if (meetingOn()) return error("rejected", "A meeting is being recorded. End it before starting a call.", {})
        const { sessionID } = input
        if (!sessionID && mode !== "direct") return error("rejected", "Open a session to start a voice call", {})
        // oxlint-disable-next-line no-unused-vars -- held until the start is over, however it ends
        using claim = claimCall()
        // The speaker model is loaded with the call, so that its first stretch does not wait.
        if (mode === "direct") void ears.ready().catch(() => undefined)
        stopReadings()
        // Starting a call while another is still up (typically from a window that went away)
        // moves the call here.
        reader.stop()
        const moved = active !== undefined
        active?.end("Moved to another window", false, "moved")
        const attempt = ++attempts
        pending?.abort()
        pending = new AbortController()
        const abandoned = AbortSignal.any([signal, pending.signal])
        // Edits to the lists apply from the next call.
        const read = await loadLists(ctx, options, input.names)
        const { problem: unread } = read
        let { lists } = read
        /** The engines the call may be on, in the lists' order: only the one pinned for calls, if one is. */
        const eligible = (filed: Filed) =>
          filed.engines.filter(
            (engine) =>
              (input.engine ? engine.id === input.engine : engine.enabled) &&
              (mode === "direct" || engine.kind === "grok"),
          )
        /** The one that is first: another one there is the user changing engines. */
        let headID = eligible(lists)[0]?.id
        let engines = eligible(lists)
        /** Told of the local voice in use; set once the call knows what to do with it. */
        let voiced: ((state: VoiceState) => void) | undefined
        let localSetup = localConfig(
          ctx,
          lists,
          options.detector,
          input.names,
          (state) => voiced?.(state),
          options.keyterms,
        )
        // What a preview or a reading left loaded goes, unless this call can take it over.
        if (engines[0]?.kind === "local") localSetup?.claim()
        reader.unload()
        /** Every key tried: none may show in an error. */
        const secrets: string[] = []
        const scrub = (message: string) => secrets.reduce((text, key) => redact(text, key), message)

        // Grok is told about the session only when it is the one talking.
        const history =
          mode === "direct"
            ? []
            : await ctx.session
                .context({ sessionID: sessionID as never })
                .then((messages) => historyFrom(messages as readonly unknown[]))
                .catch(() => [])
        const project = ctx.location.project.canonical.split(/[\\/]/).findLast(Boolean) ?? "project"

        const callsKey = `calls/${sessionID ?? "new"}`
        const turnsKey = `turns/${sessionID ?? "new"}`
        // A call begun on a new session's page has no earlier call to take up.
        if (input.fresh || !sessionID) {
          await ctx.storage.set(callsKey, 0)
          await ctx.storage.set(turnsKey, [])
        }
        const count = (((await ctx.storage.get(callsKey)) as number | undefined) ?? 0) + 1
        const previous = (((await ctx.storage.get(turnsKey)) as HistoryEntry[] | undefined) ?? []).slice(
          -LIMITS.turnsKept,
        )
        // The prompt is read per call, so edits to it apply to the next call.
        const prompt = loadPrompt({
          override: options.prompt,
          extra: options.instructions,
          directory: ctx.location.directory,
          variables: { project, directory: ctx.location.directory },
        })

        const callID = crypto.randomUUID()
        const log = options.log === false ? undefined : new CallLog(callID)
        const trace = log && process.env.OPENCODE_SAYSO_TRACE ? log : undefined
        const tuning = new Tuning(input.settings)
        let unjudged = false
        /** Said once a call: what cannot be judged is let through. */
        const judge = (pcm: Uint8Array) =>
          ears.judge(pcm, (reason) => {
            log?.write({ type: "error", message: reason })
            if (unjudged) return
            unjudged = true
            void registration.events.emit("notice", { callID, message: `${UNJUDGED}: ${reason}` })
          })
        const dial = async (engine: Cloud, key: string, voice: string, instructions: string, cancel: AbortSignal) => {
          // Without the detector Grok listens to everything and ends the turns itself.
          const detector =
            mode === "direct" && options.detector === "silero"
              ? await silero().catch((cause: unknown) => {
                  log?.write({ type: "error", message: scrub(cause instanceof Error ? cause.message : String(cause)) })
                  return undefined
                })
              : undefined
          const connected = connectGrok({
            url: realtimeURL(engine.baseURL ?? DEFAULT_BASE_URL, engine.model ?? DEFAULT_MODEL),
            key,
            secrets,
            fallbackVoice: engine.fallbackVoice ?? DEFAULT_FALLBACK_VOICE,
            signal: cancel,
            trace: trace && ((event) => trace.write({ type: "grok", event })),
            session: {
              ...tuning.dial(),
              ...(mode === "direct"
                ? {
                    voice,
                    instructions: DIRECT_INSTRUCTIONS,
                    tools: [],
                    silence,
                    manual: !!detector,
                    keyterms: [...(options.keyterms ?? []), ...PHRASES_HEARD],
                  }
                : { voice, instructions, tools: SESSION_TOOLS, keyterms: options.keyterms }),
            },
          })
          const up = await connected.catch((cause: unknown) => {
            detector?.close?.()
            throw cause
          })
          const call = detector
            ? gated(up, {
                detector,
                silence,
                over: levels(input.settings?.autoGain).own,
                judge,
                log: log && ((entry) => log.write(entry)),
              })
            : up
          tuning.attach(call)
          return call
        }
        /** What stood in for what as the call started; from then on each is told as it happens. */
        const fallbacks: Fallback[] = []
        let using: { engine: string; voice: string; toXai?: boolean } = { engine: "", voice: "" }
        let started = false
        const changed = ({ fromID, ...fallback }: Fallback & { fromID?: string }) => {
          const id = fallback.list === "recognition" ? chosen(lists.recognition)?.id : fromID
          const entry = lists[fallback.list].find((each) => (id ? each.id === id : each.name === fallback.from))
          if (entry) wrong(fallback.list, entry.id, fallback.code, fallback.reason)
          if (fallback.list === "speech") using = { ...using, voice: fallback.to }
          if (!started) return void fallbacks.push(fallback)
          void registration.events.emit("using", { callID, ...using, fallback })
        }
        const heardAway = () =>
          current?.engine.kind === "local" && chosen(lists.recognition)?.kind === "grok" ? { toXai: true } : {}
        const dialLocal = async (
          cancelled: AbortSignal,
          why: NonNullable<Upstream["told"]>[number] | undefined,
          until: number,
        ) => {
          const up = await connectLocal({
            judge,
            onlyMine: () => ears.on(),
            until,
            changed: (change) => changed({ ...change, code: "failed" }),
            failed: (id, reason) => wrong("speech", id, "failed", reason),
            config: localSetup!,
            silence,
            settings: { ...tuning.dial(), autoGain: input.settings?.autoGain },
            why,
            signal: cancelled,
            log: log && ((entry) => log.write(entry)),
          })
          tuning.attach(up)
          return up
        }

        /** The engine the call is on, the key it took and the voice it got. */
        let current: { engine: Engine; key?: { label: string; key: string }; voice: string } | undefined

        /**
         * Puts the call on the first of these engines that will take it. The next is for one that
         * cannot be used: no local voice, no key, or Grok with no quota or account left.
         */
        const choose = async (from: Engine[], cancel: AbortSignal, instructions: () => string) => {
          const local = localSetup && from.some((engine) => engine.kind === "local")
          const until = Date.now() + (local ? LIMITS.startLocal : LIMITS.start)
          /** Why each engine tried did not take the call. */
          let failure = ""
          let exhausted = false
          let keyless: string | undefined
          /** The local engine was asked and nothing of it can listen, or nothing is switched on to. */
          let deaf = false
          /** The engines that did not take the call, in their order. */
          const passed: { name: string; code: Fallback["code"]; reason: string; until?: number }[] = []
          const taken = (up: Upstream, engine: Engine, key?: { label: string; key: string }) => {
            up.engine = engine.id
            return { up, on: { engine, key, voice: up.voice }, failure, exhausted, keyless, deaf, passed }
          }
          for (const [index, engine] of from.entries()) {
            if (engine.kind === "local") {
              // One that is not set up is passed over, unless it is all there is to say.
              if (!localSetup) {
                deaf = true
                if (from.length === 1) failure = `The local voice is not set up. ${notSetUp(lists)}`
                continue
              }
              const last = passed.at(-1)
              const why = index && last ? LOCAL_FOR[last.code] : undefined
              try {
                // oxlint-disable-next-line no-await-in-loop -- one engine after another
                return taken(await dialLocal(cancel, why, until), engine)
              } catch (cause) {
                const reason = cause instanceof Error ? cause.message : String(cause)
                log?.write({ type: "error", message: reason })
                failure = failure ? `${failure}. The local voice could not start either: ${reason}` : reason
                passed.push({ name: engine.name, code: "failed", reason })
                deaf ||= cause instanceof Deaf
                exhausted = false
                continue
              }
            }
            // oxlint-disable-next-line no-await-in-loop
            const auth = await within(resolveAuth(ctx, engine), until, cancel).catch(() => undefined)
            if (!auth) {
              const reason = cancel.aborted ? "The call was cancelled" : "Timed out looking up the xAI connection"
              failure = failure ? `${failure}. ${reason}` : reason
              passed.push({ name: engine.name, code: "failed", reason })
              exhausted = false
              break
            }
            if (!auth.ok) {
              keyless = auth.reason
              failure ||= auth.reason
              passed.push({ name: engine.name, code: "keyless", reason: auth.reason })
              continue
            }
            secrets.push(...auth.keys.map((entry) => entry.key))
            exhausted = false
            let reason = "Grok voice could not connect"
            /** The refusal said the quota is used up. */
            let spent = false
            /** When the quota is said to return. */
            let resets: number | undefined
            // The key the call was on is asked first.
            const last = current?.engine.id === engine.id ? current.key?.label : undefined
            const keys = auth.keys.toSorted((a, b) => Number(b.label === last) - Number(a.label === last))
            const voice =
              current?.engine.id === engine.id ? current.voice : (input.voice ?? engine.voice ?? DEFAULT_VOICE)
            for (const candidate of keys) {
              const late = AbortSignal.timeout(Math.max(1, until - Date.now()))
              try {
                // One key at a time: the next is tried only when this one is turned away.
                // oxlint-disable-next-line no-await-in-loop
                const up = await dial(engine, candidate.key, voice, instructions(), AbortSignal.any([cancel, late]))
                return taken(up, engine, candidate)
              } catch (cause) {
                reason = scrub(cause instanceof Error ? cause.message : String(cause))
                if (late.aborted && !cancel.aborted) reason = "Timed out connecting to Grok"
                log?.write({ type: "error", connection: candidate.label, message: reason })
                exhausted = cause instanceof ConnectError && cause.exhausted
                spent = cause instanceof ConnectError && cause.spent
                resets = cause instanceof ConnectError ? cause.until : undefined
                // Another key of the integration may be the one the gateway serves voice from.
                if (!(cause instanceof ConnectError && cause.refused)) break
              }
            }
            failure = failure ? `${failure}. ${reason}` : reason
            const code = spent ? "quota" : exhausted ? "unreachable" : "failed"
            passed.push({ name: engine.name, code, reason, until: resets })
            // The next engine is for a service with no quota or account left, not for a wrong key.
            if (!exhausted) break
          }
          return { up: undefined, on: undefined, failure, exhausted, keyless, deaf, passed }
        }
        /** Keeps what is in use up to date, and says what stood in for what. */
        const adopt = (passed: { name: string; code: Fallback["code"]; reason: string }[]) => {
          const { engine, voice } = current!
          const named = engine.kind === "local" ? voice : voice.charAt(0).toUpperCase() + voice.slice(1)
          using = { engine: engine.name, voice: named, ...heardAway() }
          for (const each of passed)
            changed({ list: "engines", code: each.code, from: each.name, to: engine.name, reason: each.reason })
          found.delete(`engines:${engine.id}`)
        }
        /** Set when Grok has no quota or account and the local engine cannot take the call either. */
        const dry = (
          passed: { name: string; code: Fallback["code"]; until?: number }[],
        ): { quota?: boolean; unreachable?: boolean; until?: number } | undefined => {
          const grok = passed.find((each) => each.code === "quota" || each.code === "unreachable")
          const locals = engines.filter((each) => each.kind === "local")
          const local = localSetup
            ? passed.some((each) => locals.some((engine) => engine.name === each.name))
            : locals.length > 0
          if (mode !== "direct" || !grok || !local) return undefined
          if (grok.code !== "quota") return { unreachable: true }
          return { quota: true, ...(grok.until ? { until: grok.until } : {}) }
        }
        /** The call's connection made again, from the engine it is on downwards. */
        const redialFrom = async (cancel: AbortSignal, instructions: () => string) => {
          const at = engines.findIndex((engine) => engine.id === current!.engine.id)
          const picked = await choose(engines.slice(Math.max(0, at)), cancel, instructions)
          if (!picked.up) {
            const quota = dry(picked.passed)
            throw new ConnectError(
              picked.failure || NO_ENGINE,
              false,
              Boolean(quota),
              Boolean(quota?.quota),
              quota?.until,
            )
          }
          current = picked.on
          adopt(picked.passed)
          return picked.up
        }

        const taking = await choose(
          engines,
          abandoned,
          () =>
            prompt.text +
            background(
              previous,
              "Your recent voice conversation with this user from earlier calls",
              "previous_calls",
              4_000,
            ) +
            background(history),
        )
        const first = taking.up
        current = taking.on
        let { failure } = taking
        if (!first && taking.exhausted && localSetup && mode === "conversation")
          failure += '. Conversation mode needs Grok; direct mode ("mode": "direct") can use the local voice.'
        if (!first || !current) {
          const quota = dry(taking.passed)
          localSetup?.close()
          if (quota) return error("unavailable", failure, quota)
          if (taking.deaf && mode === "direct")
            return error("unavailable", failure || notSetUp(lists)!, {
              lack: hearingLack(lists),
              ...(taking.keyless ? { keyless: true } : {}),
            })
          if (taking.keyless && failure === taking.keyless)
            return error("not_signed_in", taking.keyless, { reason: taking.keyless })
          const last = taking.passed.at(-1)
          const local = engines.some((each) => each.kind === "local" && each.name === last?.name)
          const why = failure || unread || NO_ENGINE
          return local ? error("unavailable", why, {}) : error("rejected", why, {})
        }
        if (attempt !== attempts || abandoned.aborted) {
          first.close()
          localSetup?.close()
          return error("rejected", "Another call started", {})
        }
        const taken = current
        const cloud = taken.engine.kind === "grok" ? taken.engine : undefined
        const model = cloud?.model ?? DEFAULT_MODEL
        const connection = taken.key?.label ?? "local"
        const voice = first.voice
        const switched = taking.passed.length > 0
        adopt(taking.passed)
        started = true
        await ctx.storage.set(callsKey, count)
        log?.write({ type: "start", callID, sessionID: input.sessionID, model, voice, connection, mode })

        const polishable = async () => {
          if (mode !== "direct") return false
          if (await findModel(ctx, options.polishModel)) return true
          void registration.events.emit("notice", { callID, message: UNAVAILABLE })
          return false
        }

        if (mode === "direct") {
          const unusable = input.settings?.polish && !(await findModel(ctx, options.polishModel))
          const emitted: Emit = (name, data) => void registration.events.emit(name, data as never)
          const opened = openDirect({
            ctx,
            callID,
            // Asked at each decision: a voice may be enrolled or removed during the call.
            screenOnly: () => ears.guarded(),
            voiceChanges: () => ears.changes(),
            sessionID,
            page: input.page,
            first,
            redial: (cancelled) => redialFrom(cancelled, () => ""),
            scrub,
            level: levels(input.settings?.autoGain).speech,
            hold: input.settings?.hold === undefined ? hold : input.settings.hold * 1_000,
            polish: polisher(ctx, { wanted: options.polishModel, on: () => tuning.polish, log }),
            emit: emitted,
            log,
            holds: (call) => active?.callID === call.callID,
            release: () => {
              active = undefined
            },
          })
          // One may have been begun while this call was being set up.
          stopReadings()
          /** Has the stored choice say the voice that goes on, when the chosen one did not load. */
          const keep = (failed: string, goesOn: string) =>
            inTurn(async () => {
              const { written, problem: broken } = await loadLists(ctx, options)
              if (broken || chosen(written.speech)?.id !== failed) return
              await saveLists(ctx, { ...written, speech: switchTo(written.speech, goesOn) })
              active?.update?.((await loadLists(ctx, options)).lists)
            })
          voiced = ({ id, name, loading, failed }) => {
            if (current?.engine.kind !== "local") return
            using = {
              engine: using.engine,
              voice: name ?? using.voice,
              ...heardAway(),
              ...(loading ? { loading: loading.name, loadingID: loading.id } : {}),
            }
            if (!failed) return void registration.events.emit("using", { callID, ...using })
            wrong("speech", failed.id, "failed", failed.reason)
            const fallback = {
              list: "speech" as const,
              code: "notLoaded" as const,
              from: failed.name,
              to: using.voice,
              reason: failed.reason,
            }
            log?.write({ type: "local", notLoaded: failed.id, reason: failed.reason })
            const told = { callID, ...using, fallback }
            // Told when the choice is put back, so that who reads the lists then finds it so.
            void (id && id !== failed.id ? keep(failed.id, id) : Promise.resolve()).finally(
              () => void registration.events.emit("using", told),
            )
          }
          /** The change of engine under way: a later one takes its place. */
          let switching: AbortController | undefined
          let toward: string | undefined
          const tell = (more: { switching?: string; moved?: boolean } = {}) =>
            void registration.events.emit("using", { callID, ...using, ...more })
          /** Takes the call to the first of `order`, and leaves it where it is when that cannot be. */
          const move = async (order: Engine[]) => {
            // The change under way is already to this one.
            if (switching && order[0].id === toward) return
            switching?.abort()
            switching = undefined
            if (order[0].id === current!.engine.id) {
              opened.call.restore()
              return tell()
            }
            const mine = new AbortController()
            switching = mine
            toward = order[0].id
            const cancel = AbortSignal.any([mine.signal, opened.call.ended])
            const from = current!.engine
            tell({ switching: order[0].name })
            const gone = !order.some((engine) => engine.id === from.id)
            // Where the one it is on is switched off, any other will do; else only the one chosen.
            const picked = await choose(gone ? order : [order[0]], cancel, () => "")
            if (cancel.aborted || active?.callID !== callID) return picked.up?.close()
            if (!picked.up) {
              const code = picked.passed.at(-1)?.code ?? "failed"
              const reason = picked.failure || NO_ENGINE
              opened.call.restore()
              return changed({ list: "engines", code, from: order[0].name, to: current!.engine.name, reason })
            }
            const went = await opened.call.move(picked.up, mine.signal, () => {
              current = picked.on
              using = { ...using, engine: picked.on.engine.name }
            })
            if (mine.signal.aborted) return
            switching = undefined
            // Hung up meanwhile: it stays where it is, and no change is under way any more.
            if (!went) return tell()
            adopt([])
            tell({ moved: true })
            for (const each of picked.passed)
              changed({
                list: "engines",
                code: each.code,
                from: each.name,
                to: current!.engine.name,
                reason: each.reason,
              })
          }
          const update = (next: Filed) => {
            lists = next
            localSetup ??= localConfig(
              ctx,
              next,
              options.detector,
              input.names,
              (state) => voiced?.(state),
              options.keyterms,
            )
            localSetup?.update(next)
            // Who listens may have changed, which decides what the strip says of where speech goes.
            if (current && Boolean(using.toXai) !== Boolean(heardAway().toXai)) {
              using = { engine: using.engine, voice: using.voice, ...heardAway() }
              void registration.events.emit("using", { callID, ...using })
            }
            const able = eligible(next)
            engines = able
            const changedHead = able[0]?.id !== headID
            headID = able[0]?.id
            // The order behind the first is for the next time one is needed. A call that is only
            // finishing a reading goes nowhere.
            if (
              opened.call.winding ||
              !able.length ||
              (!changedHead && able.some((engine) => engine.id === current!.engine.id))
            )
              return
            void move(able).catch((cause: unknown) =>
              log?.write({ type: "error", message: scrub(cause instanceof Error ? cause.message : String(cause)) }),
            )
          }
          active = Object.assign(opened.call, { tuning, polishable, update })
          return {
            callID,
            url: opened.relay.url,
            token: opened.relay.token,
            model,
            voice,
            mode,
            engine: first.local ? ("local" as const) : ("cloud" as const),
            switched,
            using,
            fallbacks,
            call: count,
            previous: [],
            notices: [...(first.notice ? [first.notice] : []), ...(unusable ? [UNAVAILABLE] : [])],
            ...(first.told?.length ? { codes: first.told.map((each) => each.code) } : {}),
            ...(moved ? { moved } : {}),
          }
        }

        const emit = (state: "closed" | "error", message?: string, code?: string, detail?: string) =>
          void registration.events.emit("state", defined({ callID, state, message, code, detail }))
        const notify = (message: string) => {
          log?.write({ type: "error", message })
          void registration.events.emit("notice", { callID, message })
        }

        let turns = previous.slice()
        /** Events from Grok by type: the log has one line for the first of each repeated kind. */
        const counts: Record<string, number> = {}
        const logged = new Set<string>()
        /** The connection to Grok and its turn-taking. Neither exists while it is being made again. */
        let grok: Upstream | undefined
        let line: Line | undefined
        /** Microphone audio passed on to Grok, in milliseconds. */
        let microphoneMs = 0
        let reconnects = 0
        /** What the user is saying, as far as it has been made out. */
        let partial: string | undefined
        /** What the connection that dropped left, until the next one takes it over. */
        let rest: (Left & { cutOff: boolean }) | undefined
        /** Listens for the user while nobody else does. */
        let unheard = new Unheard(levels(input.settings?.autoGain).speech)
        /** Stops a connection that is still being made when the call ends. */
        const hangup = new AbortController()
        // The coding session speaks through this, so that what it has to say while the
        // connection is down is said on the next one.
        const spoken = new HeldVoice()

        const end = (reason?: string, failed = false, code?: string, detail?: string) => {
          if (active !== entry) return
          active = undefined
          hangup.abort()
          // How much microphone audio went to Grok and what came back tell a call nobody spoke
          // in from one whose audio never arrived.
          log?.write({
            type: "end",
            reason,
            failed,
            microphoneMs: Math.round(microphoneMs),
            reconnects,
            events: counts,
          })
          line?.close()
          // Nothing took over what was still being played: it ends here.
          if (rest) for (const text of heardOfLeft(rest, Date.now())) transcript("assistant", text, true)
          rest = undefined
          bridge.close()
          grok?.close()
          relay.close()
          emit(failed ? "error" : "closed", reason, code, detail)
        }
        const relay = startRelay({
          audio: (pcm) => {
            // Nobody is listening while the connection is being made again.
            if (!grok) return unheard.add(pcm)
            // PCM16 mono at 24 kHz.
            microphoneMs += pcm.length / 48
            grok.audio(pcm)
          },
          closed: (reason, code) => end(reason, true, code),
          dropped: () => notify("Some speech was dropped because the audio helper fell behind"),
        })
        const transcript = (role: "user" | "assistant", text: string, final: boolean) => {
          if (role === "user") partial = final ? undefined : text
          void registration.events.emit("transcript", { callID, role, text, final })
          if (!final || !text) return
          log?.write({ type: "turn", role, text })
          // What was heard is what the coding session is given with the next request.
          bridge.heard(role === "user" ? "user" : "grok", text)
          turns = [...turns, { role, text }].slice(-LIMITS.turnsKept)
          void ctx.storage
            .set(
              turnsKey,
              turns.map((turn) => ({ role: turn.role, text: turn.text })),
            )
            .catch(() => undefined)
        }
        const bridge = new Bridge(
          ctx,
          sessionID!,
          spoken,
          {
            task: (taskID, text, status, detail) =>
              void registration.events.emit("task", defined({ callID, taskID, text, status, detail })),
            activity: (scope, busy, label) =>
              void registration.events.emit("activity", defined({ callID, scope, busy, label })),
            error: notify,
          },
          log,
        )
        const entry: Call = {
          callID,
          sessionID: sessionID!,
          tuning,
          polishable,
          seenAt: Date.now(),
          end,
          say: (text) => bridge.say(text),
        }
        stopReadings()
        active = entry

        /**
         * Puts a connection to Grok into the call, with turn-taking of its own: who was asked
         * what, who answered and what a reply may do all start from nothing. After a drop,
         * `left` is what the connection before it left: speech to be heard out, and results owed.
         */
        const connect = (up: Upstream, left?: Left & { cutOff: boolean }) => {
          const next = new Line({
            send: (message) => {
              log?.write({ type: "send", message })
              up.send(message)
            },
            play: (pcm) => relay.send(pcm),
            clear: () => {
              log?.write({ type: "clear" })
              relay.clear()
            },
            confirms: voiceToolConfirms,
            acts: voiceToolActs,
            reports: voiceToolReports,
            tool: async (name, args, context) => {
              log?.write({ type: "tool", name, arguments: args })
              void registration.events.emit("activity", {
                callID,
                scope: "voice",
                busy: true,
                label: voiceToolLabel(name),
              })
              try {
                const output = await runTool(bridge, name, args, context)
                log?.write({ type: "tool-output", name, output })
                return output
              } catch (cause) {
                log?.write({
                  type: "tool-output",
                  name,
                  failed: cause instanceof Error ? cause.message : String(cause),
                })
                throw cause
              } finally {
                void registration.events.emit("activity", { callID, scope: "voice", busy: false })
              }
            },
            transcript,
            error: notify,
            finished: (reason, code, detail) => end(reason, false, code, detail),
          })
          grok = up
          line = next
          if (left) {
            next.adopt(left)
            const opening = reconnected({
              unanswered: left.unanswered || left.cutOff || unheard.spoke,
              broken: left.broken,
              hearing: left.speech.map((speech) => speech.text),
            })
            log?.write({ type: "resumed", spoken: opening.spoken, owed: left.results.length })
            if (opening.spoken) next.announce(opening.text)
            else next.note(opening.text)
            for (const result of left.results) next.result(result)
          }
          spoken.attach(next)
          up.listen({
            event: (event) => {
              const name = event.kind === "other" ? event.type : event.kind
              counts[name] = (counts[name] ?? 0) + 1
              // One line per event, but only the first of each stream of audio or text.
              const stream = event.kind === "audio" || event.kind === "assistant-delta" || event.kind === "user-partial"
              const once = stream ? `${event.kind}:${event.itemID}` : event.kind === "other" ? event.type : undefined
              if (!once) log?.write({ type: "event", ...event })
              else if (!logged.has(once)) log?.write({ type: "event", name: once })
              if (once) logged.add(once)
              next.handle(event)
            },
            closed: (reason) => {
              if (grok === up) dropped(reason)
            },
          })
        }

        /**
         * The connection to Grok is gone, which the service it goes through does to calls now
         * and then. The call stays up, with its audio link and its coding session, while a new
         * connection is made, a limited number of times.
         */
        const dropped = (reason: string) => {
          if (active !== entry) return
          // A call that was hanging up anyway has ended.
          const leaving = spoken.leaving
          if (leaving) return end(leaving.reason, false, leaving.code, leaving.detail)
          if (reconnects >= LIMITS.reconnects)
            return end(`The connection to Grok dropped: ${reason}`, true, "dropped", reason)
          reconnects++
          spoken.detach()
          // What had arrived goes on playing; results that were not told in full are owed again.
          const left = line?.leave() ?? { speech: [], playEnd: 0, results: [], unanswered: true, broken: false }
          rest = { ...left, cutOff: partial !== undefined }
          unheard = new Unheard(levels(input.settings?.autoGain).speech)
          log?.write({
            type: "dropped",
            reason,
            reconnect: reconnects,
            playing: Math.max(0, Math.round(left.playEnd - Date.now())),
            owed: left.results.length,
            unanswered: rest.unanswered || rest.cutOff,
            broken: left.broken,
          })
          line = undefined
          grok = undefined
          bridge.dropped()
          if (partial) transcript("user", partial, true)
          void registration.events.emit("link", { callID, state: "reconnecting", detail: reason })
          void redial(reason)
        }
        const redial = async (reason: string) => {
          let up: Upstream
          try {
            // One attempt: a service that is down is not waited for.
            up = await redialFrom(
              hangup.signal,
              () =>
                prompt.text +
                background(
                  turns,
                  "This call so far, after your earlier calls with this user",
                  "previous_calls",
                  4_000,
                ) +
                background(history),
            )
          } catch (cause) {
            if (active !== entry) return
            const why = scrub(cause instanceof Error ? cause.message : String(cause))
            log?.write({ type: "error", connection, message: why })
            const detail = `${reason}. Connecting again failed: ${why}`
            return end(`The connection to Grok dropped: ${detail}`, true, "dropped", detail)
          }
          if (active !== entry) return up.close()
          log?.write({ type: "reconnected", reconnect: reconnects })
          const left = rest
          rest = undefined
          connect(up, left)
          // It may have closed again already, and the next attempt be under way.
          if (active !== entry || grok !== up) return
          void registration.events.emit("link", { callID, state: "restored" })
          void bridge.reconnected()
        }

        connect(first)

        return {
          callID,
          url: relay.url,
          token: relay.token,
          model,
          voice,
          mode,
          engine: "cloud" as const,
          switched,
          using,
          fallbacks,
          call: count,
          previous: previous.slice(-8),
          notices: [...(first.notice ? [first.notice] : []), ...prompt.notices],
          ...(moved ? { moved } : {}),
        }
      },

      stop: async (input) => {
        if (!active || active.callID !== input.callID) return { stopped: false }
        if (input.finish && active.hangUp) {
          return active.hangUp() ? { stopped: false, reading: true } : { stopped: true }
        }
        active.end()
        return { stopped: true }
      },

      settings: async ({ callID, ...patch }) => {
        if (!active || active.callID !== callID) return { applied: false }
        const call = active
        const tuned = call.tuning.change(patch)
        if (patch.hold !== undefined) call.wait?.(patch.hold * 1_000)
        const polished = !patch.polish || (await call.polishable())
        return { applied: tuned && polished }
      },

      replay: async ({ callID, sessionID, messageID }) => {
        const turn = (wanted = crypto.randomUUID())
        const call = active
        if (!call?.replay || call.callID !== callID) return { started: false }
        const passage = await passageOf(ctx, sessionID, messageID)
        if (!passage || active !== call || wanted !== turn) return { started: false }
        sounding = turn
        call.replay(sessionID, messageID, readable(passage))
        return { started: true }
      },

      read: async ({ callID, sessionID, messageID, readID, speed, engine }) => {
        // The reading asked for last is the one wanted, however long an earlier one is looked for.
        wanted = readID
        const call = callID && active?.callID === callID ? active : undefined
        if (callID && !call?.replay) return { started: false }
        const read = await readingOf(ctx, sessionID, messageID)
        if (meetingOn()) return { started: false, code: "inMeeting" as const }
        if (!read.length) return { started: false, reason: "There is nothing in it to read aloud." }
        // In a call it goes to the call's own voice.
        if (call) {
          if (active !== call || wanted !== readID) return { started: false }
          sounding = readID
          call.replay!(sessionID, messageID, read)
          return { started: true }
        }
        const { lists } = await loadLists(ctx, options)
        // Read by the engine a call would be on.
        const on = lists.engines.find((each) => each.id === engine) ?? lists.engines.find((each) => each.enabled)
        const cloud = on?.kind === "grok" ? grokSpeaker(ctx, on, speed ?? 1) : undefined
        const speech = chosen(lists.speech)
        const system = lists.systemVoice === false ? undefined : systemSpeaker()
        if (!cloud && !speech && !system) return { started: false, code: "readUnavailable" as const }
        const own = () => (speech ? [speakerAmong(ctx, lists, speech.id!)] : [])
        const speakers = () => [...own(), ...(system ? [system] : [])]
        if (wanted !== readID) return { started: false }
        sounding = readID
        const link = reader.start(read, JSON.stringify([speech, !!system]), speakers, speed, readID, cloud)
        return { started: true, ...link }
      },

      preview: async ({ callID, voice, text, readID, speed }) => {
        asked = readID
        const { lists } = await loadLists(ctx, options)
        const entry = lists.speech.find((each) => each.id === voice)
        if (!entry || asked !== readID) return { started: false }
        if (meetingOn()) return { started: false, code: "inMeeting" as const }
        const call = callID && active?.callID === callID ? active : undefined
        if (call) {
          // A voice added since the call began is not yet one of its own.
          call.update?.(lists)
          if (!call.preview?.(voice, text, readID)) return { started: false, code: "inCall" as const }
          trying = readID
          return { started: true }
        }
        // Another window's call would hear it.
        if (callID || callOn()) return { started: false, code: "inCall" as const }
        sounding = readID
        const speakers = () => [kept(speakerAmong(ctx, lists, voice), entry)]
        const link = reader.start([text], JSON.stringify(["preview", entry]), speakers, speed, readID)
        return { started: true, ...link }
      },

      unread: async ({ callID, readID }) => {
        if (readID === undefined || readID === wanted) wanted = undefined
        if (readID === undefined || readID === asked) asked = undefined
        const call = callID && active?.callID === callID ? active : undefined
        const reading = readID === undefined || readID === sounding
        if (!call) {
          if (reading) reader.stop()
        } else if (readID !== undefined && readID === trying) call.stopPreview?.(readID)
        else if (reading) call.stopReading?.()
        return {}
      },

      alive: async (input) => {
        if (!active || active.callID !== input.callID) return { active: false }
        active.seenAt = Date.now()
        return { active: true }
      },

      say: async (input) => {
        // In direct mode there is nobody to type to: the session's own prompt is right there.
        if (!active?.say || active.callID !== input.callID) return { sent: false }
        active.say(input.text)
        return { sent: true }
      },

      screen: async (input) => {
        if (!active?.screen || active.callID !== input.callID) return { known: false }
        const { sessionID, remote, page, from } = input
        active.screen(defined({ sessionID, remote, page, from }))
        return { known: true }
      },

      hold: async (input) => {
        if (!active?.keyed || active.callID !== input.callID) return { known: false }
        active.keyed(input.open, input.tap, input.stops)
        return { known: true }
      },

      mute: async (input) => {
        if (!active?.muted || active.callID !== input.callID) return { known: false }
        active.muted(input.muted)
        return { known: true }
      },

      draft: async (input) => {
        if (!active?.act || active.callID !== input.callID) return { done: false }
        return { done: active.act(input.action, input.id) !== false }
      },

      // A window is told of what was left unfinished with its first question.
      meetings: async () => {
        await recovered
        return { meetings: sitting.states() }
      },
      meetingHex: () => sitting.hex(),
      meetingSheet: ({ sessionID }) => sitting.sheet(sessionID),
      meetingStart: (input, { error }) =>
        refusing(async () => {
          await recovered
          // Before Hex records: what is being read would be taken down as the other side.
          wanted = asked = undefined
          reader.stop()
          return sitting.start(input)
        }, error),
      meetingEnd: async ({ sessionID, minutes }) => ({ known: await sitting.end(sessionID, minutes) }),
      meetingCue: async ({ sessionID }) => defined({ cue: await sitting.cue(sessionID) }),
      meetingRetry: async ({ sessionID }) => {
        await sitting.retry(sessionID)
        return {}
      },
      meetingRecord: (input, { error }) =>
        refusing(async () => {
          await sitting.record(input.sessionID)
          return {}
        }, error),
    })
    // Meetings a crash or a restart left are taken up once the interface can be told of them. Nothing
    // new is started until they are.
    const recovered = sitting
      .recover()
      .catch((cause: unknown) => meetingLog?.write({ type: "error", message: String(cause) }))

    return async () => {
      clearInterval(reaper)
      reader.close()
      forgetCalls()
      ears.close()
      sitting.close()
      pending?.abort()
      active?.end("The plugin reloaded", false, "reloaded")
      await expanding.dispose()
      await registration.dispose()
    }
  },
})

import { existsSync } from "node:fs"

import { Plugin } from "@opencode/plugin"

import { otherSource } from "../../gui/sources"
import { Lists, chosen, filled, type Engine, type Filed, type SpeechEntry, choose as switchTo } from "../shared/entries"
import type { MeetingRefusal } from "../shared/meeting"
import { SaySo, type Fallback, type FollowUp } from "../shared/rpc"
import { findHelper } from "../tui/helper"
import { connectionList, resolveAuth } from "./auth"
import { silero } from "./detector"
import { SENTENCE, type Screen } from "./direct"
import { DIRECT_INSTRUCTIONS, openDirect, type DirectCall } from "./directcall"
import { callOn, callsIn, Ears, stopReadings } from "./ears"
import { ELEVENLABS, addIntegration } from "./elevenlabs"
import { gated } from "./gate"
import { grokSpeaker } from "./grok-speech"
import { expand } from "./handoff"
import { hearingLack, localConfig, notSetUp, speakerAmong, type VoiceState } from "./kinds"
import { LIMITS } from "./limits"
import { SECRET_INTEGRATION, loadLists, resetLists, saveLists } from "./lists"
import { connectLocal, Deaf } from "./local"
import { CallLog, securePastLogs, stateDirectory } from "./log"
import { Refused, meetingOn, meetings } from "./meeting"
import { factsOf, locate, models, sizeOf, type ModelProblem, sourceOf } from "./model"
import { readOptions } from "./options"
import { defined } from "./payload"
import { PHRASES_HEARD } from "./phrases"
import { UNAVAILABLE, familyOf, findModel, polisher } from "./polish"
import { kept, sampleOf } from "./preview"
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
import { passageOf, passagesOf, readingOf, sourcesOf } from "./replay"
import { systemChinese } from "./system"
import { systemSpeaker } from "./system-voice"
import { detectorState, playEntry, statesOf, testEntry } from "./trial"
import { Tuning } from "./tuning"
import { levels } from "./unheard"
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
  /** None for a call begun on a new session's page. */
  sessionID?: string
  tuning: Tuning
  /** Whether this call can tidy messages; where it should and cannot, the user is told. */
  polishable(): Promise<boolean>
  /** When its window last said `alive`. */
  seenAt: number
  /** `code` names the reason for interfaces that put it in their own words; see END_CODES. */
  end(reason?: string, failed?: boolean, code?: string, detail?: string): void
  /** What the interface shows, and what the user does to the waiting message by hand. */
  screen?(screen: Screen & { followUp?: FollowUp }): void
  act?(action: "send" | "discard" | "keep", id: string): boolean | void
  keyed?(open: boolean, tap?: boolean, stops?: boolean): void
  muted?(muted: boolean): void
  wait?(hold: number): void
  replay?: DirectCall["replay"]
  control?: DirectCall["control"]
  stopReading?(): void
  /** Hangs up, and reads a passage under way to its end. False where the call is over already. */
  hangUp?(): boolean
  /** It was hung up and is only finishing a reading: nothing more is taken to read. */
  readonly winding?: boolean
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

/**
 * The server is shared by every window, and knows that the one with the call is still there only
 * by its `alive`. A call that has been without for too long is ended: its window has crashed or
 * been killed, and nobody else can hang up. Returns how to stop looking.
 */
function endAbandoned(call: () => Call | undefined) {
  const looking = setInterval(() => {
    const current = call()
    if (!current || Date.now() - current.seenAt <= LIMITS.orphanAfter) return
    current.end("The window that started the call closed", false, "abandoned")
  }, LIMITS.sweepEvery)
  // It is no reason to keep the process up.
  looking.unref?.()
  return () => clearInterval(looking)
}

export default Plugin.define({
  id: "opencode-sayso",
  async setup(ctx) {
    await addIntegration(ctx)
    const { options, problem } = readOptions(ctx.options)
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
    const stopWatching = endAbandoned(() => active)
    // A request from a call is stored as the user's words. What else the coding agent is to
    // know about it rides in the message's metadata and is added here, for the model only.
    const expanding = await ctx.session.hook("context", (input) => expand(input.messages))

    const reader = new Reader(
      (state) => void registration.events.emit("reading", state),
      () => (options.log === false ? undefined : new CallLog(`read-${crypto.randomUUID()}`)),
    )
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
    /** What reads with no call on: by the engine a call would be on. Nothing where nothing can. */
    const aloud = async (engine?: string, speed?: number) => {
      const { lists } = await loadLists(ctx, options)
      const on = lists.engines.find((each) => each.id === engine) ?? lists.engines.find((each) => each.enabled)
      const cloud = on?.kind === "grok" ? grokSpeaker(ctx, on, speed ?? 1) : undefined
      const speech = chosen(lists.speech)
      const system = lists.systemVoice === false ? undefined : systemSpeaker()
      if (!cloud && !speech && !system) return
      const own = () => (speech ? [speakerAmong(ctx, lists, speech.id!)] : [])
      const speakers = () => [...own(), ...(system ? [system] : [])]
      return { key: JSON.stringify([speech, !!system]), speakers, speed: speed ?? 1, cloud }
    }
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
        const model = await findModel(ctx, options.polishModel)
        const first = grok[0]
        return defined({
          polish: model ? familyOf(model) : null,
          // With a local engine on, a start says itself what is lacking.
          signedIn: keyed.some(Boolean) || lists.engines.some((e) => e.kind === "local" && e.enabled),
          setup: defined({
            engines: lists.engines.map(({ id, name, kind, enabled }) => ({
              id,
              name,
              kind,
              enabled,
              ready: kind === "local" ? !reason : (keyed[grok.findIndex((each) => each.id === id)] ?? false),
            })),
            voice: first?.voice ?? DEFAULT_VOICE,
            localVoice: chosen(lists.speech)?.name,
            local: defined({ ready: !reason, reason }),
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
        // oxlint-disable-next-line no-unused-vars -- held until the start is over, however it ends
        using claim = claimCall()
        // The speaker model is loaded with the call, so that its first stretch does not wait.
        void ears.ready().catch(() => undefined)
        stopReadings()
        // There is one call: asked for here while one is on, mostly for a window that has gone,
        // it comes here.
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
          filed.engines.filter((engine) => (input.engine ? engine.id === input.engine : engine.enabled))
        /** The one that is first: another one there is the user changing engines. */
        let headID = eligible(lists)[0]?.id
        let engines = eligible(lists)
        /** Told of the local voice in use; set once the call knows what to do with it. */
        const voiced: { tell?: (state: VoiceState) => void } = {}
        let localSetup = localConfig(
          ctx,
          lists,
          options.detector,
          input.names,
          (state) => voiced.tell?.(state),
          options.keyterms,
        )
        // What a preview or a reading left loaded goes, unless this call can take it over.
        if (engines[0]?.kind === "local") localSetup?.claim()
        reader.unload()
        /** Every key tried: none may show in an error. */
        const secrets: string[] = []
        const scrub = (message: string) => secrets.reduce((text, key) => redact(text, key), message)

        const callsKey = `calls/${sessionID}`
        // A call begun on a new session's page has none before it.
        const count = sessionID ? (((await ctx.storage.get(callsKey)) as number | undefined) ?? 0) + 1 : 1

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
        const dial = async (engine: Cloud, key: string, voice: string, cancel: AbortSignal) => {
          // Without the detector Grok listens to everything and ends the turns itself.
          const detector =
            options.detector === "silero"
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
              voice,
              instructions: DIRECT_INSTRUCTIONS,
              silence,
              manual: !!detector,
              keyterms: [...(options.keyterms ?? []), ...PHRASES_HEARD],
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
        const choose = async (from: Engine[], cancel: AbortSignal) => {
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
                const up = await dial(engine, candidate.key, voice, AbortSignal.any([cancel, late]))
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
          if (!grok || !local) return undefined
          if (grok.code !== "quota") return { unreachable: true }
          return { quota: true, ...(grok.until ? { until: grok.until } : {}) }
        }
        /** The call's connection made again, from the engine it is on downwards. */
        const redialFrom = async (cancel: AbortSignal) => {
          const at = engines.findIndex((engine) => engine.id === current!.engine.id)
          const picked = await choose(engines.slice(Math.max(0, at)), cancel)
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

        const taking = await choose(engines, abandoned)
        const first = taking.up
        current = taking.on
        const { failure } = taking
        if (!first || !current) {
          const quota = dry(taking.passed)
          localSetup?.close()
          if (quota) return error("unavailable", failure, quota)
          if (taking.deaf)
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
        if (sessionID) await ctx.storage.set(callsKey, count)
        log?.write({ type: "start", callID, sessionID, model, voice, connection })

        const polishable = async () => {
          if (await findModel(ctx, options.polishModel)) return true
          void registration.events.emit("notice", { callID, message: UNAVAILABLE })
          return false
        }

        const unusable = input.settings?.polish && !(await findModel(ctx, options.polishModel))
        const opened = openDirect({
          ctx,
          callID,
          // Asked at each decision: a voice may be enrolled or removed during the call.
          screenOnly: () => ears.guarded(),
          voiceChanges: () => ears.changes(),
          sessionID,
          page: input.page,
          first,
          redial: redialFrom,
          scrub,
          level: levels(input.settings?.autoGain).speech,
          hold: input.settings?.hold === undefined ? hold : input.settings.hold * 1_000,
          polish: polisher(ctx, { wanted: options.polishModel, on: () => tuning.polish, log }),
          emit: (name, data) => void registration.events.emit(name, data as never),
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
        voiced.tell = ({ id, name, loading, failed }) => {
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
          const picked = await choose(gone ? order : [order[0]], cancel)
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
            (state) => voiced.tell?.(state),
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
          engine: first.local ? ("local" as const) : ("cloud" as const),
          switched,
          using,
          fallbacks,
          call: count,
          notices: [...(first.notice ? [first.notice] : []), ...(unusable ? [UNAVAILABLE] : [])],
          ...(first.told?.length ? { codes: first.told.map((each) => each.code) } : {}),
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
        if (!passage || active !== call || wanted !== turn || call.winding) return { started: false }
        sounding = turn
        call.replay(sessionID, messageID, readable(passage))
        return { started: true }
      },

      passages: async ({ sessionID, messageID, copied }) =>
        copied
          ? { passages: [], holding: [], answers: await sourcesOf(ctx, sessionID) }
          : passagesOf(ctx, sessionID, messageID ?? ""),

      read: async ({ callID, sessionID, messageID, from, to, revision, readID, speed, engine }) => {
        // The reading asked for last is the one wanted, however long an earlier one is looked for.
        wanted = readID
        const call = callID && active?.callID === callID ? active : undefined
        if (callID && !call?.replay) return { started: false }
        const read = await readingOf(ctx, sessionID, messageID, { from, to, revision })
        if (meetingOn()) return { started: false, code: "inMeeting" as const }
        if (!read) return { started: false, code: "answerChanged" as const }
        if (read.from >= read.pieces.length) return { started: false, code: "nothingToRead" as const }
        // In a call it goes to the call's own voice.
        if (call) {
          if (active !== call || wanted !== readID || call.winding) return { started: false }
          sounding = readID
          call.replay!(sessionID, messageID, read.pieces, { sections: read.sections, from: read.from, readID })
          return { started: true }
        }
        const how = await aloud(engine, speed)
        if (!how) return { started: false, code: "readUnavailable" as const }
        if (wanted !== readID) return { started: false }
        sounding = readID
        const link = reader.start(
          read.pieces,
          how.key,
          how.speakers,
          how.speed,
          readID,
          how.cloud,
          read.sections,
          read.from,
        )
        return { started: true, ...link }
      },

      preview: async ({ callID, voice, text, readID, speed }) => {
        asked = readID
        const { lists } = await loadLists(ctx, options)
        const entry = lists.speech.find((each) => each.id === voice)
        if (!entry) return { started: false }
        const said = await sampleOf(entry, text)
        if (asked !== readID) return { started: false }
        if (meetingOn()) return { started: false, code: "inMeeting" as const }
        const call = callID && active?.callID === callID ? active : undefined
        if (call) {
          // A voice added since the call began is not yet one of its own.
          call.update?.(lists)
          if (!call.preview?.(voice, said, readID)) return { started: false, code: "inCall" as const }
          trying = readID
          return { started: true }
        }
        // Another window's call would hear it.
        if (callID || callOn()) return { started: false, code: "inCall" as const }
        sounding = readID
        const speakers = () => [kept(speakerAmong(ctx, lists, voice), entry)]
        const link = reader.start([said], JSON.stringify(["preview", entry]), speakers, speed, readID)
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

      control: async ({ callID, readID, action, next, speed, engine }) => {
        if (callID) {
          const call = active?.callID === callID ? active : undefined
          return { started: !!call?.control?.(readID, action) }
        }
        if (meetingOn()) return { started: false, code: "inMeeting" as const }
        const how = await aloud(engine, speed)
        if (!how) return { started: false, code: "readUnavailable" as const }
        const link = reader.control(readID, action, next ?? crypto.randomUUID(), how)
        if (!link || "ended" in link) return { started: false, ended: true }
        wanted = sounding = link.readID
        return { started: true, ...link }
      },

      alive: async (input) => {
        if (!active || active.callID !== input.callID) return { active: false }
        active.seenAt = Date.now()
        return { active: true }
      },

      screen: async (input) => {
        if (!active?.screen || active.callID !== input.callID) return { known: false }
        const { sessionID, remote, page, from, followUp } = input
        active.screen(defined({ sessionID, remote, page, from, followUp }))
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
      stopWatching()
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

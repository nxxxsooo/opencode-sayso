/** What an entry of the recognition or speech list is, as something that can be used. */
import type { Plugin } from "@opencode/plugin"

import { chosen, type DefaultNames, type Filed, type Lack, type Recognition, type Speech } from "../shared/entries"
import { ELEVENLABS, elevenLabsSpeaker } from "./elevenlabs"
import { grokRecognizer } from "./grok-speech"
import { findHex, hex } from "./hex"
import { keyOf } from "./lists"
import type { LocalConfig } from "./local"
import { openaiRecognizer, openaiSpeaker } from "./openai"
import { kept } from "./preview"
import { qwenSpeakers, type QwenVoice } from "./qwen"
import { KEYTERMS } from "./realtime"
import { whisper, type Recognizer } from "./recognize"
import type { Speaker } from "./speak"
import { systemSpeaker } from "./system-voice"
import { remoteSpeaker } from "./tts-service"

type Context = Plugin.Context

export function recognizerOf(ctx: Context, entry: Recognition, keyterms: readonly string[] = []): Recognizer {
  switch (entry.kind) {
    case "grok":
      return grokRecognizer(ctx, entry.name, entry, [...KEYTERMS, ...keyterms])
    case "hex": {
      const each = hex({ program: entry.program })
      return {
        name: entry.name,
        check: (signal) => each.check(signal),
        recognize: (audio, options) => each.recognize(audio, options),
      }
    }
    case "whisper":
      return { ...whisper(entry.url), name: entry.name }
    case "openai":
      return openaiRecognizer(entry.name, { url: entry.url, model: entry.model, key: () => keyOf(ctx, entry) })
  }
}

/** What the Qwen service of this checkout is to speak an entry from; nothing for other entries. */
export function qwenVoiceOf(entry: Speech): QwenVoice | undefined {
  if (entry.kind === "qwen") return { name: entry.name, config: entry }
  if (entry.kind !== "voice" && entry.kind !== "speaker") return undefined
  const {
    model,
    problem,
    code: _code,
    value: _value,
    ...reference
  } = entry.found ?? { problem: "this voice was not looked for" }
  if (problem || !model) return { name: entry.name, problem }
  return { name: entry.name, config: { ...(reference as { refAudio: string; refText: string }), model } }
}

/** Speakers for these entries, in their order. */
export function speakersOf(ctx: Context, entries: Speech[]): Speaker[] {
  const local = entries.map(qwenVoiceOf)
  const spoken = qwenSpeakers(local.filter((voice) => voice !== undefined))
  return entries.map((entry, index) => (local[index] ? spoken.shift()! : speakerOf(ctx, entry)))
}

export function speakerOf(ctx: Context, entry: Speech): Speaker {
  switch (entry.kind) {
    case "qwen":
    case "voice":
    case "speaker":
      return qwenSpeakers([qwenVoiceOf(entry)!])[0]
    case "remote":
      return remoteSpeaker(entry.name, entry.url, () => keyOf(ctx, entry), entry.voice)
    case "openai":
      return openaiSpeaker(entry.name, {
        url: entry.url,
        model: entry.model,
        voice: entry.voice,
        key: () => keyOf(ctx, entry),
      })
    case "elevenlabs":
      return elevenLabsSpeaker(entry.name, {
        ...entry,
        key: () => keyOf(ctx, { ...entry, integration: entry.integration ?? ELEVENLABS.integration }),
      })
  }
}

/** What an entry is spoken from: a change of anything else, such as its name, keeps its speaker. */
/** What an entry is made from. Stored lists have their keys in another order than the options'. */
const sourceOf = ({ name: _name, about: _about, enabled: _enabled, ...source }: Speech) =>
  JSON.stringify(source, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b)))
      : value,
  )

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** The entry's own speaker: closing it is for the voices to do. */
const lent = ({ id, speaker }: { id: string; speaker: Speaker }): Speaker => ({ ...speaker, id, close() {} })

/** Which voice says the sentences of a call, and what is on the way to take its place. */
export interface VoiceState {
  id?: string
  name?: string
  /** The one chosen, while its model is loaded. */
  loading?: { id: string; name: string }
  /** The one that did not load, told once. */
  failed?: { id: string; name: string; reason: string }
}

/**
 * The speakers of the voices as the lists have them, one for each, made together so that those
 * of one model share its process. Only the chosen one is loaded. A voice of another model that
 * is chosen while one is in use takes its place when it is loaded; until then the old one goes
 * on, and then its model is closed. The lists may change while it is in use.
 */
export function voicesOf(
  ctx: Context,
  lists: Filed,
  system: () => Speaker | undefined = systemSpeaker,
  changed: (state: VoiceState) => void = () => {},
) {
  let current = lists.speech
  const made = new Map<string, { source: string; speaker: Speaker }>()
  /** Replaced or done with, and closed when no text is being said. */
  let retired: Speaker[] = []
  let used: { id: string; source: string; speaker: Speaker } | undefined
  let loading: { id: string; source: string; speaker: Speaker; stop: AbortController } | undefined
  /** The texts being said, and the voices being tried among them. */
  let texts = 0
  const tried: string[] = []
  /** Stopped with the voices: what is being made ready ahead of being used. */
  let warming = new AbortController()
  let fallback: Speaker | undefined
  let standIn = lists.systemVoice !== false

  const flush = () => {
    if (texts) return
    retired = retired.filter((speaker) => speaker === used?.speaker || (speaker.close(), false))
  }

  const speakerFor = (id: string) => {
    const entry = current.find((each) => each.id === id)
    if (!entry) return undefined
    const have = made.get(id)
    if (have?.source === sourceOf(entry)) return have.speaker
    // All that are missing at once, the chosen one first: a service loads the first of its voices.
    const first = chosen(current)
    const missing = current
      .filter((each) => made.get(each.id)?.source !== sourceOf(each))
      .toSorted((a, b) => Number(b === first) - Number(a === first))
    const speakers = speakersOf(ctx, missing)
    for (const [index, each] of missing.entries()) {
      // One that is replaced would keep its service running, and the model in memory.
      const old = made.get(each.id)?.speaker
      if (old) retired.push(old)
      made.set(each.id, { source: sourceOf(each), speaker: speakers[index] })
    }
    flush()
    return made.get(id)!.speaker
  }

  /** Retires every voice whose model nothing needs now. */
  const sweep = () => {
    const needed = new Set(
      [used?.speaker, loading?.speaker, ...tried.map((id) => made.get(id)?.speaker)].map((each) => each?.service),
    )
    for (const [id, { speaker }] of made) {
      if (!speaker.service || needed.has(speaker.service)) continue
      made.delete(id)
      retired.push(speaker)
    }
    flush()
  }

  const nameOfEntry = (id: string) => made.get(id)?.speaker.name ?? (used?.id === id ? used.speaker.name : id)

  const tell = (failed?: VoiceState["failed"]) =>
    changed({
      ...(used ? { id: used.id, name: used.speaker.name } : {}),
      ...(loading ? { loading: { id: loading.id, name: loading.speaker.name } } : {}),
      ...(failed ? { failed } : {}),
    })

  const take = () => {
    const entry = chosen(current)
    const speaker = entry?.id === undefined ? undefined : speakerFor(entry.id)
    used = speaker && { id: entry!.id!, source: sourceOf(entry!), speaker }
  }

  /** Makes the one that `loading` is ready, and has it take over unless another choice came first. */
  const load = async (next: NonNullable<typeof loading>) => {
    const { speaker, stop } = next
    try {
      await (speaker.warm ?? speaker.prepare)(stop.signal)
    } catch (cause) {
      if (loading !== next || stop.signal.aborted) return
      const failed = { id: next.id, name: nameOfEntry(next.id), reason: reasonOf(cause) }
      loading = undefined
      sweep()
      return tell(failed)
    }
    if (loading !== next) return
    loading = undefined
    used = next
    sweep()
    tell()
  }

  return {
    /** The voice in use, and after it the system's, where that may stand in. */
    speakers(): Speaker[] {
      if (!used) take()
      if (standIn) fallback ??= system()
      return [used && lent(used), standIn ? fallback : undefined].filter((each) => each !== undefined)
    },
    speaker: speakerFor,
    /** Loads nothing: the chosen voice is only made, so that what has its model keeps it. */
    claim() {
      const id = chosen(current)?.id
      const own = id === undefined ? undefined : speakerFor(id)
      if (!own) return
      // Those of another model are let go of: whoever else holds that model decides about it.
      for (const [key, { speaker }] of made) {
        if (!speaker.service || speaker.service === own.service) continue
        made.delete(key)
        speaker.close()
      }
    },
    /**
     * What `speakers` or a voice being tried has handed out is in use until the returned
     * function is called: nothing of it is closed before that.
     */
    hold(preview?: string) {
      texts++
      if (preview !== undefined) tried.push(preview)
      let held = true
      return () => {
        if (!held) return
        held = false
        texts--
        if (preview !== undefined) tried.splice(tried.indexOf(preview), 1)
        if (used) sweep()
        else flush()
      }
    },
    /** A voice to be tried: what it said the first time is kept. */
    preview(id: string) {
      const entry = current.find((each) => each.id === id)
      const speaker = entry && speakerFor(id)
      return speaker && kept(lent({ id, speaker }), entry)
    },
    update(next: Filed) {
      current = next.speech
      standIn = next.systemVoice !== false
      // Nothing has been asked of a voice: whatever is chosen when it is, is the one.
      if (!used) return
      const before = { id: used.id, loading: loading?.id }
      const entry = chosen(current)
      const source = entry && sourceOf(entry)
      if (entry && loading?.id === entry.id && loading.source === source) return
      loading?.stop.abort()
      loading = undefined
      if (!entry?.id) used = undefined
      else if (used.id !== entry.id || used.source !== source) {
        const speaker = speakerFor(entry.id)!
        const to = { id: entry.id, source: source!, speaker }
        // One of this computer that needs another process, unless it only cannot be spoken.
        const slow =
          speaker.service && speaker.service !== used.speaker.service && (speaker.warm || used.id !== entry.id)
        if (slow) {
          loading = { ...to, stop: new AbortController() }
          void load(loading)
        } else {
          const held = used
          used = to
          // One that cannot be made ready gives its place back.
          void speaker.warm?.(warming.signal).catch((cause: unknown) => {
            if (used !== to || warming.signal.aborted) return
            const old = speakerFor(held.id)
            used = old && { ...held, speaker: old }
            sweep()
            tell({ id: to.id, name: nameOfEntry(to.id), reason: reasonOf(cause) })
          })
        }
      }
      sweep()
      if (used?.id !== before.id || loading?.id !== before.loading) tell()
    },
    close() {
      loading?.stop.abort()
      loading = undefined
      warming.abort()
      warming = new AbortController()
      for (const { speaker } of made.values()) speaker.close()
      for (const speaker of retired) speaker.close()
      made.clear()
      retired = []
      used = undefined
      texts = 0
      tried.length = 0
    },
  }
}

/**
 * The speaker of one entry, made among all that share its model, as a call makes them, so that
 * a call that begins can take over the process.
 */
export function speakerAmong(ctx: Context, lists: Filed, id: string): Speaker {
  const voices = voicesOf(ctx, lists, () => undefined)
  return { ...voices.speaker(id)!, id, close: () => voices.close() }
}

export type Voices = ReturnType<typeof voicesOf>

/** Why the local engine cannot be set up from these lists, if it cannot. */
export function notSetUp(lists: Filed) {
  if (!chosen(lists.recognition)) return "No speech recognition is set up."
  return undefined
}

/**
 * The recognizers a call would listen with: the chosen one. A service elsewhere can be out of
 * reach or of quota at any sentence: the others of the list stand in, those of this computer first.
 */
export function listeners(entries: readonly Recognition[]): Recognition[] {
  const entry = chosen(entries)
  if (!entry) return []
  if (entry.kind !== "grok") return [entry]
  const others = entries.filter((each) => each.kind !== "grok")
  return [entry, ...others.toSorted((a, b) => Number(b.kind === "hex") - Number(a.kind === "hex"))]
}

/** What to set up where none of them can listen: told by the chosen one. */
export function hearingLack(lists: Filed): Lack {
  const entry = chosen(lists.recognition)
  if (!entry) return "noRecognizer"
  if (entry.kind === "grok") return "grokHears"
  if (entry.kind !== "hex") return "server"
  if (findHex(entry.program)) return "hexFailed"
  return entry.program ? "hexPath" : "hexMissing"
}

/** The local engine as the lists set it up; nothing when they do not. */
export function localConfig(
  ctx: Context,
  lists: Filed,
  detector: LocalConfig["detector"],
  names?: DefaultNames,
  changed?: (state: VoiceState) => void,
  keyterms?: readonly string[],
) {
  if (notSetUp(lists)) return undefined
  let current = lists
  const voices = voicesOf(ctx, lists, () => systemSpeaker({ name: names?.system }), changed)
  /** By what an entry says, so that one that is unchanged keeps what it has found out. */
  const made = new Map<string, Recognizer>()
  const recognizerFor = (entry: Recognition) => {
    const key = JSON.stringify({ ...entry, enabled: true })
    const have = made.get(key) ?? recognizerOf(ctx, entry, keyterms)
    made.set(key, have)
    return have
  }
  return {
    recognizers: () => listeners(current.recognition).map(recognizerFor),
    speakers: () => voices.speakers(),
    speaker: (id: string) => voices.preview(id),
    hold: (preview?: string) => voices.hold(preview),
    claim: () => voices.claim(),
    /** The lists were changed while the call is on. */
    update(next: Filed) {
      current = next
      voices.update(next)
    },
    close: () => voices.close(),
    detector,
  } satisfies LocalConfig & Record<string, unknown>
}

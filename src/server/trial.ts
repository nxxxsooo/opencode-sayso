/**
 * Asking one entry of a list, as it is written, whether it can be used, and hearing a speaker.
 * Only a press of a button comes here: a test may call a service that is paid for.
 */
import { rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import type { Plugin } from "@opencode/plugin"

import { chosen, filled, type Filed, type Lack, type Speech } from "../shared/entries"
import type { Trial } from "../shared/rpc"
import { resolveAuth } from "./auth"
import { silero } from "./detector"
import { hearingLack, listeners, localConfig, notSetUp, qwenVoiceOf, recognizerOf, speakerOf } from "./kinds"
import { firstSpeaker } from "./local"
import { wav } from "./pcm"
import { missing } from "./qwen"
import { DEFAULT_BASE_URL, DEFAULT_MODEL, DEFAULT_VOICE, connectGrok, realtimeURL, redact } from "./realtime"
import { usable } from "./recognize"
import type { Speaker } from "./speak"
import { systemSpeaker } from "./system-voice"

type Context = Plugin.Context
type Detector = "silero" | "loudness"

export const TRIAL = {
  /** How long a recognizer or a connection has, in milliseconds. */
  reach: 10_000,
  /** How long a speaker has to be ready and to say the sentence. */
  speak: 45_000,
  sentence: "你好，这是语音测试。Hello, this is a voice test.",
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

async function timed(run: () => Promise<Partial<Trial> | void>): Promise<Trial> {
  const began = Date.now()
  try {
    const found = await run()
    return { ready: true, ...found, ms: Date.now() - began }
  } catch (cause) {
    return { ready: false, reason: reasonOf(cause), ms: Date.now() - began }
  }
}

export const detectorState = (detector: Detector) =>
  timed(async () => {
    if (detector === "loudness") return
    const loaded = await silero()
    loaded.close?.()
  })

/** Half a second of silence: enough to show that a recognizer answers. */
const silence = () => wav(new Uint8Array(24_000))

/** The sound of the sentence, and how long its first piece took. */
async function sentence(speaker: Speaker) {
  const signal = AbortSignal.timeout(TRIAL.speak)
  await speaker.prepare(signal)
  const began = Date.now()
  const pieces: Uint8Array[] = []
  let firstSound: number | undefined
  for await (const piece of speaker.speak(TRIAL.sentence, { signal })) {
    firstSound ??= Date.now() - began
    pieces.push(piece)
  }
  if (firstSound === undefined) throw new Error("it sent no sound")
  return { firstSound, pcm: Buffer.concat(pieces) }
}

async function engine(ctx: Context, lists: Filed, detector: Detector, value: Filed["engines"][number]) {
  if (value.kind === "local") {
    // Whether it works is asked of the chosen voice itself.
    const config = localConfig(ctx, { ...lists, systemVoice: false }, detector)
    if (!config) throw new Error(notSetUp(lists))
    const speakers = config.speakers()
    const signal = AbortSignal.timeout(TRIAL.speak)
    try {
      await Promise.all([
        usable(config.recognizers(), AbortSignal.timeout(TRIAL.reach)),
        firstSpeaker(speakers, signal),
      ])
    } finally {
      speakers.forEach((speaker) => speaker.close())
      config.close()
    }
    return
  }
  const auth = await resolveAuth(ctx, value)
  if (!auth.ok) throw new Error(auth.reason)
  try {
    const up = await connectGrok({
      url: realtimeURL(value.baseURL ?? DEFAULT_BASE_URL, value.model ?? DEFAULT_MODEL),
      key: auth.keys[0].key,
      secrets: auth.keys.map((each) => each.key),
      fallbackVoice: value.fallbackVoice ?? DEFAULT_VOICE,
      signal: AbortSignal.timeout(TRIAL.reach),
      session: { voice: value.voice ?? DEFAULT_VOICE, instructions: "", tools: [], speed: 1, language: "auto" },
    })
    up.close()
  } catch (cause) {
    // The cause would carry the key with it.
    // oxlint-disable-next-line preserve-caught-error
    throw new Error(auth.keys.reduce((text, each) => redact(text, each.key), reasonOf(cause)))
  }
}

export type TrialOf =
  | { list: "engines"; value: unknown }
  | { list: "recognition"; value: unknown }
  | { list: "speech"; value: unknown }

export function testEntry(ctx: Context, detector: Detector, lists: Filed, entry: TrialOf): Promise<Trial> {
  return timed(async () => {
    const [value] = filled({ engines: [], recognition: [], speech: [], [entry.list]: [entry.value] } as never)[
      entry.list
    ]
    if (entry.list === "engines") return engine(ctx, lists, detector, value as Filed["engines"][number])
    if (entry.list === "recognition") {
      const recognizer = recognizerOf(ctx, value as Filed["recognition"][number])
      const signal = AbortSignal.timeout(TRIAL.reach)
      await recognizer.recognize(silence(), { language: "auto", signal })
      return
    }
    const speaker = speakerOf(ctx, value as Speech)
    try {
      if (speaker.check) return await speaker.check(AbortSignal.timeout(TRIAL.reach))
      return { firstSound: (await sentence(speaker)).firstSound }
    } finally {
      speaker.close()
    }
  })
}

/**
 * What can be told of each entry without calling a service that is paid for and without making
 * one say anything: "list:id" to ready, or to why not. An entry that only a try would tell of is left out.
 */
export async function statesOf(ctx: Context, lists: Filed, system: () => unknown = systemSpeaker) {
  const states: Record<string, { ready: boolean; reason?: string; lack?: Lack }> = {}
  const look = async (key: string, run: () => unknown) => {
    try {
      await run()
      states[key] = { ready: true }
    } catch (cause) {
      states[key] = { ready: false, reason: reasonOf(cause) }
    }
  }
  const engines = lists.engines.filter((entry) => entry.kind === "grok")
  await Promise.all([
    ...engines.map((entry) =>
      look(`engines:${entry.id}`, async () => {
        const auth = await resolveAuth(ctx, entry)
        if (!auth.ok) throw new Error(auth.reason)
      }),
    ),
    ...lists.recognition
      .filter((entry) => entry.kind !== "openai")
      .map((entry) =>
        look(`recognition:${entry.id}`, () => recognizerOf(ctx, entry).check(AbortSignal.timeout(TRIAL.reach))),
      ),
    ...lists.speech
      .filter((entry) => entry.kind !== "openai")
      .map((entry) =>
        look(`speech:${entry.id}`, async () => {
          // Starting it would load the model; that its files are there is what can be told cheaply.
          const local = qwenVoiceOf(entry)
          if (local) {
            const why = local.problem ?? missing(local.config!)
            if (why) throw new Error(why)
            return
          }
          const speaker = speakerOf(ctx, entry)
          const signal = AbortSignal.timeout(TRIAL.reach)
          await (speaker.check ? speaker.check(signal) : speaker.prepare(signal))
        }),
      ),
  ])
  // What the local engine can do is told by what was just found of its parts: nothing is asked
  // twice. An entry that only a try would tell of counts as able.
  for (const entry of lists.engines) {
    if (entry.kind !== "local") continue
    const heard = listeners(lists.recognition).map((each) => states[`recognition:${each.id}`])
    const voice = chosen(lists.speech)
    const read =
      (voice && states[`speech:${voice.id}`]?.ready !== false) || (lists.systemVoice !== false && Boolean(system()))
    if (!heard.some((state) => state?.ready !== false))
      states[`engines:${entry.id}`] = {
        ready: false,
        reason: heard[0]?.reason ?? notSetUp(lists),
        lack: hearingLack(lists),
      }
    else states[`engines:${entry.id}`] = read ? { ready: true } : { ready: false, lack: "noVoice" }
  }
  return states
}

/** Plays a WAV file on this computer's speaker with what its system has. */
export async function playFile(file: string) {
  const players =
    process.platform === "darwin"
      ? [["afplay", file]]
      : process.platform === "win32"
        ? [
            [
              "powershell",
              "-NoProfile",
              "-Command",
              `(New-Object Media.SoundPlayer '${file.replaceAll("'", "''")}').PlaySync()`,
            ],
          ]
        : [
            ["paplay", file],
            ["aplay", "-q", file],
          ]
  const player = players.find(([program]) => Bun.which(program))
  if (!player) throw new Error("no program to play sound with was found")
  const code = await Bun.spawn(player, { stdout: "ignore", stderr: "ignore" }).exited
  if (code !== 0) throw new Error(`${player[0]} ended with code ${code}`)
}

export function playEntry(ctx: Context, value: unknown, play: (file: string) => Promise<void> = playFile) {
  return timed(async () => {
    const [entry] = filled({ engines: [], recognition: [], speech: [value] } as never).speech
    const speaker = speakerOf(ctx, entry)
    const file = path.join(os.tmpdir(), `opencode-sayso-play-${crypto.randomUUID()}.wav`)
    try {
      const { firstSound, pcm } = await sentence(speaker)
      await writeFile(file, wav(pcm), { mode: 0o600 })
      await play(file)
      return { firstSound }
    } finally {
      speaker.close()
      await rm(file, { force: true })
    }
  })
}

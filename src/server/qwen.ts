/**
 * The speech service of this checkout (`local/tts_server.py`), started when it is first
 * needed and ended with the call. It speaks with a Qwen3-TTS or a Drama 3 model.
 */
import { existsSync } from "node:fs"
import path from "node:path"

import { familyOf } from "./model"
import { ConnectError } from "./realtime"
import type { Speaker } from "./speak"
import { health, prepareAt, speakAt } from "./tts-service"

const ROOT = path.resolve(import.meta.dir, "..", "..")

export const QWEN = {
  /** How long the service has to load its model. */
  load: 30_000,
  /** And to load a Drama 3 model, whose weights are some ten times as large. */
  loadDrama: 55_000,
}

export interface QwenConfig {
  model: string
  /** A recording of the voice and what is said in it, for a model that reads by reference. */
  refAudio: string
  refText: string
  /** In their place, a speaker of a trained model. */
  speaker?: string
  python?: string
}

export const pythonFor = (config: Pick<QwenConfig, "python">) =>
  config.python ??
  path.join(ROOT, "local", ".venv", ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]))

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const cannot = (why: string) => new ConnectError(`The local text-to-speech service did not start: ${why}`)

/** What of it is not there, told before a process is started for nothing. */
export function missing(config: QwenConfig) {
  const files = config.speaker ? [] : [config.refAudio, config.refText]
  const absent = [pythonFor(config), ...files].find((file) => !existsSync(file))
  return absent && `there is no file ${absent}`
}

/** Starts the service with these references on one model, and waits until it is loaded. */
async function start([config, ...others]: QwenConfig[], signal: AbortSignal) {
  let child: Bun.Subprocess<"pipe", "pipe", "pipe">
  try {
    child = Bun.spawn(
      [
        pythonFor(config),
        path.join(ROOT, "local", "tts_server.py"),
        "--model",
        config.model,
        // The first is the service's "default"; the others are asked for by name.
        ...(config.speaker
          ? ["--speaker", "default", config.speaker]
          : ["--ref-audio", config.refAudio, "--ref-text-file", config.refText]),
        ...others.flatMap((each, index) =>
          each.speaker
            ? ["--speaker", `v${index + 1}`, each.speaker]
            : ["--voice", `v${index + 1}`, each.refAudio, each.refText],
        ),
        "--port",
        "0",
      ],
      // The token is for a service run for other machines: this one is the call's own.
      { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, OPENCODE_SAYSO_TTS_TOKEN: undefined } },
    )
  } catch (cause) {
    throw cannot(reasonOf(cause))
  }
  const stop = () => {
    void child.stdin.end()
    child.kill()
  }
  /** The last line it wrote about itself, to say why it failed. It has to be read for it to go on. */
  let said = ""
  const drain = async (stream: ReadableStream<Uint8Array>, keep: boolean) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) {
      if (keep) said = decoder.decode(chunk).trim().split("\n").pop()?.slice(0, 200) || said
    }
  }
  void drain(child.stderr, true).catch(() => undefined)
  const budget = familyOf(config.model) === "drama3" ? QWEN.loadDrama : QWEN.load
  const deadline = AbortSignal.any([AbortSignal.timeout(budget), signal])
  deadline.addEventListener("abort", stop)
  try {
    if (signal.aborted) throw new Error("cancelled")
    const reader = child.stdout.getReader()
    let first = ""
    while (!first.includes("\n")) {
      // oxlint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read()
      if (done) throw new Error(said || "it ended at once")
      first += new TextDecoder().decode(value)
    }
    reader.releaseLock()
    void drain(child.stdout, false).catch(() => undefined)
    const { port } = JSON.parse(first.slice(0, first.indexOf("\n"))) as { port: number }
    const url = `http://127.0.0.1:${port}`
    for (;;) {
      if (child.exitCode !== null || deadline.aborted) throw new Error(said || "it ended while loading")
      // oxlint-disable-next-line no-await-in-loop
      const state = await health(url, deadline)
      if (state.error) throw new Error(state.error)
      if (state.ready) {
        deadline.removeEventListener("abort", stop)
        return { url, child, stop, said: () => said }
      }
      // oxlint-disable-next-line no-await-in-loop
      await Bun.sleep(200)
    }
  } catch (cause) {
    stop()
    if (signal.aborted) throw new ConnectError("The call was cancelled")
    throw cannot(deadline.aborted ? `it was not ready after ${budget / 1000} seconds` : reasonOf(cause))
  }
}

export interface QwenVoice {
  name: string
  /** Missing for a voice that cannot be spoken, which `problem` tells why. */
  config?: QwenConfig
  problem?: string
}

/** The load that is under way: how many wait for it, and what gives it up. */
const freshLoad = () => ({ stop: new AbortController(), waiting: 0, over: false })

/** One process for these references of one model, ended when the last that uses it is closed. */
function service(configs: QwenConfig[], forgotten: () => void) {
  let running: ReturnType<typeof start> | undefined
  let users = 0
  /** Ends a service that is still loading. */
  const closing = new AbortController()

  let load = freshLoad()

  const begin = () => {
    const mine = freshLoad()
    load = mine
    const next = start(configs, AbortSignal.any([mine.stop.signal, closing.signal]))
    running = next
    const forget = () => {
      if (running === next) running = undefined
    }
    // One that failed, or has ended since, is started again when next asked for.
    const over = async () => {
      try {
        const up = await next
        mine.over = true
        await up.child.exited
      } catch {
        mine.over = true
      }
      forget()
    }
    void over()
    return next
  }

  return {
    join: () => void users++,
    /** A load is given up only when nobody waits for it any more: a call may share a preview's. */
    ensure(signal: AbortSignal) {
      if (signal.aborted) return Promise.reject(new ConnectError("The call was cancelled"))
      const next = running ?? begin()
      const mine = load
      mine.waiting++
      let stop: () => void
      const cancelled = new Promise<never>((_, reject) => {
        stop = () => {
          if (--mine.waiting === 0 && !mine.over) {
            running = undefined
            mine.stop.abort()
          }
          reject(new ConnectError("The call was cancelled"))
        }
        signal.addEventListener("abort", stop, { once: true })
      })
      return Promise.race([next, cancelled]).finally(() => signal.removeEventListener("abort", stop))
    },
    leave() {
      if (--users) return
      forgotten()
      closing.abort()
      void running?.then((up) => up.stop()).catch(() => undefined)
    },
  }
}

/** The services in use, so that what one has loaded serves another that asks for the same. */
const services = new Map<string, ReturnType<typeof service>>()

function serviceFor(configs: QwenConfig[]) {
  const key = JSON.stringify([pythonFor(configs[0]), configs])
  let found = services.get(key)
  if (!found) {
    found = service(configs, () => services.delete(key))
    services.set(key, found)
  }
  return found
}

/** A speaker for each, in their order. Those that share a model share the process that holds it. */
export function qwenSpeakers(voices: QwenVoice[]): Speaker[] {
  const why = voices.map((voice) => voice.problem ?? (voice.config ? missing(voice.config) : "it is not set up"))
  const modelOf = ({ config }: QwenVoice) => JSON.stringify([config && pythonFor(config), config?.model])
  const groups = new Map<string, QwenConfig[]>()
  const at = voices.map((voice, index) => {
    if (why[index]) return 0
    const key = modelOf(voice)
    if (!groups.has(key)) groups.set(key, [])
    return groups.get(key)!.push(voice.config!) - 1
  })
  const shared = new Map([...groups].map(([key, configs]) => [key, serviceFor(configs)]))
  return voices.map((voice, index): Speaker => {
    if (why[index]) {
      const fail = () => Promise.reject(cannot(why[index]!))
      return {
        name: voice.name,
        service: {},
        prepare: fail,
        async *speak() {
          yield await fail()
        },
        close() {},
      }
    }
    const up = shared.get(modelOf(voice))!
    const place = at[index]
    up.join()
    let closed = false
    const ensure = (signal: AbortSignal) =>
      closed ? Promise.reject(new ConnectError("The call was cancelled")) : up.ensure(signal)
    return {
      name: voice.name,
      service: up,
      prepare: async (signal) => void (await ensure(signal)),
      async warm(signal) {
        const { url } = await ensure(signal)
        await prepareAt(url, place ? `v${place}` : "default", signal)
      },
      async *speak(text, { signal }) {
        const { url, child, said } = await ensure(signal)
        try {
          yield* speakAt(url, text, signal, undefined, place ? `v${place}` : undefined)
        } catch (cause) {
          // Why it died says more than the broken connection does.
          if (!signal.aborted && (child.exitCode !== null || (await Bun.sleep(50), child.exitCode !== null)))
            throw new Error(said() || `it stopped with exit code ${child.exitCode}`, { cause })
          throw cause
        }
      },
      close() {
        if (closed) return
        closed = true
        up.leave()
      },
    }
  })
}

export const qwenSpeaker = (name: string, config: QwenConfig) => qwenSpeakers([{ name, config }])[0]

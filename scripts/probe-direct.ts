/**
 * What Grok's voice service can do without its model, asked of the real service in one short
 * connection and two plain requests:
 *
 *   bun scripts/probe-direct.ts [--connection <label>] [--out <dir>] [--dry]
 *
 * - whether a realtime session can transcribe speech without answering it: server-side speech
 *   detection with `create_response: false`, and no detection at all with a manual commit;
 * - `force_message`: whether it passes the gateway, whether the model runs, how soon it is
 *   heard, whether speech interrupts it, and whether the model knows afterwards what it said;
 * - whether voice, speed, language hint and key terms change within a session;
 * - the plain text-to-speech and speech-to-text endpoints, with the same text and audio.
 *
 * The microphone is synthesized speech (macOS `say`) sent at the pace of a real one. Every
 * event is written to the output directory without its audio. The key is read from OpenCode's
 * own database, goes only to the endpoint given, and is never written or printed.
 *
 * `--dry` runs against a stand-in in this process, to check the script itself.
 */
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"

import { DEFAULT_BASE_URL } from "../src/server/realtime"

const ROOT = path.resolve(import.meta.dir, "..")
const RATE = 24_000
const CHUNK_MS = 100
const KEYTERMS = ["OpenCode", "Grok", "会话", "插件"]

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    out: { type: "string", default: path.join(ROOT, "e2e-output") },
    url: { type: "string", default: process.env.OPENCODE_SAYSO_BASE_URL ?? DEFAULT_BASE_URL },
    connection: { type: "string" },
    model: { type: "string", default: "grok-voice-latest" },
    say: { type: "string", default: "Tingting" },
    "say-english": { type: "string", default: "Samantha" },
    dry: { type: "boolean", default: false },
  },
})

type Json = Record<string, unknown>

const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-")
const out = path.join(values.out, `probe-${stamp}`)
const scratch = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-probe-"))
mkdirSync(out, { recursive: true })

function loadKey() {
  if (values.dry) return "dry"
  const home = path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "opencode")
  const candidates = readdirSync(home)
    .filter((name) => /^opencode.*\.db$/.test(name))
    .map((name) => path.join(home, name))
    .toSorted((a, b) => statSync(b).size - statSync(a).size)
  for (const candidate of candidates) {
    const source = new Database(candidate, { readonly: true })
    try {
      const row = source
        .query(
          "select value from credential where integration_id = 'xai' and (?1 is null or label = ?1) order by active desc",
        )
        .get(values.connection ?? null) as { value: string } | null
      const key = row && (JSON.parse(row.value) as { key?: string }).key
      if (key) return key
    } catch {
      // Not a database with connections in it.
    } finally {
      source.close()
    }
  }
  throw new Error(`No xAI API key connection${values.connection ? ` labelled "${values.connection}"` : ""}`)
}

const key = loadKey()
const scrub = (text: string) => (values.dry ? text : text.replaceAll(key, "[key]"))

// --- Speech for the microphone -------------------------------------------------------------

const silence = (seconds: number) => new Int16Array(Math.round(seconds * RATE))

/** One stretch of speech; English terms inside Chinese are spoken by an English voice. */
async function clip(text: string, name: string) {
  const parts = text.match(/[A-Za-z][A-Za-z0-9 ._-]*[A-Za-z0-9]|[A-Za-z]|[^A-Za-z]+/g) ?? []
  const clips: Int16Array[] = []
  for (const [index, part] of parts.entries()) {
    if (!/[\p{L}\p{N}]/u.test(part)) continue
    const aiff = path.join(scratch, `${name}-${index}.aiff`)
    const raw = path.join(scratch, `${name}-${index}.pcm`)
    const speaker = /^[A-Za-z]/.test(part) ? values["say-english"] : values.say
    // One at a time: each uses the speech synthesizer.
    // oxlint-disable-next-line no-await-in-loop
    await Bun.$`say -v ${speaker} -o ${aiff} ${part.replaceAll(".", " dot ")}`.quiet()
    // oxlint-disable-next-line no-await-in-loop
    await Bun.$`ffmpeg -y -loglevel error -i ${aiff} -ar ${RATE} -ac 1 -f s16le ${raw}`.quiet()
    const bytes = readFileSync(raw)
    const samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2))
    // The words and a breath around them, not the synthesizer's long silences.
    let first = 0
    let last = samples.length - 1
    while (first < samples.length && Math.abs(samples[first]) < 300) first++
    while (last > first && Math.abs(samples[last]) < 300) last--
    if (first >= last) continue
    clips.push(
      samples.slice(Math.max(0, first - Math.round(0.03 * RATE)), last + Math.round(0.06 * RATE)),
      silence(0.06),
    )
  }
  return join(clips)
}

function join(clips: readonly Int16Array[]) {
  const all = new Int16Array(clips.reduce((sum, item) => sum + item.length, 0))
  let at = 0
  for (const item of clips) {
    all.set(item, at)
    at += item.length
  }
  return all
}

/** Speech with pauses in it: strings are spoken, numbers are seconds of silence. */
async function utterance(name: string, parts: readonly (string | number)[]) {
  const clips: Int16Array[] = []
  for (const [index, part] of parts.entries())
    // oxlint-disable-next-line no-await-in-loop
    clips.push(typeof part === "number" ? silence(part) : await clip(part, `${name}-${index}`))
  return join(clips)
}

function wav(samples: Int16Array) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  const header = Buffer.alloc(44)
  header.write("RIFF", 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(RATE, 24)
  header.writeUInt32LE(RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

/** The median pitch of the voiced parts, in Hz: enough to tell one voice from another. */
function pitch(samples: Int16Array) {
  const frame = Math.round(0.04 * RATE)
  const found: number[] = []
  for (let start = 0; start + frame * 2 < samples.length; start += frame) {
    let energy = 0
    for (let index = 0; index < frame; index++) energy += samples[start + index] ** 2
    if (Math.sqrt(energy / frame) < 800) continue
    let best = 0
    let bestLag = 0
    for (let lag = Math.round(RATE / 400); lag <= Math.round(RATE / 70); lag++) {
      let sum = 0
      let other = 0
      for (let index = 0; index < frame; index++) {
        sum += samples[start + index] * samples[start + index + lag]
        other += samples[start + index + lag] ** 2
      }
      const score = sum / Math.sqrt(energy * other || 1)
      if (score > best) {
        best = score
        bestLag = lag
      }
    }
    if (best > 0.6) found.push(RATE / bestLag)
  }
  return found.length ? Math.round(found.toSorted((a, b) => a - b)[Math.floor(found.length / 2)]) : undefined
}

// --- The stand-in for --dry ----------------------------------------------------------------

function standIn() {
  let response = 0
  const speak = (socket: { send(text: string): void }, text: string) => {
    const id = `resp_${++response}`
    socket.send(JSON.stringify({ type: "response.created", response: { id } }))
    socket.send(
      JSON.stringify({
        type: "response.output_audio.delta",
        response_id: id,
        item_id: `item_${response}`,
        delta: Buffer.alloc(RATE).toString("base64"),
      }),
    )
    socket.send(
      JSON.stringify({ type: "response.output_audio_transcript.done", item_id: `item_${response}`, transcript: text }),
    )
    socket.send(JSON.stringify({ type: "response.done", response: { id, status: "completed", usage: {} } }))
  }
  const server = Bun.serve({
    port: 0,
    fetch(request, self) {
      return self.upgrade(request) ? undefined : new Response("stand-in", { status: 404 })
    },
    websocket: {
      open(socket) {
        socket.send(JSON.stringify({ type: "session.created", session: {} }))
      },
      message(socket, raw) {
        const event = JSON.parse(String(raw)) as Json
        if (event.type === "session.update")
          socket.send(JSON.stringify({ type: "session.updated", session: event.session }))
        if (event.type === "input_audio_buffer.commit") {
          socket.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "user_1" }))
          socket.send(
            JSON.stringify({
              type: "conversation.item.input_audio_transcription.completed",
              item_id: "user_1",
              transcript: "stand-in",
            }),
          )
        }
        if (event.type === "conversation.item.create") {
          const item = event.item as Json
          if (item.type === "force_message") speak(socket, "stand-in")
        }
        if (event.type === "response.create") speak(socket, "stand-in")
      },
    },
  })
  return { url: `http://localhost:${server.port}/v1`, stop: () => server.stop(true) }
}

// --- The connection ------------------------------------------------------------------------

interface Seen extends Json {
  t: number
  type: string
}

const fake = values.dry ? standIn() : undefined
const base = (fake?.url ?? values.url).replace(/\/+$/, "")
const started = performance.now()
const now = () => Math.round(performance.now() - started)
const events: Seen[] = []
const waiting = new Set<() => void>()
const lines: string[] = []
/** Sound of each response, as it arrived. */
const sound = new Map<string, { first: number; last: number; chunks: Buffer[] }>()
const summary: Json = { endpoint: new URL(base).host, model: values.model, dry: values.dry }

function record(event: Json) {
  const entry = { t: now(), ...event } as Seen
  events.push(entry)
  lines.push(scrub(JSON.stringify(entry)))
  for (const wake of Array.from(waiting)) wake()
}

const mark = (name: string, detail: Json = {}) => record({ type: "probe.mark", name, ...detail })

/** The first event from `from` on that fits, or nothing after `ms`. */
function seen(fits: (event: Seen) => boolean, ms: number, from = 0): Promise<Seen | undefined> {
  return new Promise((resolve) => {
    let at = from
    const look = () => {
      for (; at < events.length; at++) {
        if (!fits(events[at])) continue
        clearTimeout(timer)
        waiting.delete(look)
        return resolve(events[at])
      }
    }
    const timer = setTimeout(() => {
      waiting.delete(look)
      resolve(undefined)
    }, ms)
    waiting.add(look)
    look()
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const of = (type: string) => (event: Seen) => event.type === type

const target = new URL(`${base}/realtime`)
target.protocol = target.protocol === "http:" ? "ws:" : "wss:"
target.searchParams.set("model", values.model)

console.log("Preparing speech…")
const spoken = {
  pauses: ["帮我看一下 OpenCode 的会话，", 0.9, "里面最后一条消息，", 2.5, "是谁发的。"],
  manual: ["把 README 里的安装步骤改成中文。"],
  barge: ["等一下，先停。"],
} as const
const speech = {
  pauses: await utterance("pauses", spoken.pauses),
  manual: await utterance("manual", spoken.manual),
  barge: await utterance("barge", spoken.barge),
}
writeFileSync(path.join(out, "said-pauses.wav"), wav(speech.pauses))

const SHORT = "已经把 handoff.ts 里的标签改好了，测试全部通过，一共三百六十四个。接下来我会更新文档。"
const LINE = "这是很长的一段话里的一句，用来看一段文字最长可以有多长，以及说到一半的时候能不能被打断。"
const LONG = Array.from({ length: 44 }, (_, index) => `第${index + 1}句。${LINE}`).join("")
const SAMPLE = "现在换一个声音，再说同样的一句话，看看听起来有什么不一样。"

console.log(`Connecting to ${target.host}…`)
const socket = new WebSocket(target.toString(), { headers: { Authorization: `Bearer ${key}` } } as unknown as string[])
const send = (message: Json) => {
  record({ type: `> ${String(message.type)}`, sent: message })
  socket.send(JSON.stringify(message))
}

/** Responses this script asked for; any other was started by the service on its own. */
let asked = 0
socket.addEventListener("message", (message) => {
  const event = JSON.parse(String(message.data)) as Json
  const type = String(event.type)
  if (type === "response.output_audio.delta" || type === "response.audio.delta") {
    const id = String(event.response_id)
    const bytes = Buffer.from(String(event.delta), "base64")
    const entry = sound.get(id) ?? { first: now(), last: now(), chunks: [] }
    entry.last = now()
    entry.chunks.push(bytes)
    if (!sound.has(id)) {
      sound.set(id, entry)
      record({ type: "audio.first", response_id: id, item_id: event.item_id })
    }
    return
  }
  if (type === "response.created") {
    const mine = asked > 0
    if (mine) asked--
    record({ ...event, mine })
    // The model answering on its own is what direct mode must not pay for: stop it at once.
    if (!mine) send({ type: "response.cancel" })
    return
  }
  record(event)
})
socket.addEventListener("close", (event) => record({ type: "socket.close", code: event.code, reason: event.reason }))
socket.addEventListener("error", () => record({ type: "socket.error" }))

// The microphone: always sending, speech or silence, as a real one does.
const queue: Int16Array[] = []
const perChunk = (RATE * CHUNK_MS) / 1000
let live = false
const microphone = setInterval(() => {
  if (!live || socket.readyState !== WebSocket.OPEN) return
  const chunk = queue.shift() ?? new Int16Array(perChunk)
  socket.send(
    JSON.stringify({
      type: "input_audio_buffer.append",
      audio: Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("base64"),
    }),
  )
}, CHUNK_MS)

/** Says it into the microphone; resolves when the last of it has been sent. */
async function say(name: string, samples: Int16Array) {
  mark(`say ${name} begins`, { seconds: samples.length / RATE })
  for (let at = 0; at < samples.length; at += perChunk) {
    const chunk = new Int16Array(perChunk)
    chunk.set(samples.subarray(at, at + perChunk))
    queue.push(chunk)
  }
  // oxlint-disable-next-line no-await-in-loop
  while (queue.length) await sleep(20)
  mark(`say ${name} ends`)
}

/** Changes the session; resolves with what the service says it now is, or with its refusal. */
async function update(session: Json) {
  const from = events.length
  send({ type: "session.update", session })
  return seen((event) => event.type === "session.updated" || event.type === "error", 5_000, from)
}

/** Has the text spoken as it is written, and waits for the end of it. */
async function force(text: string, wait = 30_000) {
  const from = events.length
  asked++
  const at = now()
  send({
    type: "conversation.item.create",
    item: { type: "force_message", role: "assistant", content: [{ type: "output_text", text }] },
  })
  const created = await seen(of("response.created"), 10_000, from)
  const id = created ? String((created.response as Json | undefined)?.id) : undefined
  if (!created) asked--
  const first = await seen((event) => event.type === "audio.first" && event.response_id === id, 10_000, from)
  return { from, at, id, created, first, done: () => seen(of("response.done"), wait, from) }
}

function heard(id: string | undefined) {
  const entry = id ? sound.get(id) : undefined
  if (!entry) return undefined
  const bytes = Buffer.concat(entry.chunks)
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2))
}

const transcripts = (from: number, type: string) =>
  events
    .slice(from)
    .filter(of(type))
    .map((event) => ({ t: event.t, item: event.item_id, text: event.transcript }))

const count = (from: number, type: string) => events.slice(from).filter(of(type)).length

async function realtime() {
  if (!(await seen(of("session.created"), 15_000))) throw new Error("No session: see events.jsonl")
  const format = { type: "audio/pcm", rate: RATE }
  const session = (detection: Json) => ({
    voice: "claudia",
    instructions: "You take dictation. You are not asked to answer anything.",
    turn_detection: detection,
    audio: { input: { format, transcription: { model: "grok-transcribe", keyterms: KEYTERMS } }, output: { format } },
    tools: [],
  })

  // 1. Speech detection by the service, without an answer.
  const detections: Json[] = [
    { type: "server_vad", create_response: false, silence_duration_ms: 1200 },
    { type: "server_vad", create_response: false },
    { type: "server_vad" },
  ]
  let detection = detections[detections.length - 1]
  for (const candidate of detections) {
    // One after the other: the first the service accepts is used.
    // oxlint-disable-next-line no-await-in-loop
    const answer = await update(session(candidate))
    if (answer?.type !== "session.updated") continue
    detection = candidate
    summary.detection = { asked: candidate, echoed: (answer.session as Json | undefined)?.turn_detection }
    summary.transcription = ((answer.session as Json | undefined)?.audio as Json | undefined)?.input
    break
  }
  live = true
  await sleep(600)
  let from = events.length
  await say("pauses", speech.pauses)
  const ended = now()
  await sleep(5_000)
  summary.pauses = {
    said: spoken.pauses,
    started: count(from, "input_audio_buffer.speech_started"),
    stopped: count(from, "input_audio_buffer.speech_stopped"),
    committed: count(from, "input_audio_buffer.committed"),
    transcripts: transcripts(from, "conversation.item.input_audio_transcription.completed").map((entry) =>
      Object.assign(entry, { afterSpeech: entry.t - ended }),
    ),
    responses: events
      .slice(from)
      .filter(of("response.created"))
      .map((event) => ({ t: event.t - ended, mine: event.mine })),
    done: events
      .slice(from)
      .filter(of("response.done"))
      .map((event) => ({
        t: event.t - ended,
        status: (event.response as Json)?.status,
        usage: (event.response as Json)?.usage,
      })),
  }

  // 2. No detection at all: this side says where the turn ends.
  from = events.length
  const manual = await update({ turn_detection: { type: null } })
  await say("manual", speech.manual)
  await sleep(300)
  const committed = now()
  send({ type: "input_audio_buffer.commit" })
  const words = await seen(of("conversation.item.input_audio_transcription.completed"), 8_000, from)
  await sleep(2_500)
  summary.manual = {
    said: spoken.manual,
    echoed: manual?.type === "session.updated" ? (manual.session as Json)?.turn_detection : manual,
    partials: count(from, "conversation.item.input_audio_transcription.updated"),
    transcript: words?.transcript,
    afterCommit: words && words.t - committed,
    responses: count(from, "response.created"),
    errors: events.slice(from).filter(of("error")),
  }

  // 3. A passage spoken as written.
  await update({ turn_detection: detection })
  const short = await force(SHORT)
  const shortDone = await short.done()
  const shortSound = heard(short.id)
  if (shortSound) writeFileSync(path.join(out, "force-short.wav"), wav(shortSound))
  summary.force = {
    text: SHORT,
    created: short.created && short.created.t - short.at,
    firstSound: short.first && short.first.t - short.at,
    allSound: short.id && sound.get(short.id) ? sound.get(short.id)!.last - short.at : undefined,
    seconds: shortSound && shortSound.length / RATE,
    transcript: transcripts(short.from, "response.output_audio_transcript.done")[0]?.text,
    status: (shortDone?.response as Json | undefined)?.status,
    usage: (shortDone?.response as Json | undefined)?.usage,
  }

  // 4. A long one, spoken over.
  const long = await force(LONG, 12_000)
  await sleep(1_500)
  const before = heard(long.id)?.length ?? 0
  const bargeFrom = events.length
  await say("barge", speech.barge)
  const stopped = await long.done()
  const item = String(long.first?.item_id ?? "")
  if (!stopped) send({ type: "response.cancel" })
  const cancelled = stopped ?? (await seen(of("response.done"), 5_000, long.from))
  const truncateFrom = events.length
  send({ type: "conversation.item.truncate", item_id: item, content_index: 0, audio_end_ms: 1_500 })
  const truncated = await seen(
    (event) => event.type === "conversation.item.truncated" || event.type === "error",
    4_000,
    truncateFrom,
  )
  const longSound = heard(long.id)
  summary.interrupt = {
    characters: LONG.length,
    created: long.created && long.created.t - long.at,
    firstSound: long.first && long.first.t - long.at,
    soundWhenSpokenOver: before / RATE,
    soundInAll: longSound && longSound.length / RATE,
    speechNoticed: count(bargeFrom, "input_audio_buffer.speech_started"),
    endedByItself: Boolean(stopped),
    status: (cancelled?.response as Json | undefined)?.status,
    usage: (cancelled?.response as Json | undefined)?.usage,
    truncate: truncated && { type: truncated.type, error: truncated.error },
    said: transcripts(bargeFrom, "conversation.item.input_audio_transcription.completed"),
  }
  await sleep(1_500)

  // 5. Another voice, another speed, and back, in the same session.
  const voices: Json[] = []
  for (const change of [
    { voice: "rex" },
    { audio: { output: { speed: 1.3 } } },
    { voice: "claudia", audio: { output: { speed: 1 } } },
  ]) {
    // In turn: each is heard before the next change.
    // oxlint-disable-next-line no-await-in-loop
    const answer = await update(change)
    // oxlint-disable-next-line no-await-in-loop
    const sample = await force(SAMPLE)
    // oxlint-disable-next-line no-await-in-loop
    await sample.done()
    const samples = heard(sample.id)
    if (samples) writeFileSync(path.join(out, `voice-${voices.length + 1}.wav`), wav(samples))
    const echoed = answer?.type === "session.updated" ? (answer.session as Json) : undefined
    voices.push({
      change,
      refused: answer?.type === "error" ? answer.error : undefined,
      echoedVoice: echoed?.voice,
      echoedSpeed: ((echoed?.audio as Json | undefined)?.output as Json | undefined)?.speed,
      seconds: samples && samples.length / RATE,
      pitch: samples && pitch(samples),
    })
  }
  summary.voices = voices

  // 6. A language hint and other key terms, in the same session.
  const hinted = await update({
    audio: {
      input: { transcription: { model: "grok-transcribe", language_hint: "zh", keyterms: [...KEYTERMS, "力反馈"] } },
    },
  })
  summary.hint =
    hinted?.type === "session.updated"
      ? (((hinted.session as Json)?.audio as Json | undefined)?.input as Json | undefined)?.transcription
      : hinted

  // 7. Whether the model knows what was spoken for it.
  from = events.length
  send({
    type: "conversation.item.create",
    item: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "你刚才念的第一段话里提到了哪个文件名？只回答文件名。" }],
    },
  })
  asked++
  const askedAt = now()
  send({ type: "response.create" })
  const answered = await seen(of("response.done"), 20_000, from)
  const answer = events.slice(from).find(of("response.created"))
  summary.knows = {
    answer: transcripts(from, "response.output_audio_transcript.done")[0]?.text,
    firstSound: (() => {
      const first = events.slice(from).find(of("audio.first"))
      return first && first.t - askedAt
    })(),
    created: answer && answer.t - askedAt,
    usage: (answered?.response as Json | undefined)?.usage,
  }
  summary.errors = events.filter(of("error")).map((event) => ({ t: event.t, error: event.error }))
  summary.connectedSeconds = now() / 1000
}

/** The same passage and the same speech through the plain endpoints. */
async function plain() {
  const headers = { Authorization: `Bearer ${key}` }
  const tts = async (voice: string) => {
    const at = performance.now()
    const response = await fetch(`${base}/tts`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: SHORT,
        voice_id: voice,
        language: "zh",
        output_format: { codec: "pcm", sample_rate: RATE },
      }),
    })
    const headersAt = performance.now()
    const body = Buffer.from(await response.arrayBuffer())
    const result: Json = {
      voice,
      status: response.status,
      type: response.headers.get("content-type"),
      toHeaders: Math.round(headersAt - at),
      toEnd: Math.round(performance.now() - at),
    }
    if (response.ok) {
      const samples = new Int16Array(body.buffer, body.byteOffset, Math.floor(body.length / 2))
      writeFileSync(path.join(out, `tts-${voice}.wav`), wav(samples))
      result.seconds = samples.length / RATE
      result.pitch = pitch(samples)
    } else result.body = scrub(body.toString("utf8").slice(0, 300))
    return result
  }
  const first = await tts("claudia")
  summary.tts = first.status === 200 ? [first] : [first, await tts("eve")]

  const form = new FormData()
  form.append("model", "grok-voice-transcribe-2.0")
  form.append("filler_words", "true")
  for (const term of KEYTERMS) form.append("keyterm", term)
  form.append("file", new Blob([wav(speech.pauses)], { type: "audio/wav" }), "said.wav")
  const at = performance.now()
  const response = await fetch(`${base}/stt`, { method: "POST", headers, body: form })
  const body = await response.text()
  let parsed: Json | undefined
  try {
    parsed = JSON.parse(body) as Json
  } catch {
    // Not JSON.
  }
  summary.stt = {
    said: spoken.pauses,
    status: response.status,
    ms: Math.round(performance.now() - at),
    text: parsed?.text,
    language: parsed?.language,
    seconds: parsed?.duration,
    body: response.ok ? undefined : scrub(body.slice(0, 300)),
  }
}

try {
  await realtime()
} catch (error) {
  summary.failed = scrub(error instanceof Error ? error.message : String(error))
} finally {
  clearInterval(microphone)
  if (socket.readyState === WebSocket.OPEN) socket.close(1000)
  await sleep(300)
}
if (!values.dry)
  try {
    await plain()
  } catch (error) {
    summary.plainFailed = scrub(error instanceof Error ? error.message : String(error))
  }
fake?.stop()
writeFileSync(path.join(out, "events.jsonl"), `${lines.join("\n")}\n`)
writeFileSync(path.join(out, "summary.json"), `${scrub(JSON.stringify(summary, null, 2))}\n`)
rmSync(scratch, { recursive: true, force: true })
console.log(scrub(JSON.stringify(summary, null, 2)))
console.log(`\nWritten to ${out}`)
process.exit(0)

/**
 * Times an audio helper from outside, with WAV files for its devices and a stand-in relay, so
 * that two builds of it can be set side by side:
 *
 *   bun scripts/measure-helper.ts <helper> [runs]
 *
 * No microphone or speaker is opened, and the echo canceller is off, as it always is with files.
 * `native/tests/golden/measured-darwin-arm64.json` is what the helper did before its audio path
 * was redesigned.
 */
import { mkdtemp, rm, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const [binary, count = "7"] = Bun.argv.slice(2)
if (!binary) {
  console.error("usage: bun scripts/measure-helper.ts <helper> [runs]")
  process.exit(2)
}

const DEVICE = 48_000
const WIRE = 24_000
const ONSET = 1_500

function tone(samples: number, rate: number) {
  return Int16Array.from({ length: samples }, (_, index) => Math.sin((index / rate) * 440 * 2 * Math.PI) * 12_000)
}

function wav(samples: Int16Array, rate: number) {
  const out = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(out.buffer)
  const text = (at: number, value: string) => out.set(new TextEncoder().encode(value), at)
  text(0, "RIFF")
  view.setUint32(4, out.length - 8, true)
  text(8, "WAVEfmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, "data")
  view.setUint32(40, samples.length * 2, true)
  out.set(new Uint8Array(samples.buffer), 44)
  return out
}

const loud = (samples: Int16Array) =>
  Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / Math.max(1, samples.length)) > 300

/** Stretches of sound in a recording, as start and end in milliseconds. */
function stretches(samples: Int16Array) {
  const found: [number, number][] = []
  const window = DEVICE / 1000
  let start: number | undefined
  for (let ms = 0; ms * window < samples.length; ms += 2) {
    const on = loud(samples.subarray(ms * window, (ms + 2) * window))
    if (on && start === undefined) start = ms
    if (!on && start !== undefined) {
      found.push([start, ms])
      start = undefined
    }
  }
  return found
}

const round = (value: number) => Math.round(value * 100) / 100

async function once(directory: string) {
  const speaker = path.join(directory, "speaker.wav")
  const at: Record<string, number> = {}
  const frames: { at: number; loud: boolean }[] = []
  let socket: Bun.ServerWebSocket<unknown> | undefined
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, listener) =>
      listener.upgrade(request, { data: undefined }) ? undefined : new Response("no", { status: 400 }),
    websocket: {
      open: (opened) => void (socket = opened),
      message(_socket, data) {
        if (typeof data === "string") return
        const pcm = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length))
        frames.push({ at: performance.now(), loud: loud(pcm) })
      },
    },
  })
  const began = performance.now()
  const helper = Bun.spawn([binary], { stdin: "pipe", stdout: "pipe", stderr: "ignore" })
  let commands = 0
  const send = (command: object) => {
    // A helper of the protocol before this one ignores the id.
    void helper.stdin.write(`${JSON.stringify({ ...command, id: ++commands })}\n`)
    void helper.stdin.flush()
  }
  const reading = (async () => {
    let rest = ""
    for await (const chunk of helper.stdout) {
      const lines = (rest + new TextDecoder().decode(chunk)).split("\n")
      rest = lines.pop()!
      for (const line of lines) {
        const { type } = JSON.parse(line) as { type: string }
        at[type] ??= performance.now()
        if (type === "ready")
          send({ type: "start", input: { file: path.join(directory, "in.wav") }, output: { file: speaker } })
        if (type === "audio") send({ type: "connect", url: `ws://127.0.0.1:${server.port}/`, token: "measure" })
      }
    }
  })()
  const until = (ms: number) => Bun.sleep(Math.max(0, (at.audio ?? began) + ms - performance.now()))
  // oxlint-disable-next-line no-await-in-loop -- waiting for the helper
  while (!at.connected) await Bun.sleep(2)
  const say = (seconds: number) => {
    const sent = performance.now()
    socket!.sendBinary(new Uint8Array(tone(WIRE * seconds, WIRE).buffer))
    return sent - at.audio
  }
  await until(3_000)
  const replied = say(1)
  await until(5_000)
  say(6)
  await until(5_400)
  const interrupted = performance.now() - at.audio
  socket!.sendText('{"type":"clear"}')
  await until(20_000)
  const usage = Bun.spawnSync(["ps", "-o", "time=,rss=", "-p", String(helper.pid)])
    .stdout.toString()
    .trim()
  const [time, rss] = usage.split(/\s+/)
  const [minutes, seconds] = time.split(":").map(Number)
  send({ type: "close" })
  await helper.exited
  await reading
  void server.stop(true)
  const recording = new Int16Array((await Bun.file(speaker).arrayBuffer()).slice(44))
  const sounds = stretches(recording)
  const heard = frames.find((frame) => frame.loud)!.at
  return {
    readyMs: at.ready - began,
    devicesMs: at.audio - at.ready,
    connectedMs: at.connected - at.audio,
    microphoneToRelayMs: heard - (at.audio + ONSET),
    relayToSpeakerMs: sounds[0][0] - replied,
    interruptToSilenceMs: sounds[1][1] - interrupted,
    cpuSecondsIn20: minutes * 60 + seconds,
    rssMegabytes: Number(rss) / 1024,
  }
}

const directory = await mkdtemp(path.join(os.tmpdir(), "sayso-measure-"))
try {
  const input = new Int16Array(DEVICE * 30)
  input.set(tone(DEVICE, DEVICE), (ONSET * DEVICE) / 1000)
  await Bun.write(path.join(directory, "in.wav"), wav(input, DEVICE))
  const runs: Awaited<ReturnType<typeof once>>[] = []
  for (let run = 0; run < Number(count); run++) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time: they are timed
    runs.push(await once(directory))
  }
  const measures = Object.fromEntries(
    Object.keys(runs[0]).map((name) => {
      const sorted = runs.map((run) => run[name as keyof typeof run]).toSorted((a, b) => a - b)
      const rank = (share: number) => round(sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)])
      return [name, { median: rank(0.5), p95: rank(0.95) }]
    }),
  )
  console.log(JSON.stringify({ runs: runs.length, binaryBytes: (await stat(binary)).size, ...measures }, null, 2))
} finally {
  await rm(directory, { recursive: true, force: true })
}

/** Stand-ins for the two halves of the local voice, and microphone audio to drive it with. */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import type { LocalConfig } from "../../src/server/local"
import { qwenSpeaker } from "../../src/server/qwen"
import { whisper } from "../../src/server/recognize"

/** PCM16 mono at 24 kHz: a tone as loud as speech, or silence. */
export function sound(milliseconds: number, amplitude = 0.2) {
  const pcm = Buffer.alloc(milliseconds * 48)
  for (let index = 0; index < pcm.length / 2; index++)
    pcm.writeInt16LE(Math.round(Math.sin(index / 8) * amplitude * 32_767), index * 2)
  return pcm
}

export const quiet = (milliseconds: number) => sound(milliseconds, 0)

export function fakeLocal(behaviour = "ok") {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-local-"))
  const python = path.join(directory, "python")
  writeFileSync(python, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dir, "fake-tts.ts")}" "$@"\n`)
  chmodSync(python, 0o755)
  const refText = path.join(directory, "ref.txt")
  writeFileSync(refText, "a reference")
  const refAudio = path.join(directory, "ref.wav")
  writeFileSync(refAudio, "a recording")

  /** What the recognizer makes of each stretch it is sent, in order. */
  const transcripts: string[] = []
  /** `down` fails every request and `failing` the next so many; `attempts` counts them all. */
  const state = { down: false, failing: 0, attempts: 0, requests: 0, bytes: 0 }
  const asr = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/inference") return new Response("ok")
      state.attempts++
      if (state.down || state.failing-- > 0) return new Response("busy", { status: 500 })
      const file = (await request.formData()).get("file") as Blob
      state.requests++
      state.bytes = file.size
      return Response.json({ text: transcripts.shift() ?? "" })
    },
  })
  const read = (suffix: string) =>
    existsSync(`${refText}${suffix}`) ? readFileSync(`${refText}${suffix}`, "utf8").trim() : ""

  const url = `http://127.0.0.1:${asr.port}/inference`
  const qwen = { python, model: behaviour, refAudio, refText }
  const config: LocalConfig = {
    recognizers: () => [whisper(url)],
    speakers: () => [qwenSpeaker("Qwen3-TTS", qwen)],
    // The stand-in for speech is a tone, which only loudness takes for it.
    detector: "loudness",
  }

  return {
    /** The plugin options that set the local engine up with these. */
    options: {
      recognition: [{ kind: "whisper", url }],
      speech: [{ kind: "qwen", ...qwen }],
      detector: "loudness",
    },
    config,
    transcripts,
    state,
    /** The lines of what the service was asked to say. */
    asked: () => read(".log").split("\n").filter(Boolean),
    /** Whether the text-to-speech process was started, and whether it is still there. */
    started: () => read(".pid") !== "",
    running() {
      const pid = Number(read(".pid"))
      if (!pid) return false
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    },
    stop() {
      void asr.stop(true)
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

/** A stand-in for macOS `say`, which writes so many bytes of samples and plays nothing. */
export function fakeSay(bytes: number) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-say-test-"))
  const program = path.join(directory, "say")
  const script = path.join(directory, "say.js")
  writeFileSync(
    script,
    `const at = process.argv.indexOf("-o")
if (at >= 0) {
  const file = Buffer.alloc(44 + ${bytes})
  file.write("RIFF")
  file.writeUInt32LE(36 + ${bytes}, 4)
  file.write("WAVEfmt ", 8)
  file.writeUInt32LE(16, 16)
  file.write("data", 36)
  file.writeUInt32LE(${bytes}, 40)
  require("fs").writeFileSync(process.argv[at + 1], file)
}
`,
  )
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(program, 0o755)
  const before = process.env.OPENCODE_SAYSO_SAY
  process.env.OPENCODE_SAYSO_SAY = program
  return () => {
    process.env.OPENCODE_SAYSO_SAY = before
    rmSync(directory, { recursive: true, force: true })
  }
}

/** A sentence said by this Mac's own voice, as PCM16 mono at 24 kHz; `gain` makes it quieter. */
export async function spoken(text: string, gain = 1) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-said-"))
  try {
    const aiff = path.join(directory, "said.aiff")
    const raw = path.join(directory, "said.pcm")
    await Bun.$`say -o ${aiff} ${text}`.quiet()
    await Bun.$`ffmpeg -y -loglevel error -i ${aiff} -af volume=${gain} -ar 24000 -ac 1 -f s16le ${raw}`.quiet()
    return readFileSync(raw)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export const canSpeak = process.platform === "darwin" && Boolean(Bun.which("say")) && Boolean(Bun.which("ffmpeg"))

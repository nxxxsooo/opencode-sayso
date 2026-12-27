/**
 * Speech recognition by Hex's command line, on this machine, with the model selected there.
 * `hex transcribe` works with Hex stopped, pastes nothing, keeps nothing in its history and
 * changes no setting. The audio is in a private temporary file only while it is read.
 */
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export const HEX = {
  /** How long one stretch of speech may take, unless the caller allows less. */
  limit: 7_000,
}

/** `hex transcribe` ends with this when it hears no speech in the file. */
const NO_SPEECH = 4
/** An app, and a server it starts, has a short PATH. */
const PLACES = ["/opt/homebrew/bin/hex", "/usr/local/bin/hex"]

/** The program named, or else the one installed. */
export function findHex(named?: string) {
  if (named) return existsSync(named) ? named : undefined
  return Bun.which("hex") ?? PLACES.find((place) => existsSync(place))
}

const missing = (named?: string) =>
  new Error(named ? `there is no hex program at ${named}` : "Hex is not installed, or has not put `hex` on the PATH")

/** Runs a program to its end, or kills it when `signal` is aborted. */
async function run(command: string[], signal: AbortSignal) {
  signal.throwIfAborted()
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", signal, killSignal: "SIGKILL" })
  const [out, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  const code = await child.exited
  signal.throwIfAborted()
  return { out, errors, code }
}

function replyOf(out: string) {
  try {
    return JSON.parse(out) as { status?: string; text?: unknown; code?: string; message?: string }
  } catch {
    return {}
  }
}

/** Half a second of silence, as a WAV file of PCM16 mono at 24 kHz. */
const SILENCE = (() => {
  const samples = 12_000
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write("RIFF", 0, "latin1")
  wav.writeUInt32LE(36 + samples * 2, 4)
  wav.write("WAVEfmt ", 8, "latin1")
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(24_000, 24)
  wav.writeUInt32LE(48_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36, "latin1")
  wav.writeUInt32LE(samples * 2, 40)
  return new Uint8Array(wav)
})()

export interface HexOptions {
  /** Path of the `hex` program, when it is not where it is usually found. */
  program?: string
  limit?: number
}

export function hex(options: HexOptions = {}) {
  const limit = options.limit ?? HEX.limit
  return {
    name: "Hex",

    /**
     * Rejects, saying why, when Hex cannot be used here. It is given a moment of silence: that
     * shows whether its model is there, and has the model loaded before the first words.
     */
    async check(signal: AbortSignal) {
      await this.recognize(SILENCE, { language: "auto", signal })
    },

    /**
     * The words of one stretch of speech, given as a WAV file of PCM16 mono. Empty when there
     * are none. `language` is "auto" or a two-letter code; one the selected model does not
     * know is left to Hex's own setting.
     */
    async recognize(wav: Uint8Array, input: { language: string; signal: AbortSignal }): Promise<string> {
      const program = findHex(options.program)
      if (!program) throw missing(options.program)
      const late = AbortSignal.timeout(limit)
      const signal = AbortSignal.any([input.signal, late])
      const directory = await mkdtemp(path.join(os.tmpdir(), "opencode-sayso-hex-"))
      try {
        const file = path.join(directory, "speech.wav")
        await writeFile(file, wav, { mode: 0o600 })
        const transcribe = (language: string[]) => run([program, "transcribe", "--json", ...language, file], signal)
        let result = await transcribe(input.language === "auto" ? [] : ["--language", input.language])
        if (input.language !== "auto" && replyOf(result.out).code === "invalid-value") result = await transcribe([])
        if (result.code === NO_SPEECH) return ""
        const reply = replyOf(result.out)
        if (result.code === 0 && reply.status === "transcript" && typeof reply.text === "string") return reply.text
        throw new Error(
          reply.message ?? (result.errors.trim().split("\n").pop() || `hex ended with code ${result.code}`),
        )
      } catch (cause) {
        if (late.aborted && !input.signal.aborted) throw new Error(`no words after ${limit / 1000} s`, { cause })
        throw cause
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
  }
}

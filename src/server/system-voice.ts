/**
 * The system's own voice (macOS `say`), which reads when the chosen one gives no sound. Its
 * sound is made into a file and played like any other, so that it can be spoken over, its echo
 * is cancelled and it follows the speed. Elsewhere there is none.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { SAMPLE_RATE } from "./realtime"
import type { Speaker } from "./speak"

export const SYSTEM_VOICE = "System voice"

/** About a tenth of a second of sound. */
const PIECE = SAMPLE_RATE / 5

/** The language to read a text in, told from how it is written. */
export function localeOf(text: string) {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return "ja_JP"
  if (/\p{Script=Hangul}/u.test(text)) return "ko_KR"
  if (/\p{Script=Han}/u.test(text)) return "zh_CN"
  return "en_US"
}

/** The names to take first, which are the ordinary voices among the many of a locale. */
const PREFERRED: Record<string, string> = { zh_CN: "Tingting", en_US: "Samantha", ja_JP: "Kyoko", ko_KR: "Yuna" }

/** The voice for a locale among the lines `say -v '?'` prints; none leaves it to the system. */
export function voiceFor(listing: string, locale: string) {
  const names = listing.split("\n").flatMap((line) => {
    const found = /^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/.exec(line)
    return found && found[2] === locale ? [found[1]] : []
  })
  return names.includes(PREFERRED[locale]) ? PREFERRED[locale] : names[0]
}

/** The samples of a WAV file, without what is written around them. */
export function samplesOf(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  for (let at = 12; at + 8 <= file.length;) {
    const length = view.getUint32(at + 4, true)
    if (String.fromCharCode(...file.subarray(at, at + 4)) === "data") return file.subarray(at + 8, at + 8 + length)
    at += 8 + length + (length % 2)
  }
  throw new Error("it wrote no sound")
}

export function systemSpeaker({
  name = SYSTEM_VOICE,
  program = process.env.OPENCODE_SAYSO_SAY ?? "say",
  platform = process.platform,
} = {}): Speaker | undefined {
  if (platform !== "darwin" || !Bun.which(program)) return undefined
  let listing: Promise<string> | undefined
  const ask = async () => {
    const child = Bun.spawn([program, "-v", "?"], { stderr: "ignore" })
    const [said, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    if (code !== 0) throw new Error(`${program} ended with code ${code}`)
    return said
  }
  /** Kept once it is had; until then the system chooses the voice, and it is asked again. */
  const list = () =>
    (listing ??= ask()).catch(() => {
      listing = undefined
      return ""
    })
  return {
    name,
    system: true,
    prepare: async () => {},
    async *speak(text, { signal }) {
      const voice = voiceFor(await list(), localeOf(text))
      const folder = await mkdtemp(path.join(os.tmpdir(), "opencode-sayso-say-"))
      let sound: Uint8Array
      try {
        const file = path.join(folder, "said.wav")
        const child = Bun.spawn(
          [
            program,
            ...(voice ? ["-v", voice] : []),
            "-o",
            file,
            `--data-format=LEI16@${SAMPLE_RATE}`,
            // The text goes in by the pipe: as an argument it could be taken for an option.
            "-f",
            "-",
          ],
          { stdin: Buffer.from(text), stdout: "ignore", stderr: "ignore", signal },
        )
        const code = await child.exited
        signal.throwIfAborted()
        if (code !== 0) throw new Error(`${program} ended with code ${code}`)
        sound = samplesOf(await readFile(file))
      } finally {
        // Gone before a sound is given: who is cut off may take no more and never say so.
        await rm(folder, { recursive: true, force: true })
      }
      for (let at = 0; at < sound.length; at += PIECE) yield sound.subarray(at, at + PIECE)
    },
    close() {},
  }
}

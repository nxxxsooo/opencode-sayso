/**
 * What a voice says when it is tried. The first time is kept as a file of samples, so that the
 * next is at once; a change of the recording, the text or the model makes another.
 */
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"

import type { Speech } from "../shared/entries"
import { stateDirectory } from "./log"
import type { Speaker } from "./speak"

const PIECE = 4_800

/** Said by a voice whose recording is in Chinese: in another language it does not sound like itself. */
const CHINESE = "你好，这是我的声音。测试都通过了，我把结果念给你听。"

/** What a voice says when it is tried: `text`, unless its recording is in Chinese and `text` is not. */
export async function sampleOf(entry: Speech, text: string) {
  if (entry.kind !== "voice" || !entry.found || !("refText" in entry.found) || /\p{Script=Han}/u.test(text)) return text
  const said = await readFile(entry.found.refText, "utf8").catch(() => "")
  return /\p{Script=Han}/u.test(said) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(said) ? CHINESE : text
}

export function kept(speaker: Speaker, entry: Speech, directory = path.join(stateDirectory(), "previews")): Speaker {
  // Only of these is it known when the recording, or the trained model's weights, have changed.
  if ((entry.kind !== "voice" && entry.kind !== "speaker") || !entry.found) return speaker
  const { name: _name, about: _about, enabled: _enabled, ...source } = entry
  const voice = Bun.hash(entry.id).toString(36)
  /** What the files of this voice, as it is now, begin with. */
  const made = `${voice}-${Bun.hash(JSON.stringify(source)).toString(36)}-`
  const file = (said: string) => path.join(directory, `${made}${Bun.hash(said).toString(36)}.pcm`)
  return {
    name: speaker.name,
    // A first try of it may still have its model to load.
    service: speaker.service,
    async prepare(signal) {
      // What is to be said is not told here: with any text of this voice kept, nothing is loaded
      // ahead. Another text then loads it as it is said.
      const files = await readdir(directory).catch(() => [])
      if (!files.some((name) => name.startsWith(made) && name.endsWith(".pcm"))) await speaker.prepare(signal)
    },
    async *speak(said, options) {
      const found = await readFile(file(said)).catch(() => undefined)
      if (found) {
        for (let at = 0; at < found.length; at += PIECE) yield found.subarray(at, at + PIECE)
        return
      }
      const pieces: Uint8Array[] = []
      for await (const piece of speaker.speak(said, options)) {
        pieces.push(piece)
        yield piece
      }
      // Reached only when all of it was taken: a cut one is not kept.
      await keep(Buffer.concat(pieces), file(said), voice).catch(() => undefined)
    },
    close: () => speaker.close(),
  }
}

async function keep(sound: Buffer, to: string, voice: string) {
  const directory = path.dirname(to)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  for (const file of await readdir(directory))
    if (file.startsWith(`${voice}-`)) await rm(path.join(directory, file), { force: true })
  await writeFile(`${to}.part`, sound, { mode: 0o600 })
  await rename(`${to}.part`, to)
}

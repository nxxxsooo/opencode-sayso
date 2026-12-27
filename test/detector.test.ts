import { describe, expect, test } from "bun:test"
import path from "node:path"

import { TARGETS } from "../scripts/targets"
import { loudness, silero, type Detector } from "../src/server/detector"
import { Vad } from "../src/server/vad"
import { eventually } from "./support/grok"
import { canSpeak, quiet, sound, spoken } from "./support/local"

const FRAME = 32 * 48

/** How likely each piece of the audio is speech. */
async function judged(detector: Detector, pcm: Uint8Array) {
  const likely: number[] = []
  for (let at = 0; at + FRAME <= pcm.length; at += FRAME)
    // One piece after another: each is judged by what came before it.
    // oxlint-disable-next-line no-await-in-loop
    likely.push(await detector.judge(pcm.subarray(at, at + FRAME)))
  return likely
}

/** Noise as loud as speech, from a fixed seed. */
function noise(milliseconds: number, amplitude = 0.2) {
  const pcm = Buffer.alloc(milliseconds * 48)
  let seed = 12_345
  for (let index = 0; index < pcm.length / 2; index++) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    pcm.writeInt16LE(Math.round((seed / 1_073_741_824 - 1) * amplitude * 32_767), index * 2)
  }
  return pcm
}

describe("the Silero detector", () => {
  test("takes neither silence, nor noise, nor a tone as loud as speech for speech", async () => {
    const detector = await silero()
    try {
      for (const pcm of [quiet(1_000), noise(1_000), sound(1_000)])
        // oxlint-disable-next-line no-await-in-loop
        expect(Math.max(...(await judged(detector, pcm)))).toBeLessThan(0.5)
      // Loudness alone takes the noise and the tone for it.
      expect(Math.max(...(await judged(loudness(32), noise(1_000))))).toBe(1)
    } finally {
      detector.close?.()
    }
  })

  test("judges pieces of 32 ms, and says so of any other", async () => {
    const detector = await silero()
    expect(detector.frame).toBe(32)
    expect(Promise.resolve(detector.judge(quiet(20)))).rejects.toThrow("a piece of 960 bytes")
    detector.close?.()
  })

  test("cannot be had without its model", () => {
    expect(silero("/nowhere/silero_vad.onnx")).rejects.toThrow()
  })

  test.skipIf(!canSpeak)(
    "takes a voice for speech, a quiet one too, and makes one stretch of a sentence in noise",
    async () => {
      const [said, soft] = await Promise.all([1, 0.05].map((gain) => spoken("Run the tests once more, please.", gain)))
      const each = await Promise.all(
        [said, soft].map(async (pcm) => {
          const detector = await silero()
          const likely = await judged(detector, pcm)
          detector.close?.()
          return likely
        }),
      )
      for (const likely of each)
        expect(likely.filter((value) => value >= 0.5).length).toBeGreaterThan(likely.length / 2)
      const heard: string[] = []
      const turns = new Vad(
        500,
        {
          started: () => heard.push("started"),
          stopped: (pcm) => heard.push(`stopped with ${Math.round(pcm.length / 48)}`),
        },
        await silero(),
      )
      // Half a second of noise, the sentence, and three seconds of steady noise after it.
      for (const pcm of [noise(512, 0.05), said, noise(3_008, 0.05)]) turns.add(pcm)
      await eventually(() => heard.length === 2, "the stretch")
      const length = Number(heard[1].split(" ").at(-1))
      expect(length).toBeGreaterThan(said.length / 48 - 400)
      expect(length).toBeLessThan(said.length / 48 + 700)
      turns.close()
    },
  )
})

describe("the networks' runtime", () => {
  for (const [target, { os: platform, cpu }] of Object.entries(TARGETS))
    test(`loads and judges on ${target}`, async () => {
      // A process that is told it is on that platform: a runtime with files per platform looks for that one's.
      const code = `
        Object.defineProperty(process, "platform", { value: "${platform}" })
        Object.defineProperty(process, "arch", { value: "${cpu}" })
        const { silero } = await import("./src/server/detector")
        const detector = await silero()
        console.log((await detector.judge(new Uint8Array(32 * 48))) < 0.5)
        detector.close()`
      const root = path.resolve(import.meta.dir, "..")
      const run = await Bun.$`${process.execPath} -e ${code}`.cwd(root).nothrow().quiet()
      expect(run.stdout.toString().trim()).toBe("true")
    })
})

import { describe, expect, test } from "bun:test"

import { fromWav, wav } from "../src/server/pcm"

async function read(file: Uint8Array) {
  const pieces: Uint8Array[] = []
  const stream = (async function* () {
    yield file
  })()
  for await (const piece of fromWav(stream)) pieces.push(piece)
  return Buffer.concat(pieces).length
}

/** The same file, saying its sound is this long. */
function claiming(file: Uint8Array, length: number) {
  const copy = Buffer.from(file)
  copy.writeUInt32LE(length, 40)
  return copy
}

describe("a WAV stream", () => {
  const whole = wav(new Uint8Array(4_800))

  test("is taken whole, and what follows its sound is left out", async () => {
    expect(await read(whole)).toBe(4_800)
    expect(await read(Buffer.concat([whole, Buffer.from("LIST\x04\0\0\0INFO", "latin1")]))).toBe(4_800)
  })

  test("that ends before the length it declares is a failure", async () => {
    await expect(read(whole.subarray(0, 2_000))).rejects.toThrow("ended before")
  })

  test("of unknown length, as a server that streams sends it, is taken to its end", async () => {
    const lengths = [0, 0xffffffff, 0x7fffffff]
    expect(await Promise.all(lengths.map((length) => read(claiming(whole, length))))).toEqual([4_800, 4_800, 4_800])
  })
})

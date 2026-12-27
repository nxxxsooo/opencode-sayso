/**
 * A download that cannot hang: silence ends it, and what was already fetched is kept, to be
 * gone on with where the server allows ranges. The file is there only once its hash holds.
 */
import { createHash } from "node:crypto"
import { appendFileSync, createReadStream, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"

import { proxyFor, type ProxySources } from "./proxy"

/** The source could not be reached, or did not go on. */
export class Unreachable extends Error {}
export class Stalled extends Unreachable {}
/** What came whole is not the file wanted. */
export class Different extends Error {}

export interface Download {
  url: string
  sha256: string
  signal?: AbortSignal
  fetcher?: typeof fetch
  /** How long no data may come before it is given up, in milliseconds. */
  stall?: number
  progress?: (percent: number) => void
  /** Where the proxy is read from. */
  proxy?: ProxySources
}

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

/** Read piece by piece: a model is too large to hold, and calls go on meanwhile. */
async function sha256Of(file: string) {
  const hash = createHash("sha256")
  for await (const piece of createReadStream(file)) hash.update(piece as Buffer)
  return hash.digest("hex")
}

export async function download(file: string, options: Download) {
  const { url, signal, fetcher = fetch, stall = 15_000, progress } = options
  signal?.throwIfAborted()
  const proxy = await proxyFor(url, options.proxy)
  const part = `${file}.part`
  mkdirSync(path.dirname(file), { recursive: true })
  let from = statSync(part, { throwIfNoEntry: false })?.size ?? 0
  const quiet = new AbortController()
  let timer: Timer | undefined
  const heard = () => {
    clearTimeout(timer)
    timer = setTimeout(
      () => quiet.abort(new Stalled(`No data for ${Math.round(stall / 1000)} s from ${new URL(url).host}`)),
      stall,
    )
  }
  const either = AbortSignal.any([quiet.signal, ...(signal ? [signal] : [])])
  const ended = new Promise<never>((_, reject) => either.addEventListener("abort", () => reject(either.reason)))
  ended.catch(() => undefined)
  /** What fails on the way to the source is the source's; what was given up says why itself. */
  const reached = (cause: unknown): never => {
    either.throwIfAborted()
    throw new Unreachable(cause instanceof Error ? cause.message : String(cause))
  }
  const ask = () => {
    heard()
    const headers: Record<string, string> = from ? { Range: `bytes=${from}-` } : {}
    const asked = fetcher(url, { signal: either, headers, ...(proxy ? { proxy } : {}) })
    return Promise.race([asked.catch(reached), ended])
  }
  let reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel"> | undefined
  try {
    let response = await ask()
    // What is there is as long as the whole, or longer: it is begun again.
    if (response.status === 416) {
      rmSync(part, { force: true })
      from = 0
      response = await ask()
    }
    if (!response.ok) throw new Unreachable(`HTTP ${response.status}`)
    const range = response.status === 206 ? /bytes (\d+)-\d+\/(\d+)/.exec(response.headers.get("content-range")!) : null
    if (response.status === 206 && Number(range?.[1]) !== from) {
      rmSync(part, { force: true })
      throw new Error("The server sent another part than was asked for")
    }
    if (response.status !== 206) from = 0
    const total = Number(range?.[2] ?? response.headers.get("content-length")) || undefined
    if (!from) writeFileSync(part, "")
    let done = from
    const tell = () => total && progress?.(Math.min(99, Math.floor((done * 100) / total)))
    tell()
    reader = response.body!.getReader()
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one piece after another
      const piece = await Promise.race([reader.read().catch(reached), ended])
      // Given up meanwhile: another try may be writing the same file.
      either.throwIfAborted()
      if (piece.done) break
      heard()
      appendFileSync(part, piece.value)
      done += piece.value.length
      tell()
    }
    if (total && done < total) throw new Unreachable("The download broke off")
    const sum = await sha256Of(part)
    // Given up while it was summed: the file is the next try's now.
    either.throwIfAborted()
    if (sum !== options.sha256) {
      rmSync(part, { force: true })
      throw new Different("What was fetched is not the expected file")
    }
    renameSync(part, file)
  } finally {
    clearTimeout(timer)
    void reader?.cancel().catch(() => undefined)
  }
}

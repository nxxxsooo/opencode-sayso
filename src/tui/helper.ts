/** The audio helper as the terminal runs it: a child process found beside the plugin. */
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

import type { FileSink } from "bun"

import { HelperLink, type HelperListener } from "../../gui/call/helper"
import type { Timers } from "../../gui/call/timers"
import pkg from "../../package.json" with { type: "json" }

export type { HelperListener, HelperEvent } from "../../gui/call/helper"

export const BINARY_NAME = "opencode-sayso-host"
const FILE = `${BINARY_NAME}${process.platform === "win32" ? ".exe" : ""}`
const ROOT = path.join(import.meta.dir, "..", "..")

/** The npm package that brings the prebuilt helper for a platform. */
export function helperPackage(platform: string = process.platform, arch: string = process.arch) {
  return [pkg.name, platform, arch].join("-")
}

/** Where npm put the helper's package, if it installed one. */
function packaged() {
  try {
    const resolve = createRequire(path.join(ROOT, "package.json")).resolve
    return path.join(resolve(`${helperPackage()}/package.json`), "..", "bin", FILE)
  } catch {
    return undefined
  }
}

/** OPENCODE_SAYSO_HOST if it is set; else the one built in this checkout, else the installed one. */
export function findHelper(): string {
  const named = process.env.OPENCODE_SAYSO_HOST
  const places = named ? [named] : [path.join(ROOT, "native", "target", "release", FILE), packaged()]
  for (const place of places) if (place && existsSync(place)) return place
  throw new Error(
    `There is no audio helper here (${process.platform}-${process.arch}). To get one, install the plugin again, or run "cargo build --release" in ${path.join(ROOT, "native")}.`,
  )
}

export const timers: Timers = {
  now: Date.now,
  after(ms, run) {
    const id = setTimeout(run, ms)
    return () => clearTimeout(id)
  },
  every(ms, run) {
    const id = setInterval(run, ms)
    return () => clearInterval(id)
  },
}

async function pipe(stream: ReadableStream<Uint8Array>, take: (text: string) => void) {
  // A character may arrive split between two chunks.
  const decoder = new TextDecoder()
  for await (const chunk of stream) take(decoder.decode(chunk, { stream: true }))
}

export class HelperProcess extends HelperLink {
  constructor(binary: string, listener: HelperListener = {}) {
    super(listener, timers)
    const child = Bun.spawn([binary], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, RUST_BACKTRACE: "0" },
    })
    const stdin = child.stdin as FileSink
    this.attach({
      write: (line) => {
        stdin.write(line)
        stdin.flush()
      },
      kill: () => child.kill(),
    })
    const drained = [pipe(child.stdout, (text) => this.output(text)), pipe(child.stderr, (text) => this.errors(text))]
    // Its exit is reported once everything it wrote has been read.
    void Promise.allSettled([child.exited, ...drained]).then(() => this.exit(child.exitCode))
  }
}

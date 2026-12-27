import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

import type { FileSink } from "bun"

import { HelperLink, type HelperCallbacks } from "../../gui/call/helper"
import type { Timers } from "../../gui/call/timers"
import pkg from "../../package.json" with { type: "json" }

export type { HelperCallbacks, HelperEvent } from "../../gui/call/helper"

export const BINARY_NAME = "opencode-sayso-host"
const BINARY = process.platform === "win32" ? `${BINARY_NAME}.exe` : BINARY_NAME
const ROOT = path.resolve(import.meta.dir, "../..")

/** The npm package that brings the prebuilt helper for a platform. */
export const helperPackage = (platform: string = process.platform, arch: string = process.arch) =>
  `${pkg.name}-${platform}-${arch}`

/** The one npm installed beside the plugin, if it did. */
function installed() {
  try {
    const manifest = createRequire(path.join(ROOT, "package.json")).resolve(`${helperPackage()}/package.json`)
    return path.join(path.dirname(manifest), "bin", BINARY)
  } catch {
    return undefined
  }
}

/** The helper built in this checkout, else the installed one; OPENCODE_SAYSO_HOST overrides both. */
export function findHelper(): string {
  const named = process.env.OPENCODE_SAYSO_HOST
  const built = path.join(ROOT, "native", "target", "release", BINARY)
  const found = (named ? [named] : [built, installed()]).find((binary) => binary && existsSync(binary))
  if (!found)
    throw new Error(
      `There is no audio helper for ${process.platform}-${process.arch}. Install the plugin again, or run "cargo build --release" in ${path.join(ROOT, "native")}.`,
    )
  return found
}

export const timers: Timers = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
  every(ms, run) {
    const timer = setInterval(run, ms)
    return () => clearInterval(timer)
  },
}

async function read(stream: ReadableStream<Uint8Array>, take: (text: string) => void) {
  const decoder = new TextDecoder()
  for await (const chunk of stream) take(decoder.decode(chunk, { stream: true }))
}

/** A opencode-sayso-host started from this process. */
export class HelperProcess extends HelperLink {
  constructor(binary: string, callbacks: HelperCallbacks = {}) {
    super(callbacks, timers)
    const child = Bun.spawn([binary], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, RUST_BACKTRACE: "0" },
    })
    this.attach({
      write(line) {
        const stdin = child.stdin as FileSink
        stdin.write(line)
        stdin.flush()
      },
      kill: () => child.kill(),
    })
    const output = read(child.stdout, (text) => this.output(text))
    const errors = read(child.stderr, (text) => this.errors(text))
    // Everything it wrote is read before its exit is reported.
    void Promise.allSettled([child.exited, output, errors]).then(() => this.exit(child.exitCode))
  }
}

/**
 * The platforms the audio helper is prebuilt for, keyed by Node's `${process.platform}-${process.arch}`,
 * each with what npm is told of it, how rustc names it and which GitHub runner builds it. Run by
 * itself this prints the build workflow's matrix.
 */
import { BINARY_NAME } from "../src/tui/helper"

export const TARGETS = {
  "darwin-arm64": { os: "darwin", cpu: "arm64", triple: "aarch64-apple-darwin", runner: "macos-15" },
  // Built on Apple silicon, so the runner cannot try what it built.
  "darwin-x64": { os: "darwin", cpu: "x64", triple: "x86_64-apple-darwin", runner: "macos-15", cross: true },
  "linux-x64": { os: "linux", cpu: "x64", libc: "glibc", triple: "x86_64-unknown-linux-gnu", runner: "ubuntu-22.04" },
  "linux-arm64": {
    os: "linux",
    cpu: "arm64",
    libc: "glibc",
    triple: "aarch64-unknown-linux-gnu",
    runner: "ubuntu-22.04-arm",
  },
  "win32-x64": { os: "win32", cpu: "x64", triple: "x86_64-pc-windows-msvc", runner: "windows-2022" },
} as const satisfies Record<string, Platform>

export interface Platform {
  os: "darwin" | "linux" | "win32"
  cpu: "arm64" | "x64"
  libc?: "glibc"
  triple: string
  runner: string
  cross?: boolean
}

export type Target = keyof typeof TARGETS

/** What cargo calls the helper on a platform. */
export const binaryName = (target: Target) => (TARGETS[target].os === "win32" ? `${BINARY_NAME}.exe` : BINARY_NAME)

/** What a built helper is called where the five lie side by side. */
export const stagedName = (target: Target) => `${BINARY_NAME}-${target}${TARGETS[target].os === "win32" ? ".exe" : ""}`

export const matrix = () => ({
  include: (Object.keys(TARGETS) as Target[]).map((target) => {
    const { triple, runner, cross }: Platform = TARGETS[target]
    return { target, triple, runner, smoke: !cross, built: binaryName(target), staged: stagedName(target) }
  }),
})

if (import.meta.main) console.log(`matrix=${JSON.stringify(matrix())}`)

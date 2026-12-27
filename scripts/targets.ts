/** Platforms the audio helper is prebuilt for, keyed by Node's `${process.platform}-${process.arch}`. */
export const TARGETS = {
  "darwin-arm64": { os: "darwin", cpu: "arm64" },
  "darwin-x64": { os: "darwin", cpu: "x64" },
  "linux-x64": { os: "linux", cpu: "x64", libc: "glibc" },
  "linux-arm64": { os: "linux", cpu: "arm64", libc: "glibc" },
  "win32-x64": { os: "win32", cpu: "x64" },
} as const satisfies Record<string, { os: string; cpu: string; libc?: string }>

export type Target = keyof typeof TARGETS

import { expect, test } from "bun:test"

import manifest from "../package.json" with { type: "json" }
import { matrix, TARGETS } from "../scripts/targets"
import { helperPackage } from "../src/tui/helper"

test("the helper packages are named as the plugin looks for them", () => {
  for (const [target, { os, cpu }] of Object.entries(TARGETS)) {
    expect(target).toBe(`${os}-${cpu}`)
    expect(helperPackage(os, cpu)).toBe(`${manifest.name}-${target}`)
  }
})

test("the build has a runner for each platform, and tries all it can run", () => {
  const { include } = matrix()
  expect(include.map((entry) => entry.target as string)).toEqual(Object.keys(TARGETS))
  expect(include.filter((entry) => !entry.smoke).map((entry) => entry.target)).toEqual(["darwin-x64"])
  expect(include.at(-1)).toEqual({
    target: "win32-x64",
    triple: "x86_64-pc-windows-msvc",
    runner: "windows-2022",
    smoke: true,
    built: "opencode-sayso-host.exe",
    staged: "opencode-sayso-host-win32-x64.exe",
  })
})

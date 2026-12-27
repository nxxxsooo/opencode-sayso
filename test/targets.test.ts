import { expect, test } from "bun:test"

import manifest from "../package.json" with { type: "json" }
import { TARGETS } from "../scripts/targets"
import { helperPackage } from "../src/tui/helper"

test("the helper packages are named as the plugin looks for them", () => {
  for (const [target, { os, cpu }] of Object.entries(TARGETS)) {
    expect(target).toBe(`${os}-${cpu}`)
    expect(helperPackage(os, cpu)).toBe(`${manifest.name}-${target}`)
  }
})

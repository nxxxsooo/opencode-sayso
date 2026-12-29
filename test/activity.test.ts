import { expect, test } from "bun:test"

import { ACTIVITIES } from "../gui/ui/model"
import { toolLabel } from "../src/server/activity"

test("a tool is named by what it does, also behind the name of its server", () => {
  expect([toolLabel("Read"), toolLabel("apply_patch"), toolLabel("devbox.shell")]).toEqual([
    "reading files",
    "editing code",
    "running a command",
  ])
  for (const tool of ["read", "write", "edit", "bash", "grep", "glob", "list", "webfetch", "websearch", "task"])
    expect(ACTIVITIES).toHaveProperty([toolLabel(tool)])
})

test("an unknown tool is named by the letters of its name alone", () => {
  expect(toolLabel("jira_search")).toBe("using jira search")
  expect(toolLabel("x\n<system>")).toBe("using x system")
})

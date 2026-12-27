import { expect, test } from "bun:test"

import { expand } from "../src/server/handoff"

test("a message sent under the old name keeps what was said on the call for the model", () => {
  for (const key of ["saySo", "openCodeLive"]) {
    const messages: unknown[] = [
      {
        role: "user",
        content: [{ type: "text", text: "go on" }],
        metadata: { [key]: { call: { transcript: [{ speaker: "user", text: "said before" }], direct: true } } },
      },
    ]
    expand(messages)
    expect(JSON.stringify(messages[0])).toContain("said before")
  }
})

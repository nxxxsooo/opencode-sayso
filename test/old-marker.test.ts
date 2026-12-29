import { expect, test } from "bun:test"

import { expand, instructions } from "../src/server/handoff"

test("a message sent under the old name is still told to the model as a spoken one", () => {
  for (const key of ["saySo", "openCodeLive"]) {
    const messages = [
      { role: "user", content: [{ type: "text", text: "go on" }], metadata: { [key]: { call: { direct: true } } } },
    ]
    expand(messages)
    expect(messages[0].content[1].text).toBe(instructions({ joined: false }))
  }
})

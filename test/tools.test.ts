import { describe, expect, test } from "bun:test"

import type { ToolContext } from "../src/server/line"
import { SESSION_TOOLS, TOOLS, runTool, voiceToolActs, voiceToolLabel, type ToolTarget } from "../src/server/tools"

const context: ToolContext = { commit: () => {}, said: () => [], tell: () => {} }

function target() {
  const calls: unknown[][] = []
  const record =
    (name: string, result: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args])
      return result
    }
  const bridge = {
    send: async (...args: unknown[]) => record("send", "sent")(...args),
    status: record("status", "idle"),
    read: async (...args: unknown[]) => record("read", "history")(...args),
    cancel: async (...args: unknown[]) => record("cancel", "stopped")(...args),
    permissions: async (...args: unknown[]) => record("permissions", "none")(...args),
    endCall: record("endCall", "bye"),
  } as unknown as ToolTarget
  return { bridge, calls }
}

describe("realtime tools", () => {
  test("Grok is offered exactly the six session tools, as functions", () => {
    expect(SESSION_TOOLS.map((tool) => tool.name)).toEqual([
      "main_send",
      "main_status",
      "main_read",
      "main_stop",
      "main_permissions",
      "end_call",
    ])
    for (const tool of SESSION_TOOLS) {
      expect(tool.type).toBe("function")
      expect(tool.description.length).toBeGreaterThan(20)
      expect(tool.parameters.type).toBe("object")
      expect(tool).not.toHaveProperty("label")
    }
  })

  test("a handoff takes the user's words from the call, not from Grok, and steers unless asked to wait", () => {
    const tool = TOOLS.find((item) => item.name === "main_send")!
    // Which turns, and which words, is the server's to say. Grok's part is one optional sentence.
    expect(Object.keys(tool.parameters.properties)).toEqual(["note", "delivery"])
    expect(tool.parameters).not.toHaveProperty("required")
    expect(tool.description).toContain("exactly as they said them")
    expect(tool.description).toContain("Do not rewrite, summarise or add")
    expect(tool.description).toContain("have not finished their sentence")
    expect(tool.description).not.toMatch(/brief|interpret/i)
    expect(tool.parameters.properties.note.description).toStartWith("Usually left out. One sentence")
    expect(tool.parameters.properties.delivery.enum).toEqual(["steer", "queue"])
    expect(tool.parameters.properties.delivery.description).toStartWith("steer (default)")
    expect(tool.parameters.properties.delivery.description).toContain("only when the user asks")
  })

  test("no tool allows or rejects a permission request", async () => {
    expect(TOOLS.find((item) => item.name === "main_permissions")!.description).toContain("on screen only")
    const { bridge, calls } = target()
    await expect(
      runTool(bridge, "main_permission_reply", '{"requestID":"per_1","decision":"once"}', context),
    ).rejects.toThrow("Unknown tool")
    expect(calls).toEqual([])
  })

  test("tools that change something are told apart from tools that look", () => {
    expect(TOOLS.filter((tool) => voiceToolActs(tool.name)).map((tool) => tool.name)).toEqual([
      "main_send",
      "main_stop",
      "end_call",
    ])
    // A tool nobody knows is not trusted to be harmless.
    expect(voiceToolActs("main_delete_everything")).toBe(true)
  })

  test("each tool maps to its bridge operation", async () => {
    const { bridge, calls } = target()
    expect(await runTool(bridge, "main_send", '{"note":"He means hello.txt"}', context)).toBe("sent")
    expect(await runTool(bridge, "main_send", '{"delivery":"queue"}', context)).toBe("sent")
    expect(await runTool(bridge, "main_send", '{"note":"x","delivery":"bogus"}', context)).toBe("sent")
    expect(await runTool(bridge, "main_status", "{}", context)).toBe("idle")
    expect(await runTool(bridge, "main_status", "", context)).toBe("idle")
    expect(await runTool(bridge, "main_read", '{"turns":3}', context)).toBe("history")
    expect(await runTool(bridge, "main_read", "{}", context)).toBe("history")
    expect(await runTool(bridge, "main_stop", "{}", context)).toBe("stopped")
    expect(await runTool(bridge, "main_permissions", "{}", context)).toBe("none")
    expect(await runTool(bridge, "end_call", "{}", context)).toBe("bye")
    expect(calls).toEqual([
      ["send", "He means hello.txt", "steer", context],
      ["send", "", "queue", context],
      ["send", "x", "steer", context],
      ["status"],
      ["status"],
      ["read", 3],
      ["read", 8],
      ["cancel", context],
      ["permissions"],
      ["endCall", context],
    ])
  })

  test("unknown tools and malformed arguments fail", async () => {
    const { bridge, calls } = target()
    await expect(runTool(bridge, "main_delete_everything", "{}", context)).rejects.toThrow("Unknown tool")
    await expect(runTool(bridge, "main_send", "{not json", context)).rejects.toThrow()
    expect(calls).toEqual([])
  })

  test("each tool has a label for the activity line", () => {
    expect(voiceToolLabel("main_send")).toBe("handing work to OpenCode")
    expect(voiceToolLabel("nope")).toBe("working")
  })
})

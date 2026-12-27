import { describe, expect, test } from "bun:test"

import { expand, instructions, opening, spokenPassage } from "../src/server/handoff"

describe("a message spoken on a direct call, for the coding agent", () => {
  test("is said to be speech as transcribed, with a passage to be read by a voice, and no word of Grok", () => {
    const told = instructions({ transcript: [], direct: true })
    expect(told).toContain("spoken by the user on a voice call")
    expect(told).toContain("a word may be misheard")
    expect(told).toContain("A voice reads this paragraph to the user word for word, and nothing else of your answer")
    expect(told).toContain("starts with 🔊")
    // A small model took "begin with the result" for leave to report one it had not produced.
    expect(told).toContain("Never say that something was done unless a tool of yours has done it")
    expect(told).not.toContain("Grok")
    expect(told).not.toContain("<call_transcript>")
    expect(told).not.toContain("carry on with that work")
    expect(instructions({ transcript: [], direct: true, joined: true })).toContain("carry on with that work")
  })

  test("reaches the model with the message, and leaves the stored words alone", () => {
    const stored = {
      role: "user",
      content: [{ type: "text", text: "帮我跑一遍测试。" }],
      metadata: { saySo: { taskID: "task_1", call: { transcript: [], direct: true, joined: false } } },
    }
    const typed = { role: "user", content: [{ type: "text", text: "typed" }] }
    const messages: unknown[] = [typed, stored]
    expand(messages)
    expect(messages[0]).toBe(typed)
    expect(stored.content).toHaveLength(1)
    const sent = (messages[1] as typeof stored).content
    expect(sent[0].text).toBe("帮我跑一遍测试。")
    expect(sent[1].text).toBe(instructions({ transcript: [], direct: true }))
  })
})

describe("the opening of an answer that marks no passage", () => {
  test("is the answer itself when it is short, without its markdown", () => {
    expect(opening("**测试都通过了**，一共 `364` 个。", 200)).toBe("测试都通过了，一共 364 个。")
    expect(opening("See [the log](https://example.com/log) for more.", 200)).toBe("See the log for more.")
  })

  test("is whole sentences, as many as fit", () => {
    const answer =
      "The tests pass. All 364 of them ran in eleven seconds. The slowest was the relay test, which waits for a socket to close before it can go on."
    expect(opening(answer, 60)).toBe("The tests pass. All 364 of them ran in eleven seconds.")
    expect(opening("测试都通过了。一共三百六十四个。最慢的是中继那一个，它要等套接字关上才能继续。", 20)).toBe(
      "测试都通过了。一共三百六十四个。",
    )
  })

  test("leaves out code, tables, headings and list marks", () => {
    const answer =
      "## Result\n\n- The tests pass.\n- Nothing else changed.\n\n```sh\nbun test\n```\n\n| file | ok |\n|---|---|\n| a.ts | yes |"
    expect(opening(answer, 200)).toBe("Result The tests pass. Nothing else changed.")
  })

  test("is the whole first sentence where even that is longer", () => {
    const sentence = `${"很长的一句话".repeat(60)}。`
    expect(opening(`${sentence}后面还有。`, 50)).toBe(sentence)
  })

  test("ends with an item of a list, not inside it", () => {
    const answer = "- 第一项没有句号\n- 第二项也没有\n- 第三项还是没有"
    expect(opening(answer, 18)).toBe("第一项没有句号 第二项也没有")
  })

  test("is nothing when the answer is only code", () => {
    expect(opening("```\nok\n```", 200)).toBe("")
  })
})

describe("a marked passage", () => {
  test("is every paragraph that opens with the mark", () => {
    expect(spokenPassage("🔊 第一段。\n\n🔊 第二段。\n\n屏幕上的细节。\n\n🔊 第三段。")).toBe(
      "第一段。 第二段。 第三段。",
    )
  })

  test("goes on through a marked quotation of several paragraphs", () => {
    expect(spokenPassage("> 🔊 第一段。\n>\n> 第二段。\n\n细节。")).toBe("第一段。 第二段。")
  })

  test("is not looked for in code", () => {
    expect(spokenPassage("```\n🔊 示例。\n```")).toBeUndefined()
  })
})

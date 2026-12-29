import { describe, expect, test } from "bun:test"

import { pieces, prose } from "../src/server/prose"

const ANSWER = `🔊 测试都通过了，一共三百六十四个。

## 改动

- 登录页的按钮挪到了右边
- 见 [设计稿](https://example.com/a)，在 \`src/server/direct.ts:12\`

| 文件 | 行 |
| --- | --- |
| a.ts | 1 |

\`\`\`mermaid
graph TD; A-->B
\`\`\`

Run \`bun test\` before you merge. See https://example.com/b and ./scripts/e2e-direct.ts for more`

describe("what of an answer is read", () => {
  test("is its headings, paragraphs and items in order, and nothing that is for the eyes", () => {
    expect(prose(ANSWER)).toEqual([
      "测试都通过了，一共三百六十四个。",
      "改动。",
      "登录页的按钮挪到了右边。",
      "见设计稿，在。",
      "a.ts：1.",
      "Run bun test before you merge. See and for more.",
    ])
  })

  test("is its tables too, row by row, with the columns' names where there are several", () => {
    expect(
      prose("| 形式 | 怎么考 |\n|---|---|\n| **结构化** | 一问一答。 |\n| 无领导 | 一组人讨论 |\n\n## 题型"),
    ).toEqual(["结构化：一问一答。", "无领导：一组人讨论。", "题型。"])
    expect(prose("| 卷 | 题量 | 时长 |\n|:--|--:|---|\n| 行测 | 135 | 120 分钟 |\n| 申论 |  | 180 分钟 |")).toEqual([
      "行测：题量 135，时长 120 分钟。",
      "申论：时长 180 分钟。",
    ])
    expect(
      prose("| 题型 | 例题 | 要点 |\n|---|---|---|\n| 应急 | 办事大厅系统突然故障，怎么处理？ | 稳住现场 → 逐项解决 |"),
    ).toEqual(["应急。例题：办事大厅系统突然故障，怎么处理？要点：稳住现场，逐项解决。"])
    expect(prose("Before:\n\nName | Size\n--- | ---\nold | 3 MB\na \\| b | 1 MB\n\nAfter")).toEqual([
      "Before:",
      "old: 3 MB.",
      "a | b: 1 MB.",
      "After.",
    ])
  })

  test("names a file by its last part, reads a row whose first cell is a sign, and what only looks like a table stays a sentence", () => {
    expect(prose("| File | Lines |\n|---|---|\n| src/a.ts | 12 |\n| the rest | 3 |")).toEqual([
      "a.ts: 12.",
      "the rest: 3.",
    ])
    expect(prose("| | Fix |\n|---|---|\n| ✅ | lands Tuesday |")).toEqual(["lands Tuesday."])
    expect(prose("| | Fix |\n|---|---|\n| https://a.b/report?mode=raw | done |\n| ![](map.png) | drawn |")).toEqual([
      "done.",
      "drawn.",
    ])
    expect(prose("Use a | b here.")).toEqual(["Use a | b here."])
  })

  test("is found quickly in a long run of dashes", () => {
    const began = performance.now()
    prose(`a | b\n${"-".repeat(50_000)}x`)
    prose(`| a | b |\n| - | - |\n| ${"-".repeat(50_000)}x | c |`)
    expect(performance.now() - began).toBeLessThan(300)
  })

  test("keeps ordinary words with a slash or a dot in them", () => {
    expect(prose("Use TCP/IP and v2.6 of it, and/or wait.")).toEqual(["Use TCP/IP and v2.6 of it, and/or wait."])
  })

  test("is given to a voice sentence by sentence first, so that it starts early", () => {
    expect(pieces(["第一句。第二句。第三句。第四句。"], 10)).toEqual(["第一句。", "第二句。第三句。", "第四句。"])
    for (const piece of pieces(["很".repeat(500)], 100)) expect(piece.length).toBeLessThanOrEqual(100)
  })
})

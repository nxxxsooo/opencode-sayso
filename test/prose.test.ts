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
      "Run bun test before you merge. See and for more.",
    ])
  })

  test("keeps ordinary words with a slash or a dot in them", () => {
    expect(prose("Use TCP/IP and v2.6 of it, and/or wait.")).toEqual(["Use TCP/IP and v2.6 of it, and/or wait."])
  })

  test("is given to a voice sentence by sentence first, so that it starts early", () => {
    expect(pieces(["第一句。第二句。第三句。第四句。"], 10)).toEqual(["第一句。", "第二句。第三句。", "第四句。"])
    for (const piece of pieces(["很".repeat(500)], 100)) expect(piece.length).toBeLessThanOrEqual(100)
  })
})

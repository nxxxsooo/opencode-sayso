import { describe, expect, test } from "bun:test"

import { decides, type Question, type Said } from "../src/server/consent"

const QUESTION: Question = { requestID: "per_1", heard: { at: 1_000, connection: 2 } }
const SAID: Said = { requestID: "per_1", began: 1_001, connection: 2 }

describe("the one rule for what may decide a permission request", () => {
  const table: [string, Question | undefined, Said, boolean][] = [
    ["an answer to this question, begun after it was heard, on the same connection", QUESTION, SAID, true],
    ["no question open", undefined, SAID, false],
    ["a question not heard to its end", { requestID: "per_1" }, SAID, false],
    ["said to another question", QUESTION, { ...SAID, requestID: "per_0" }, false],
    ["a beginning that is not known", QUESTION, { ...SAID, began: undefined }, false],
    ["begun before the question ended", QUESTION, { ...SAID, began: 999 }, false],
    ["begun as the question ended", QUESTION, { ...SAID, began: 1_000 }, false],
    ["begun on the connection before", QUESTION, { ...SAID, connection: 1 }, false],
    ["heard on a connection that has gone since", QUESTION, { ...SAID, connection: 3 }, false],
  ]
  for (const [what, question, said, expected] of table)
    test(`${what}: ${expected ? "decides" : "does not"}`, () => expect(decides(question, said)).toBe(expected))
})

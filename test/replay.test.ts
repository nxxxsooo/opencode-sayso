import { describe, expect, mock, test } from "bun:test"

import { marked, reading } from "../gui/ui/model"
import { passageOf, passagesOf, readingOf, restOf, sourcesOf } from "../src/server/replay"
import { fakeCall, LOCATION, STARTED } from "./support/call"

/** What is read from where it was asked to begin. */
async function saidOf(...args: Parameters<typeof readingOf>) {
  const read = await readingOf(...args)
  return read && read.pieces.slice(read.from)
}

const text = (value: string) => ({ type: "text", text: value })
const session = (messages: unknown[]) => ({ session: { context: async () => messages } }) as never
const said = (id: string, ...content: unknown[]) => ({ id, type: "assistant", content })

describe("the passage of an answer read again", () => {
  const messages = [
    { id: "u1", type: "user" },
    { id: "a1", type: "assistant", content: [text("我先看一下。"), { type: "tool" }] },
    { id: "a2", type: "assistant", content: [text("🔊 **都通过了。**\n\n细节在屏幕上。")] },
    { id: "u2", type: "user" },
    { id: "a3", type: "assistant", content: [text("没有朗读段落。")] },
    { id: "u3", type: "user" },
    { id: "a4", type: "assistant", content: [text("🔊 下一条。")] },
  ]

  test("is found through the whole answer, which its first message names", async () => {
    expect(await passageOf(session(messages), "ses", "a1")).toBe("都通过了。")
  })

  test("is not borrowed from the next answer, or taken from a message that is not there", async () => {
    const none = await Promise.all(["a3", "u1", "gone"].map((id) => passageOf(session(messages), "ses", id)))
    expect(none).toEqual([undefined, undefined, undefined])
  })
})

test("a long answer asked for in full is all there, and so is a long passage", async () => {
  const long = "这一句话会重复很多次。".repeat(3_000)
  const messages = session([{ id: "a1", type: "assistant", content: [text(`🔊 ${long}`)] }])
  expect((await saidOf(messages, "ses", "a1"))!.join("")).toBe(long)
  expect(await passageOf(messages, "ses", "a1")).toBe(long)
})

describe("an answer with tools in it", () => {
  const tool = { type: "tool" }
  const messages = session([
    { id: "u1", type: "user" },
    said("a1", text("I'll check **the file**."), tool),
    said("a2", { type: "reasoning", text: "hm" }, text("It is fine.")),
    said("a3", text("Nothing to change."), tool, text("```\nonly code\n```"), tool),
    { id: "i1", type: "idle" },
    { id: "s1", type: "synthetic", text: "a background result" },
    said("a4", text("The job finished, and every one of its many checks passed without a fault."), tool, text("Done.")),
    { id: "sh", type: "shell" },
    said("a5", text("After the command.")),
  ])

  const titles = async (id: string) =>
    (await passagesOf(messages, "ses", id)).passages.map((passage) => passage.sections.map((each) => each.title))

  test("is parted at the tool calls and named by first words, whichever of its steps is asked about", async () => {
    expect(await titles("a2")).toEqual([
      ["I'll check the file."],
      ["It is fine.", "Nothing to change."],
      ["The job finished, and every one of its…"],
      ["Done."],
    ])
    expect(await passagesOf(messages, "ses", "a2")).toMatchObject({ turn: "a1", holding: [1] })
    expect((await passagesOf(messages, "ses", "a4")).holding).toEqual([2, 3])
  })

  test("is read from a place on, up to another or to its end", async () => {
    const { revision } = await passagesOf(messages, "ses", "a1")
    const from = { passage: 1, at: 0 }
    const read = async (to?: typeof from) => (await saidOf(messages, "ses", "a1", { from, to, revision }))!
    expect(await read({ passage: 1, at: 1 })).toEqual(["It is fine.", "Nothing to change."])
    expect((await read()).join(" ")).toEndWith("Done.")
    expect((await saidOf(messages, "ses", "a1"))!.join(" ")).toContain("Done.")
  })

  test("is not read by places taken from what it no longer says", async () => {
    const part = { from: { passage: 1, at: 0 }, revision: "0123456789abcdef" }
    expect(await saidOf(messages, "ses", "a1", part)).toBeUndefined()
    const { revision } = await passagesOf(messages, "ses", "a1")
    expect(await saidOf(messages, "ses", "gone", { ...part, revision })).toBeUndefined()
  })

  // The app starts an answer of its own, with its own button, after a command the user ran.
  test("does not run on into the answer after a shell command", async () => {
    expect((await saidOf(messages, "ses", "a1"))!.join(" ")).not.toContain("After the command.")
    expect(await titles("a5")).toEqual([["After the command."]])
  })
})

const PLANNED = [
  "🔊 I reviewed it and the plan is below.",
  "",
  "## Plan for the loop skill",
  "",
  "Two changes are needed. The second is small.",
  "",
  "| File | Lines |",
  "|---|---|",
  "| src/loop/SKILL.md | 12 |",
  "",
  "1. Move the gate.",
  "2. Test it.",
].join("\n")

test("an answer read by itself up to its marked paragraph goes on from the heading after it", async () => {
  const messages = session([said("a1", text(PLANNED))])
  const { next, revision, passages } = await passagesOf(messages, "ses", "a1")
  expect(passages[0]!.sections.map((each) => each.title)).toEqual([
    "I reviewed it and the plan is below.",
    "Plan for the loop skill.",
  ])
  const read = (await saidOf(messages, "ses", "a1", { from: next, revision }))!
  expect(read[0]).toStartWith("Plan for the loop skill. ")
  expect(read.join(" ")).toContain("Test it.")
  expect(read.join(" ")).not.toContain("I reviewed it")
})

test("an answer without headings is parted by paragraph, a list or a table as one", async () => {
  const answer =
    "Intro.\n\n- one\n\n  still one\n- two\n\n| a | b |\n|---|---|\n| c | d |\n| e | f |\n\n```\ncode\n```\nLast."
  const { passages } = await passagesOf(session([said("a1", text(answer))]), "ses", "a1")
  expect(passages[0]!.sections.map((each) => each.title)).toEqual(["Intro.", "one.", "c: d.", "Last."])
})

/** An answer of many tool calls, with code between its words. */
const WORKED = session([
  { id: "u1", type: "user" },
  ...Array.from({ length: 20 }, (_, index) =>
    said(
      `a${index}`,
      text(`Step ${index} begins.\n\n\`\`\`sh\nrm -rf build${index}\n\`\`\`\n\nStep ${index} is done.`),
      { type: "tool" },
    ),
  ),
  { id: "u2", type: "user" },
  said("b1", text("Step 3 begins. And a newer answer has it too.")),
])

test("a middle section of an answer with many tool calls and code is read alone or on to the end", async () => {
  const { passages, revision } = await passagesOf(WORKED, "ses", "a0")
  const { at, to } = passages[11]!.sections[1]!
  const part = { from: { passage: 11, at }, revision }
  expect(await saidOf(WORKED, "ses", "a0", { ...part, to: { passage: 11, at: to } })).toEqual(["Step 11 is done."])
  const rest = (await saidOf(WORKED, "ses", "a0", part))!.join(" ")
  expect(rest).toStartWith("Step 11 is done.")
  expect(rest).toEndWith("Step 19 is done.")
  expect(rest).not.toContain("rm -rf")
})

describe("what was copied", () => {
  // The app's interface library, which the file that finds the text imports, is not there to load.
  mock.module("@opencode/ui", () => ({ default: {} }))
  // Not followed by the type check: the file is written against the desktop app's own types.
  const source: string = "../gui/replay"
  type Found = { turn: string; revision: string; from: never; to: never } | undefined
  const found = async (copied: string, messageID?: string): Promise<Found> =>
    (await import(source)).find(copied, await sourcesOf(WORKED, "ses"), messageID)
  const only = async (copied: string, messageID?: string) => {
    const { turn, ...part } = (await found(copied, messageID))!
    return (await saidOf(WORKED, "ses", turn, part))!.join(" ")
  }

  test("is found where it starts in the middle of a sentence, and read by whole sentences", async () => {
    expect(await only("begins.\n\nrm -rf build7", "a7")).toBe("Step 7 begins.")
    expect(await only("7 is do", "a7")).toBe("Step 7 is done.")
  })

  test("is found across blocks, passages and their code", async () => {
    const copied = "5 is done.\nStep 6 begins.\nrm -rf build6\nStep 6"
    expect(await only(copied, "a0")).toBe("Step 5 is done. Step 6 begins. Step 6 is done.")
    const { turn, revision, from } = (await found(copied, "a0"))!
    expect((await saidOf(WORKED, "ses", turn, { from, revision }))!.join(" ")).toEndWith("Step 19 is done.")
  })

  test("is taken from the answer of the message asked about where it stands twice, else from the latest", async () => {
    expect((await found("Step 3 begins.", "a0"))!.turn).toBe("a0")
    expect((await found("Step 3 begins.", "b1"))!.turn).toBe("b1")
    expect((await found("Step 3 begins."))!.turn).toBe("b1")
  })

  const RAN = session([
    said("a1", text("The build finished without errors."), { type: "tool" }),
    said("a2", text("All the tests pass on this computer."), { type: "tool" }),
    said("a3", text("I pushed nothing to the server.")),
  ])
  const OUTPUT = "Ran shell\nls -la /var/log\ntotal 48 drwxr-xr-x\nsystem.log"
  const span = async (...copied: string[]) => {
    const answers = await sourcesOf(RAN, "ses")
    const { turn, from, to, revision } = (await import(source)).find(copied.join("\n"), answers, "a1")
    return (await saidOf(RAN, "ses", turn, { from, to, revision }))!.join(" ")
  }

  test("is found across a tool call, whose output is in no answer", async () => {
    expect(await span("finished without errors.", OUTPUT, "All the tests pass")).toBe(
      "The build finished without errors. All the tests pass on this computer.",
    )
  })

  test("is found where it begins or ends in a tool call's output", async () => {
    expect(await span(OUTPUT, "All the tests pass on this computer.", OUTPUT, "I pushed nothing to the")).toBe(
      "All the tests pass on this computer. I pushed nothing to the server.",
    )
    expect(await span("The build finished without errors.", OUTPUT)).toBe("The build finished without errors.")
  })

  test("is not placed by a short word that an answer happens to have", async () => {
    expect(await found("Password\nStep\nhunter2-s3cret\ndone", "a0")).toBeUndefined()
    expect(await found("密码\n完成\nhunter2", "a0")).toBeUndefined()
    // Beside a line that does place it, such a word adds nothing.
    expect(await span("server", "All the tests pass on this computer.", "hunter2-s3cret")).toBe(
      "All the tests pass on this computer.",
    )
  })

  test("goes on after the code where only code was copied, and has nothing of its own to read", async () => {
    const answered = session([
      said("a1", text("Before it."), { type: "tool" }),
      said("a2", text("```sh\nmake release VERSION=2\n```"), { type: "tool" }),
      said("a3", text("After it.")),
    ])
    const { turn, from, to, revision } = (await import(source)).find(
      "make release VERSION=2",
      await sourcesOf(answered, "ses"),
      "a1",
    )
    expect(await saidOf(answered, "ses", turn, { from, revision })).toEqual(["After it."])
    expect(await saidOf(answered, "ses", turn, { from, to, revision })).toEqual([])
    expect((await passagesOf(answered, "ses", "a2")).holding).toEqual([])
  })

  // As the app (2.7.0) copies it: bullets as hyphens, no asterisks and no backquotes.
  test("is found over a list with bold words and code in it, and only what is in an answer is", async () => {
    const list = session([
      said(
        "a1",
        text(
          '## Still open\n- **Two more checks:** "format" and "lint" are not in your `package.json` yet. Say "add them" if you want them.\n- **The release:** I need your word on the version number.',
        ),
      ),
      { id: "u1", type: "user" },
      said("a2", text("The build is green.")),
    ])
    const { find } = await import(source)
    const answers = await sourcesOf(list, "ses")
    const copied =
      '- Two more checks: "format" and "lint" are not in your package.json yet. Say "add them" if you want them.\n- The release: I need your word on the version number'
    const { turn, from, to, revision } = find(copied, answers)
    const read = (await saidOf(list, "ses", turn, { from, to, revision }))!.join(" ")
    expect(turn).toBe("a1")
    expect(read).toStartWith("Two more checks: ")
    expect(read).toEndWith("The release: I need your word on the version number.")
    expect(find("- Two other checks: `README.md` is not in it", answers)).toBeUndefined()
  })

  test("is refused where no answer of the session has it", async () => {
    expect(await found("hunter2-s3cret-token", "a0")).toBeUndefined()
    expect(await found("  \n ", "a0")).toBeUndefined()
    expect(await found("x".repeat(200_000))).toBeUndefined()
  })
})

const on = (phase: string) => reading({ phase } as never)

describe("the button", () => {
  test("is for an answer that opens a paragraph with the mark", () => {
    expect(marked("我先看一下。\n\n🔊 都通过了。")).toBe(true)
    expect(marked("开头写 🔊 的段落会被朗读。")).toBe(false)
  })

  test("is there while a call is on, also while it connects again", () => {
    expect([on("live"), on("reconnecting"), on("reading")]).toEqual([true, true, true])
    expect([on("connecting"), on("idle")]).toEqual([false, false])
  })
})

test("the call asks the server by the message's ID and follows which one is being read", async () => {
  const f = fakeCall()
  expect(await f.core.replay("ses", "msg")).toBe(false)
  await f.core.start({ sessionID: "ses", location: LOCATION })
  expect(await f.core.replay("ses", "msg")).toBe(true)
  expect(f.calls).toContain("rpc.replay ses msg")
  f.emit({ name: "replaying", callID: STARTED.callID, messageID: "msg" })
  expect(f.core.state.replaying).toBe("msg")
  f.emit({ name: "replaying", callID: STARTED.callID })
  expect(f.core.state.replaying).toBeUndefined()
})

test("pieces carry their sections, and none goes over from one into the next", async () => {
  const messages = session([
    said("a1", text("First paragraph. Still the first.\n\nSecond one.\n\n## Third\n\nIn the third.")),
  ])
  expect(await readingOf(messages, "ses", "a1")).toEqual({
    pieces: ["First paragraph. Still the first.", "Second one.", "Third. In the third."],
    sections: [0, 1, 2],
    from: 0,
  })
})

const answered = (reply: string) => session([said("a1", text(reply))])

test("an answer read by itself goes on after what was marked, or after what was said of it", async () => {
  const told = "🔊 All passed.\n\n## Changes\n\nThe login page."
  const rest = await restOf(answered(told), "ses", told, "All passed.")
  expect(rest!.pieces.slice(rest!.from)).toEqual(["Changes. The login page."])
  const plain = "One paragraph.\n\nAnother paragraph."
  const after = await restOf(answered(plain), "ses", plain, "One paragraph.")
  expect(after!.pieces.slice(after!.from)).toEqual(["Another paragraph."])
  expect(await restOf(answered(plain), "ses", plain, plain)).toBeUndefined()
  expect(await restOf(answered(plain), "ses", "Something else.", "")).toBeUndefined()
})

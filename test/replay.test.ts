import { describe, expect, test } from "bun:test"

import { marked, reading } from "../gui/ui/model"
import { passageOf, readingOf } from "../src/server/replay"
import { fakeCall, LOCATION, STARTED } from "./support/call"

const text = (value: string) => ({ type: "text", text: value })
const session = (messages: unknown[]) => ({ session: { context: async () => messages } }) as never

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
  expect((await readingOf(messages, "ses", "a1")).join("")).toBe(long)
  expect(await passageOf(messages, "ses", "a1")).toBe(long)
})

const on = (phase: string, mode: string, reconnecting = false) => reading({ phase, mode, reconnecting } as never)

describe("the button", () => {
  test("is for an answer that opens a paragraph with the mark", () => {
    expect(marked("我先看一下。\n\n🔊 都通过了。")).toBe(true)
    expect(marked("开头写 🔊 的段落会被朗读。")).toBe(false)
  })

  test("is there while a direct call is on, also while it connects again", () => {
    expect([on("live", "direct"), on("connecting", "direct", true)]).toEqual([true, true])
    expect([on("live", "conversation"), on("connecting", "direct"), on("idle", "direct")]).toEqual([
      false,
      false,
      false,
    ])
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

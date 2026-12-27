import { describe, expect, test } from "bun:test"

import { command, decision, filler, from, joined, languageOf, line, question, trailingOff } from "../src/server/phrases"

describe("a fixed phrase", () => {
  test("is the whole of what was said, whatever its punctuation, spacing or capitals", () => {
    expect(command("挂断。")).toBe("hangup")
    expect(command("Hang up.")).toBe("hangup")
    expect(command("停！")).toBe("stop")
    expect(command(" stop it ")).toBe("stop")
    expect(command("静音")).toBe("mute")
    expect(command("发送。")).toBe("send")
    expect(command("撤回")).toBe("withdraw")
    expect(command("Never mind.")).toBe("withdraw")
  })

  test("is only words when it is part of a sentence", () => {
    expect(command("把那个测试先停下来。")).toBeUndefined()
    expect(command("我刚才说挂断的时候它没有反应。")).toBeUndefined()
    expect(command("Stop the server and start it again.")).toBeUndefined()
    // A lone syllable left of a clipped sentence, or a reply to the session, is not a phrase.
    expect(command("发。")).toBeUndefined()
    expect(command("不对。")).toBeUndefined()
    expect(command("")).toBeUndefined()
  })

  test("answers a permission request with this once or no, and with nothing else", () => {
    expect(decision("允许一次。")).toBe("once")
    expect(decision("可以")).toBe("once")
    expect(decision("Allow once.")).toBe("once")
    expect(decision("拒绝。")).toBe("reject")
    expect(decision("No.")).toBe("reject")
    // Not clear enough to act on.
    for (const unclear of ["好", "嗯", "ok", "一直允许", "always", "应该可以吧", "行吧，你看着办"])
      expect(decision(unclear)).toBeUndefined()
  })
})

describe("speech that is not worth a message", () => {
  test("is silence, a filler, or a lone stray syllable", () => {
    for (const nothing of ["", "。", "嗯。", "呃，那个，嗯……", "Um.", "uh, hmm", "我", "啊？"])
      expect(filler(nothing)).toBe(true)
  })

  test("is not a short answer or a sentence that starts with a filler", () => {
    for (const words of [
      "好。",
      "对",
      "可以加。",
      "嗯，可以加。",
      "Yes.",
      "ok",
      "那个按钮改成红色。",
      "然后再跑一遍测试。",
    ])
      expect(filler(words)).toBe(false)
  })
})

describe("a sentence that breaks off", () => {
  // As transcribed on the calls of 25 December.
  test("ends in an ellipsis", () => {
    expect(trailingOff("我...")).toBe(true)
    expect(trailingOff("然后再...")).toBe(true)
    expect(trailingOff("跟智能工程师一…")).toBe(true)
    expect(trailingOff("可以制作一个开关选项。")).toBe(false)
    expect(trailingOff("是这样吗？")).toBe(false)
  })
})

describe("the call's own lines", () => {
  test("are in the language of what the user said", () => {
    expect(languageOf("帮我看一下 package.json")).toBe("zh")
    expect(languageOf("Run the tests.")).toBe("en")
    expect(line("notSent", "zh")).toBe("这句话没有发出去。")
    expect(line("notSent", "en")).toBe("That was not sent.")
  })

  test("name the session an answer comes from when it is not on screen", () => {
    expect(from("修登录页", "测试都通过了。", "zh")).toBe("修登录页：测试都通过了。")
    expect(from(undefined, "All tests pass.", "en")).toBe("Another session: All tests pass.")
  })

  test("put a permission request as a question with two answers", () => {
    expect(question({ action: "bash", what: "git push" }, "zh")).toBe(
      "需要你的许可：bash，git push。允许一次，还是拒绝？",
    )
    expect(question({ action: "edit", what: "README.md" }, "en")).toBe(
      "Permission needed: edit, README.md. Allow once, or reject?",
    )
    expect(question({ action: "webfetch" }, "en")).toBe("Permission needed: webfetch. Allow once, or reject?")
  })
})

describe("words taken down in traditional characters", () => {
  test("are the same fixed phrases", () => {
    expect(["發送", "掛斷電話。", "靜音", "別發", "停下來"].map(command)).toEqual([
      "send",
      "hangup",
      "mute",
      "withdraw",
      "stop",
    ])
    expect(["允許。", "允許一次", "拒絕", "不允許"].map(decision)).toEqual(["once", "once", "reject", "reject"])
    expect(filler("這個，嗯")).toBe(true)
    expect(filler("這個不對")).toBe(false)
  })
})

describe("stretches of one message", () => {
  test("lose the stop that only marks a pause, and keep it between sentences", () => {
    for (const [pieces, text] of [
      [["我已经把。", "模型切成了没有 SSE 的那个"], "我已经把模型切成了没有 SSE 的那个"],
      [["能达到个。", "效果。", "目前ASR的效果还是比较好的。"], "能达到个效果。目前ASR的效果还是比较好的。"],
      [
        ["恢复之后，在线还是排第一。", "静音时按住说话松手后直接发送。"],
        "恢复之后，在线还是排第一。静音时按住说话松手后直接发送。",
      ],
      [
        ["所以，所以这个ASR也是走的Hex，但是这个体验却比Hex本身的那个。", "输入的效果要好一点。"],
        "所以，所以这个ASR也是走的Hex，但是这个体验却比Hex本身的那个输入的效果要好一点。",
      ],
      [["I moved it to the.", "Other folder."], "I moved it to the Other folder."],
      [["It works.", "Now run the tests."], "It works. Now run the tests."],
      [["对。", "就用这个吧？", "好，", "开始"], "对。就用这个吧？好，开始"],
      [["然后…", "再说"], "然后…再说"],
      [["open the", "file"], "open the file"],
    ] as const)
      expect(joined(pieces)).toBe(text)
  })
})

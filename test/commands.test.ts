import { describe, expect, jest, test } from "bun:test"

import { commandsFor, resolveKey, type Actions } from "../src/tui/commands"

const actions = () =>
  ({
    toggle: jest.fn(),
    stop: jest.fn(),
    mute: jest.fn(),
    send: jest.fn(),
    discard: jest.fn(),
    panel: jest.fn(),
    voice: jest.fn(),
    previous: jest.fn(),
    pause: jest.fn(),
    next: jest.fn(),
  }) satisfies Actions

describe("the commands", () => {
  test("keep their names, slash commands and default keys", () => {
    const made = commandsFor(actions())
    expect(made.map((each) => [each.id, each.slash.name, each.bind])).toEqual([
      ["sayso.toggle", "voice", "<leader>v"],
      ["sayso.stop", "voice-stop", false],
      ["sayso.mute", "voice-mute", "ctrl+y"],
      ["sayso.send", "voice-send", undefined],
      ["sayso.discard", "voice-discard", undefined],
      ["sayso.previous", "voice-previous", false],
      ["sayso.pause", "voice-pause", false],
      ["sayso.next", "voice-next", false],
      ["sayso.panel", "voice-panel", "ctrl+s"],
      ["sayso.voice", "voice-pick", false],
    ])
    expect(made[1].slash).toEqual({ name: "voice-stop", aliases: ["hangup"] })
    for (const each of made) {
      expect(each).toMatchObject({ group: "Voice", palette: true })
      expect(each.title.startsWith("Voice call: ")).toBe(true)
    }
  })

  test("run what they are for", () => {
    const act = actions()
    for (const command of commandsFor(act)) command.run()
    for (const each of Object.values(act)) expect(each).toHaveBeenCalledTimes(1)
  })

  test("take the keys of the keybinds option", () => {
    const made = commandsFor(actions(), { toggle: ["ctrl+g", "f9"], mute: false, panel: "none", voice: "f8" })
    const bind = Object.fromEntries(made.map((each) => [each.id, each.bind]))
    expect(bind).toMatchObject({
      "sayso.toggle": "ctrl+g,f9",
      "sayso.mute": false,
      "sayso.panel": false,
      "sayso.voice": "f8",
    })
  })
})

describe("a key in the options", () => {
  test.each([
    [undefined, "ctrl+s"],
    ["ctrl+y", "ctrl+y"],
    [["ctrl+y", "f9"], "ctrl+y,f9"],
    [["", 3], false],
    [false, false],
    [null, false],
    ["none", false],
    ["", false],
    [42, "ctrl+s"],
  ] as const)("%p means %p", (value, key) => {
    expect(resolveKey(value, "ctrl+s")).toBe(key)
  })
})

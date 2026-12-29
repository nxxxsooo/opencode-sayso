import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test"

import { Frames, only, type View } from "../src/tui/clock"
import * as log from "../src/tui/debug"

afterEach(() => {
  mock.restore()
  jest.useRealTimers()
})

function clock() {
  const listeners: (() => void)[] = []
  const frames = new Frames({ onChange: (listener) => (listeners.push(listener), () => listeners.pop()) })
  return { frames, changed: () => listeners[0]?.() }
}

const view = (patch: Partial<View> = {}): View => ({
  root: { isDestroyed: false, destroyRecursively() {} } as never,
  draw: jest.fn(() => undefined),
  ...patch,
})

describe("the frame clock", () => {
  test("keeps a view that throws, draws the others, and reports each new trouble once", () => {
    const report = spyOn(log, "debug").mockImplementation(() => {})
    const { frames, changed } = clock()
    let wrong: string | undefined = "no colour"
    const broken = view({
      draw: () => {
        if (wrong) throw new Error(wrong)
        return undefined
      },
    })
    const fine = view()
    frames.mount(broken)
    frames.mount(fine)
    changed()
    expect(report.mock.calls).toEqual([["view-error", { error: "Error: no colour" }]])
    wrong = undefined
    changed()
    wrong = "no colour"
    changed()
    expect(report).toHaveBeenCalledTimes(2)
    expect(fine.draw).toHaveBeenCalledTimes(4)
    frames.dispose()
  })

  test("runs at the pace of the fastest view that moves, and rests when none does", () => {
    jest.useFakeTimers()
    const { frames, changed } = clock()
    let moving = true
    const slow = view({ draw: jest.fn(() => (moving ? 500 : undefined)) })
    frames.mount(slow)
    jest.advanceTimersByTime(1000)
    expect(slow.draw).toHaveBeenCalledTimes(3)
    moving = false
    changed()
    jest.advanceTimersByTime(5000)
    expect(slow.draw).toHaveBeenCalledTimes(4)
    frames.dispose()
  })

  test("lets go of a view whose place the host has taken away", () => {
    const { frames, changed } = clock()
    const root = { isDestroyed: false }
    const gone = view({ root: root as never, dispose: jest.fn() })
    frames.mount(gone)
    root.isDestroyed = true
    changed()
    changed()
    expect(gone.dispose).toHaveBeenCalledTimes(1)
    expect(gone.draw).toHaveBeenCalledTimes(1)
    frames.dispose()
  })
})

test("a view that is not wanted is hidden, draws nothing and asks for no frames", () => {
  let wanted = false
  const inner = view({ draw: jest.fn(() => 33), dispose: jest.fn() })
  const gated = only(() => wanted, inner)
  expect([gated.draw(0), gated.root.visible]).toEqual([undefined, false])
  expect(inner.draw).not.toHaveBeenCalled()
  expect(inner.dispose).toHaveBeenCalledTimes(1)
  wanted = true
  expect([gated.draw(0), gated.root.visible]).toEqual([33, true])
  expect(inner.draw).toHaveBeenCalledTimes(1)
})

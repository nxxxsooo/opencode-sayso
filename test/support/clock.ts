import type { Clock } from "../../src/server/line"

/** Time that moves only when a test says so. */
export class FakeClock implements Clock {
  private time = 1_000_000
  private timers: { at: number; run: () => void }[] = []

  now() {
    return this.time
  }

  after(milliseconds: number, run: () => void) {
    const timer = { at: this.time + milliseconds, run }
    this.timers.push(timer)
    return () => {
      this.timers = this.timers.filter((item) => item !== timer)
    }
  }

  /** Moves time forward, running every timer that comes due on the way, in order. */
  advance(milliseconds: number) {
    const target = this.time + milliseconds
    for (;;) {
      const next = this.timers.filter((timer) => timer.at <= target).toSorted((a, b) => a.at - b.at)[0]
      if (!next) break
      this.timers = this.timers.filter((timer) => timer !== next)
      this.time = Math.max(this.time, next.at)
      next.run()
    }
    this.time = target
  }
}

/** Lets pending promise callbacks run. */
export async function flush() {
  for (let turn = 0; turn < 20; turn++) {
    // Each turn drains one round of promise callbacks; the rounds are sequential by design.
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve()
  }
}

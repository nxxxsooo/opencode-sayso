/** The time and the timers, handed in so that tests can move them by hand. */
export interface Clock {
  now(): number
  /** Returns a function that cancels the timer. */
  after(milliseconds: number, run: () => void): () => void
}

export const systemClock: Clock = {
  now: Date.now,
  after(milliseconds, run) {
    const timer = setTimeout(run, milliseconds)
    return () => clearTimeout(timer)
  },
}

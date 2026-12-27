/** Time as the call logic sees it. Each interface supplies its own, and tests a fake one. */
export interface Timers {
  now(): number
  /** Runs once. The result cancels it. */
  after(ms: number, run: () => void): () => void
  /** Runs repeatedly. The result cancels it. */
  every(ms: number, run: () => void): () => void
}

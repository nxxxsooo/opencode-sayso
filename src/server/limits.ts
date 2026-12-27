/** Server-side limits for a call. An object so tests can shorten them. */
export const LIMITS = {
  /** A call whose window has not checked in for this long is treated as abandoned. */
  orphanAfter: 20_000,
  /** How often abandoned calls are looked for. */
  sweepEvery: 5_000,
  /** Finished turns remembered per session for the next call's context. */
  turnsKept: 30,
  /** Speech waiting for a helper that has stopped reading: about three minutes. More is dropped. */
  relayBacklog: 8 * 1024 * 1024,
  /** How often the connection to Grok is pinged. */
  pingEvery: 10_000,
  /** A connection to Grok that has sent nothing for this long, not even a pong, is gone. */
  silentAfter: 30_000,
  /** A call whose connection to Grok drops is connected again this many times, then it ends. */
  reconnects: 3,
  /** How long the engines have to take a call, all of them together: less than the interface waits. */
  start: 35_000,
  /** The same where the local engine is one of them, which has a model to load. */
  startLocal: 60_000,
  /** How long the speakers of a reading stay ready after it. */
  readIdle: 60_000,
  /** How long main_send waits to see the coding session read a request before it says it has not. */
  deliveryWait: 1_500,
  /** How long a session marked busy has to show that no run is under way in it. */
  runningCheck: 150,
}

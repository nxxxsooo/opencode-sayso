import type { Plugin } from "@opencode/plugin"

import { LIMITS } from "./limits"

/**
 * Whether a run is under way in a session. Its own times are not enough: a server killed during a
 * run leaves it marked busy for good, so where they say so the server is asked to wait for it.
 */
export async function working(
  ctx: Plugin.Context,
  sessionID: string,
  info: { time?: { busy?: number; idle?: number } } | undefined,
) {
  if ((info?.time?.busy ?? 0) <= (info?.time?.idle ?? 0)) return false
  const limit = AbortSignal.timeout(LIMITS.runningCheck)
  return Promise.race([
    ctx.session.wait({ sessionID: sessionID as never }, { signal: limit }).then(
      () => false,
      () => true,
    ),
    Bun.sleep(LIMITS.runningCheck).then(() => true),
  ])
}

/**
 * The host's `@opentui/core`. Importing it anywhere but the entry file would load a second copy,
 * whose renderables OpenCode cannot draw: everything else takes it from here.
 */
import type * as OpenTUI from "@opentui/core"

export type Core = typeof OpenTUI

let provided: Core | undefined

export const useCore = (opentui: Core) => void (provided = opentui)

export function core() {
  if (!provided) throw new Error("opencode-sayso: the entry file did not pass in @opentui/core")
  return provided
}

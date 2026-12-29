/** The model chosen in the terminal, carried over to the session a call speaks to. */
import type { Plugin } from "@opencode/plugin/tui"

export type CallModel = Parameters<Plugin.Context["client"]["session"]["switchModel"]>[0]["model"]

export function callModel({ ui }: Pick<Plugin.Context, "ui">): CallModel | undefined {
  const chosen = ui.model.current()
  return (
    chosen && {
      providerID: chosen.providerID,
      id: chosen.modelID,
      ...(chosen.variant && { variant: chosen.variant }),
    }
  )
}

/** Saved on the session before the call, so that no spoken message runs on another model. */
export async function syncCallModel(
  { client }: Pick<Plugin.Context, "client">,
  sessionID: string,
  model: CallModel | undefined,
) {
  if (model) await client.session.switchModel({ sessionID, model })
}

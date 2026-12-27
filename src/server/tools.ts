/** The realtime function tools Grok calls, and how each maps to the bridge. */
import type { Bridge } from "./bridge"
import type { ToolContext } from "./line"

const none = { type: "object", properties: {} }

export const TOOLS = [
  {
    name: "main_send",
    label: "handing work to OpenCode",
    // The outcome, a failure to start included, is announced separately.
    confirms: true,
    acts: true,
    description:
      "Hand what the user just asked for to their coding session. Their own words are sent exactly as they said them, and what was said on the call since the last handoff goes along. Do not rewrite, summarise or add to what they said. Do not call this when they are only chatting or thinking aloud, or have not finished their sentence.",
    parameters: {
      type: "object",
      properties: {
        note: {
          type: "string",
          description:
            'Usually left out. One sentence in the user\'s language, only when their words cannot be understood without it: what "that" or "the second one" refers to, or what a clearly misheard name or term was. Facts from the call only. No goals, causes, steps, suggestions or output format, and no restating of the request. Anything after the first sentence is cut off.',
        },
        delivery: {
          type: "string",
          enum: ["steer", "queue"],
          description:
            "steer (default): the session reads it at once, also in the middle of other work, answers it and carries on. queue: only when the user asks for it to wait until the current work is finished.",
        },
      },
    },
  },
  {
    name: "main_status",
    label: "checking on OpenCode",
    description: "Check whether the coding session is busy, what it is doing, queued tasks and its last reply.",
    parameters: none,
  },
  {
    name: "main_read",
    label: "reading the session",
    description: "Read the coding session's recent conversation, including which tools it used.",
    parameters: {
      type: "object",
      properties: { turns: { type: "number", description: "How many recent turns to read (default 8)." } },
    },
  },
  {
    name: "main_stop",
    label: "stopping OpenCode",
    acts: true,
    description: "Stop the coding session's current work.",
    parameters: none,
  },
  {
    name: "main_permissions",
    label: "checking permissions",
    description:
      "List permission requests the coding session is waiting on. They are decided on screen only; nothing here can allow or reject one.",
    parameters: none,
  },
  {
    name: "end_call",
    label: "ending the call",
    acts: true,
    description:
      "Hang up the voice call. Use only when the user clearly asks to end, stop or hang up the call, or says goodbye to finish.",
    parameters: none,
  },
] as const

export const SESSION_TOOLS = TOOLS.map(({ name, description, parameters }) => ({
  type: "function",
  name,
  description,
  parameters,
}))

export function voiceToolLabel(name: string) {
  return TOOLS.find((tool) => tool.name === name)?.label ?? "working"
}

/** Whether the tool's result only confirms that something was done. */
export function voiceToolConfirms(name: string) {
  const tool: { name: string; confirms?: boolean } | undefined = TOOLS.find((entry) => entry.name === name)
  return tool?.confirms === true
}

/**
 * Whether the tool changes something: sends work, stops it or hangs up.
 * Only a reply that goes back to the user may call these. A tool nobody knows counts too.
 */
export function voiceToolActs(name: string) {
  const tool: { name: string; acts?: boolean } | undefined = TOOLS.find((entry) => entry.name === name)
  return tool ? tool.acts === true : true
}

/** Whether the tool's result describes the coding session as it was at the moment of asking. */
export function voiceToolReports(name: string) {
  return name === "main_status" || name === "main_read"
}

export type ToolTarget = Pick<Bridge, "send" | "status" | "read" | "cancel" | "permissions" | "endCall">

export async function runTool(bridge: ToolTarget, name: string, args: string, context: ToolContext): Promise<string> {
  const input = (args.trim() ? JSON.parse(args) : {}) as Record<string, unknown>
  switch (name) {
    case "main_send":
      return bridge.send(
        typeof input.note === "string" ? input.note : "",
        input.delivery === "queue" ? "queue" : "steer",
        context,
      )
    case "main_status":
      return bridge.status()
    case "main_read":
      return bridge.read(typeof input.turns === "number" ? input.turns : 8)
    case "main_stop":
      return bridge.cancel(context)
    case "main_permissions":
      return bridge.permissions()
    case "end_call":
      return bridge.endCall(context)
    default:
      throw new Error(`Unknown tool ${name}`)
  }
}

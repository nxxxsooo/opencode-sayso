/** What a call can be told to do from the terminal: the commands, their slash names and keys. */

/** The commands that can have a key, set by the `keybinds` option. */
export type Keyed = "toggle" | "stop" | "mute" | "panel" | "voice" | "previous" | "pause" | "next"
/** A key, several as alternatives, or `false` for none. */
export type KeyOption = string | readonly string[] | false
export type Actions = Record<Keyed | "send" | "discard", () => void | Promise<void>>

/** Muting is the reflex during a call, so it gets a single chord; a call is started on purpose. */
const DEFAULTS: Record<Keyed, KeyOption> = {
  toggle: "<leader>v",
  stop: false,
  mute: "ctrl+y",
  panel: "ctrl+s",
  voice: false,
  previous: false,
  pause: false,
  next: false,
}

const COMMANDS: {
  action: keyof Actions
  title: string
  slash: { name: string; aliases?: string[] }
  description?: string
  suggested?: true
}[] = [
  {
    action: "toggle",
    title: "start or end (Say So)",
    slash: { name: "voice" },
    description: "Speak to the session on screen and hear its answers",
    suggested: true,
  },
  { action: "stop", title: "end", slash: { name: "voice-stop", aliases: ["hangup"] } },
  { action: "mute", title: "mute or unmute the microphone", slash: { name: "voice-mute" } },
  { action: "send", title: "send what I said now", slash: { name: "voice-send" } },
  { action: "discard", title: "discard what I said", slash: { name: "voice-discard" } },
  { action: "previous", title: "previous section of the reading", slash: { name: "voice-previous" } },
  { action: "pause", title: "pause the reading or go on", slash: { name: "voice-pause" } },
  { action: "next", title: "next section of the reading", slash: { name: "voice-next" } },
  { action: "panel", title: "show or hide the transcript", slash: { name: "voice-panel" } },
  { action: "voice", title: "choose the voice", slash: { name: "voice-pick" } },
]

/** An option's value as the keymap takes it: what is not understood leaves the default. */
export function resolveKey(value: unknown, fallback: KeyOption): string | false {
  const chosen = value === undefined ? fallback : value
  if (Array.isArray(chosen)) return chosen.filter((key) => typeof key === "string" && key.trim()).join(",") || false
  if (typeof chosen === "string") return chosen === "none" || !chosen ? false : chosen
  return chosen === false || chosen === null ? false : resolveKey(undefined, fallback)
}

export function commandsFor(actions: Actions, keybinds: Partial<Record<Keyed, unknown>> = {}) {
  return COMMANDS.map(({ action, title, slash, description, suggested }) => ({
    id: `sayso.${action}`,
    title: `Voice call: ${title}`,
    description,
    group: "Voice",
    palette: true as const,
    suggested,
    slash,
    bind: action in DEFAULTS ? resolveKey(keybinds[action as Keyed], DEFAULTS[action as Keyed]) : undefined,
    run: () => actions[action](),
  }))
}

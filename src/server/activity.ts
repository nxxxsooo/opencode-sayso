import { clip } from "./prose"

/** What a run is doing by the tool it calls, in the words the interfaces translate from (`ACTIVITIES`). */
const DOING = [
  ["reading files", "read"],
  ["writing a file", "write"],
  ["editing code", "edit", "patch", "apply_patch"],
  ["running a command", "bash", "shell"],
  ["searching the code", "grep"],
  ["looking for files", "glob"],
  ["browsing files", "list"],
  ["reading a web page", "webfetch"],
  ["searching the web", "websearch"],
  ["working with a subagent", "task", "subagent"],
  ["updating its plan", "todowrite"],
  ["loading a skill", "skill"],
]
const BY_TOOL = new Map(DOING.flatMap(([doing, ...tools]) => tools.map((tool) => [tool, doing])))

export function toolLabel(tool: string) {
  const name = tool.toLowerCase()
  // A tool of a server or a plugin is named with that in front: `server_read`.
  const known = BY_TOOL.get(name) ?? BY_TOOL.get(name.split(/[_.]/).at(-1)!)
  if (known) return known
  // The name comes from the session: only what a name is made of gets through.
  const safe = tool
    .replace(/[^\p{L}\p{N}_.-]+/gu, " ")
    .replaceAll("_", " ")
    .trim()
  return `using ${clip(safe, 60)}`
}

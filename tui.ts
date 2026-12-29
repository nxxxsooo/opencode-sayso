// OpenCode gives a plugin its own copy of OpenTUI only for imports made in the plugin's entry
// file, so it is imported here and passed on.
import * as opentui from "@opentui/core"

import { terminalPlugin } from "./src/tui/plugin.ts"

export default terminalPlugin(opentui)

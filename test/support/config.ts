/** No test looks at, or makes, anything in the user's own config folder. */
import { mkdtempSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { models } from "../../src/server/model"

// Nor speaks with the system's voice, unless it gives a stand-in of its own.
process.env.OPENCODE_SAYSO_SAY = "no-system-voice"
process.env.XDG_STATE_HOME = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-state-"))
process.env.XDG_CONFIG_HOME = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-config-"))

// And no speech model of this computer's: neither the plugin's nor a Hugging Face cache's.
process.env.XDG_DATA_HOME = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-data-"))
process.env.HF_HOME = process.env.XDG_DATA_HOME
delete process.env.HF_HUB_CACHE

// Nor does whether the checkout's environment is there: the tests of that say where to look.
models.environment = () => true

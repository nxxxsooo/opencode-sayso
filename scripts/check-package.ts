/**
 * Whether what would go to npm works on this computer: lays the plugin and this platform's
 * helper out, installs both from their archives into an empty project, and has the installed
 * plugin find and run the installed helper. Needs `bun run build:native`; publishes nothing.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import root from "../package.json" with { type: "json" }
import { BINARY_NAME, helperPackage } from "../src/tui/helper"

const ROOT = path.resolve(import.meta.dir, "..")
const target = `${process.platform}-${process.arch}`
const program = process.platform === "win32" ? `${BINARY_NAME}.exe` : BINARY_NAME
const built = path.join(ROOT, "native", "target", "release", program)

await Bun.$`bun scripts/package.ts helper ${target} ${built}`.cwd(ROOT)
await Bun.$`bun scripts/package.ts plugin`.cwd(ROOT)

const project = await realpath(await mkdtemp(path.join(os.tmpdir(), "voice-install-")))
try {
  const archives: string[] = []
  for (const name of [helperPackage(), root.name]) {
    // oxlint-disable-next-line no-await-in-loop -- npm shares one cache
    await Bun.$`npm pack --silent --pack-destination ${project}`.cwd(path.join(ROOT, "npm", name)).quiet()
    archives.push(path.join(project, `${name}-${root.version}.tgz`))
  }
  await Bun.write(path.join(project, "package.json"), "{}")
  // The helpers of the other platforms are not on npm yet; as optional dependencies they are passed over.
  // OpenCode hands a plugin these itself, so the package does not bring them.
  const host = Object.keys(root.peerDependencies).map(
    (name) => `${name}@${root.devDependencies[name as keyof typeof root.peerDependencies]}`,
  )
  await Bun.$`npm install --silent --no-audit --no-fund ${archives} ${host}`.cwd(project)
  const installed = path.join(project, "node_modules", root.name)
  const env = { ...process.env }
  delete env.OPENCODE_SAYSO_HOST
  const find = `import { findHelper } from "./src/tui/helper"; console.log(findHelper())`
  const found = (await Bun.$`bun -e ${find}`.cwd(installed).env(env).text()).trim()
  if (!found.startsWith(path.join(project, "node_modules", helperPackage())))
    throw new Error(`the installed plugin took another helper: ${found}`)
  const version = (await Bun.$`${found} --version`.text()).trim()
  if (!version.includes(root.version)) throw new Error(`the helper is ${version}, the plugin ${root.version}`)
  const load = `const plugin = (await import("./index.ts")).default; console.log(plugin.id)`
  const id = (await Bun.$`bun -e ${load}`.cwd(installed).env(env).text()).trim()
  // The network that comes with the plugin, on the runtime that comes with it.
  const judge = `const { silero } = await import("./src/server/detector"); const one = await silero(); console.log(await one.judge(new Uint8Array(1536))); one.close()`
  const silence = Number((await Bun.$`bun -e ${judge}`.cwd(installed).env(env).text()).trim())
  if (!(silence >= 0 && silence < 0.5)) throw new Error(`the speech detector says ${silence} of silence`)
  if (await Bun.file(path.join(project, "node_modules", "onnxruntime-web", "package.json")).exists())
    throw new Error("the whole of onnxruntime-web was installed")
  console.log(
    `installed ${root.name}@${root.version}: plugin ${id} loads, its speech detector runs, helper ${version} runs`,
  )
} finally {
  await rm(project, { recursive: true, force: true })
}

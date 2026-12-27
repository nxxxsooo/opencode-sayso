/**
 * Lays out what goes to npm under npm/, and publishes nothing:
 *
 *   bun scripts/package.ts helper <platform-arch> <binary>   the package of one prebuilt audio helper
 *   bun scripts/package.ts plugin                            the plugin, naming all helper packages
 *
 * Names and versions come from package.json. It stays `private` there, so that only what is
 * laid out here can be published.
 */
import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import root from "../package.json" with { type: "json" }
import { BINARY_NAME, helperPackage } from "../src/tui/helper"
import { TARGETS, type Target } from "./targets"

const ROOT = path.resolve(import.meta.dir, "..")
const write = (directory: string, manifest: unknown) =>
  Bun.write(path.join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)

async function helper(target: Target, binary: string) {
  const { os: system, cpu, libc } = TARGETS[target] as { os: string; cpu: string; libc?: string }
  const name = helperPackage(system, cpu)
  const directory = path.join(ROOT, "npm", name)
  const program = path.join(directory, "bin", system === "win32" ? `${BINARY_NAME}.exe` : BINARY_NAME)
  await rm(directory, { recursive: true, force: true })
  await mkdir(path.dirname(program), { recursive: true })
  await copyFile(binary, program)
  await chmod(program, 0o755)
  await Promise.all(["LICENSE", "NOTICE"].map((file) => copyFile(path.join(ROOT, file), path.join(directory, file))))
  await Bun.write(
    path.join(directory, "README.md"),
    `# ${name}\n\nThe prebuilt audio helper of \`${root.name}\` for ${target}. It is installed with the plugin.\n`,
  )
  await write(directory, {
    name,
    version: root.version,
    description: `Prebuilt audio helper of ${root.name} for ${target}`,
    license: root.license,
    author: root.author,
    keywords: root.keywords,
    homepage: root.homepage,
    bugs: root.bugs,
    repository: root.repository,
    os: [system],
    cpu: [cpu],
    ...(libc ? { libc: [libc] } : {}),
    files: ["bin", "LICENSE", "NOTICE"],
  })
  return directory
}

async function plugin() {
  const directory = path.join(ROOT, "npm", root.name)
  const packed = await mkdtemp(path.join(os.tmpdir(), "voice-package-"))
  try {
    // npm itself decides what `files` takes in.
    await Bun.$`npm pack --silent --pack-destination ${packed}`.cwd(ROOT).quiet()
    await rm(directory, { recursive: true, force: true })
    await mkdir(directory, { recursive: true })
    await Bun.$`tar -xzf ${path.join(packed, `${root.name}-${root.version}.tgz`)} --strip-components=1 -C ${directory}`
  } finally {
    await rm(packed, { recursive: true, force: true })
  }
  const { private: _, scripts: __, devDependencies: ___, ...manifest } = root
  const helpers = Object.values(TARGETS).map(({ os: system, cpu }) => [helperPackage(system, cpu), root.version])
  await write(directory, { ...manifest, optionalDependencies: Object.fromEntries(helpers) })
  return directory
}

const [what, target, binary] = Bun.argv.slice(2)
if (what === "plugin") console.log(await plugin())
else if (what === "helper" && target && target in TARGETS && binary) console.log(await helper(target as Target, binary))
else {
  console.error(`usage: bun scripts/package.ts plugin | helper <${Object.keys(TARGETS).join("|")}> <binary>`)
  process.exit(2)
}

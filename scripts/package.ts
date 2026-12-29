/**
 * Lays out what goes to npm under npm/, and publishes nothing:
 *
 *   bun scripts/package.ts helper <platform-arch> <binary>   the package of one prebuilt audio helper
 *   bun scripts/package.ts plugin                            the plugin, naming all helper packages
 *   bun scripts/package.ts archive                           packages.tgz of what lies in npm/
 *   bun scripts/package.ts all <folder>                      all of them afresh, from the folder's five helpers
 *
 * Names and versions come from package.json. It stays `private` there, so that only what is
 * laid out here can be published.
 */
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import root from "../package.json" with { type: "json" }
import { BINARY_NAME, helperPackage } from "../src/tui/helper"
import { stagedName, TARGETS, type Platform, type Target } from "./targets"

const ROOT = path.resolve(import.meta.dir, "..")
const write = (directory: string, manifest: unknown) =>
  Bun.write(path.join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)

async function helper(target: Target, binary: string) {
  const { os: system, cpu, libc }: Platform = TARGETS[target]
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

/**
 * What is used of onnxruntime-web, which whole is a download of 31 MB: the WebAssembly build's
 * module with what it loads beside it. The license is Microsoft's, which that package leaves out.
 */
const ONNX = ["ort.wasm.bundle.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]
const VENDORED = "vendor/onnxruntime"

async function onnxruntime(directory: string) {
  const into = path.join(directory, VENDORED)
  await mkdir(into, { recursive: true })
  const from = path.join(ROOT, "node_modules", "onnxruntime-web", "dist")
  await Promise.all(ONNX.map((file) => copyFile(path.join(from, file), path.join(into, file))))
  await copyFile(path.join(ROOT, "scripts", "onnxruntime-license.txt"), path.join(into, "LICENSE"))
  await Bun.write(
    path.join(directory, "src", "server", "onnx-runtime.ts"),
    `export * from "../../${VENDORED}/${ONNX[0]}"\n`,
  )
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
  await onnxruntime(directory)
  const { private: _, scripts: __, devDependencies: ___, ...manifest } = root
  const helpers = Object.values(TARGETS).map(({ os: system, cpu }) => [helperPackage(system, cpu), root.version])
  await write(directory, {
    ...manifest,
    files: [...manifest.files, VENDORED],
    optionalDependencies: Object.fromEntries(helpers),
  })
  return directory
}

/**
 * Puts npm/ into packages.tgz, which keeps the helpers executable as an artifact alone would not.
 * npm/order names what is to be published in turn: the plugin last, when all it names is there.
 */
async function archive() {
  const laid = await readdir(path.join(ROOT, "npm"), { withFileTypes: true })
  const names = laid.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  const order = [
    ...names.filter((name) => name !== root.name).toSorted(),
    ...names.filter((name) => name === root.name),
  ]
  await Bun.write(path.join(ROOT, "npm", "order"), `${order.join("\n")}\n`)
  // Without it macOS puts a second file of attributes beside each file.
  await Bun.$`tar -czf packages.tgz npm`.cwd(ROOT).env({ ...process.env, COPYFILE_DISABLE: "1" })
  return path.join(ROOT, "packages.tgz")
}

async function all(folder: string) {
  await rm(path.join(ROOT, "npm"), { recursive: true, force: true })
  for (const target of Object.keys(TARGETS) as Target[])
    // oxlint-disable-next-line no-await-in-loop -- the first missing helper is the one reported
    await helper(target, path.resolve(folder, stagedName(target)))
  await plugin()
  return archive()
}

const [what, first, second] = Bun.argv.slice(2)
if (what === "plugin") console.log(await plugin())
else if (what === "archive") console.log(await archive())
else if (what === "all" && first) console.log(await all(first))
else if (what === "helper" && first && first in TARGETS && second) console.log(await helper(first as Target, second))
else {
  const targets = Object.keys(TARGETS).join("|")
  console.error(`usage: bun scripts/package.ts plugin | archive | all <folder> | helper <${targets}> <binary>`)
  process.exit(2)
}

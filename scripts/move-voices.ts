/**
 * Moves the voices of the qwen entries into the voices folder (`~/.config/opencode-sayso/voices`):
 * the recordings are copied, the sources stay, and each entry becomes a voice of the folder in its
 * place in the list. It asks the running OpenCode service, whose installed plugin does the work.
 *
 * It prints the list before and after, and keeps the lists as they were in a file in the folder.
 * With `--dry-run` it only prints.
 *
 *     bun scripts/move-voices.ts [--dry-run]
 */
import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"

import { SaySo } from "../src/shared/rpc"

const endpoint = await Service.discover()
if (!endpoint) throw new Error("no OpenCode service is running")
const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) })
const dryRun = process.argv.includes("--dry-run")
const { directory, adopted, skipped, before, after, backup } = await client
  .rpc(SaySo)
  .adopt({ dryRun }, { location: { directory: process.cwd() } })

const print = (title: string, entries: typeof before) => {
  console.log(`\n${title}`)
  for (const [index, { enabled, id: _id, ...entry }] of entries.entries())
    console.log(`  ${index + 1}. ${enabled === false ? "off" : "on "} ${JSON.stringify(entry)}`)
}

console.log(`voices folder: ${directory}`)
print("the list as it was", before)
print(dryRun ? "the list as it would be" : "the list as it is now", after)
console.log(`\n${dryRun ? "would move in" : "moved in"}: ${adopted.join(", ") || "none"}`)
for (const each of skipped) console.log(`left as it is: ${each.name}, because ${each.reason}`)
if (backup) console.log(`the lists as they were: ${backup}`)

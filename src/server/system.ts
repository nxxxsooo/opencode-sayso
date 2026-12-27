/** What the interface cannot ask the system itself. */

const COMMANDS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ["defaults", "read", "-g", "AppleLanguages"],
  win32: ["powershell", "-NoProfile", "-Command", "(Get-WinUserLanguageList).LanguageTag"],
}

/** The language tags in what the system's own command prints. */
export const chineseIn = (languages: string) => /(^|["\s(,])zh\b/i.test(languages)

async function read() {
  const command = COMMANDS[process.platform]
  if (!command) return chineseIn(process.env.LANG ?? "")
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "ignore", timeout: 5_000 })
  return chineseIn(await new Response(child.stdout).text())
}

let chinese: Promise<boolean> | undefined

/** Whether Chinese is among the system's languages. */
export const systemChinese = () => (chinese ??= read().catch(() => false))

/**
 * The proxy a download goes through. One the environment names is left to whoever reads it
 * there; where it names none, the one set in macOS is used. The system's settings are only read.
 */
import { connect } from "node:net"

export interface SystemProxy {
  http?: string
  https?: string
  exceptions: string[]
  /** Names without a dot go direct. */
  simple: boolean
}

export interface ProxySources {
  env?: Record<string, string | undefined>
  /** What `scutil --proxy` prints. */
  read?: () => Promise<string>
}

const NAMES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]

async function scutil() {
  if (process.platform !== "darwin") return ""
  const child = Bun.spawn(["/usr/sbin/scutil", "--proxy"], { stdout: "pipe", stderr: "ignore" })
  return new Response(child.stdout).text()
}

export function parseScutil(text: string): SystemProxy {
  const value = (key: string) => new RegExp(`^\\s*${key} : (.+)$`, "m").exec(text)?.[1].trim()
  const address = (kind: "HTTP" | "HTTPS") => {
    if (value(`${kind}Enable`) !== "1") return undefined
    const host = value(`${kind}Proxy`)
    const port = value(`${kind}Port`)
    return host && `http://${host.includes(":") ? `[${host}]` : host}${port ? `:${port}` : ""}`
  }
  const list = /ExceptionsList : <array> \{([^}]*)\}/.exec(text)?.[1] ?? ""
  const http = address("HTTP")
  const https = address("HTTPS")
  return {
    ...(http ? { http } : {}),
    ...(https ? { https } : {}),
    exceptions: [...list.matchAll(/^\s*\d+ : (.+)$/gm)].map((each) => each[1].trim()),
    simple: value("ExcludeSimpleHostnames") === "1",
  }
}

const loopback = (host: string) => host === "localhost" || host === "[::1]" || /^127(\.\d+){3}$/.test(host)

const bits = (address: string) => {
  const parts = address.split(".").map(Number)
  return [0, 1, 2, 3].reduce((all, at) => all * 256 + (parts[at] ?? 0), 0)
}

export function excepted(host: string, system: SystemProxy) {
  if (loopback(host) || (system.simple && !host.includes("."))) return true
  return system.exceptions.some((pattern) => {
    const range = /^(\d+(?:\.\d+){0,3})\/(\d+)$/.exec(pattern)
    if (range) {
      if (!/^\d+(\.\d+){3}$/.test(host)) return false
      const size = 2 ** (32 - Number(range[2]))
      return Math.floor(bits(host) / size) === Math.floor(bits(range[1]) / size)
    }
    if (pattern.startsWith(".")) return host.endsWith(pattern)
    const exact = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    return new RegExp(`^${exact.join(".*")}$`, "i").test(host)
  })
}

/** Whether something takes a connection there: a proxy that is set and not running does not. */
const answers = (proxy: string) =>
  new Promise<boolean>((resolve) => {
    const { hostname, port } = new URL(proxy)
    const socket = connect({ host: hostname.replace(/^\[|\]$/g, ""), port: Number(port) || 80 })
    const said = (yes: boolean) => {
      socket.destroy()
      resolve(yes)
    }
    socket.setTimeout(2000, () => said(false))
    socket.once("connect", () => said(true))
    socket.once("error", () => said(false))
  })

const usable = async (proxy?: string) => (proxy && (await answers(proxy)) ? proxy : undefined)

/** The system's proxies, where the environment leaves it to them. */
async function fromSystem({ env = process.env, read = scutil }: ProxySources) {
  if (NAMES.some((name) => env[name])) return undefined
  return parseScutil(await read().catch(() => ""))
}

/** For a request of ours, at its start; none where it goes direct, or by the environment's. */
export async function proxyFor(url: string, sources: ProxySources = {}) {
  const { protocol, hostname } = new URL(url)
  if (loopback(hostname)) return undefined
  const set = await fromSystem(sources)
  if (!set || excepted(hostname, set)) return undefined
  const proxy = protocol === "https:" ? set.https : set.http
  return usable(proxy)
}

/** The same for a program of ours that takes it from its environment. */
export async function proxyEnvironment(sources: ProxySources = {}): Promise<Record<string, string>> {
  const set = await fromSystem(sources)
  if (!set) return {}
  const [http, https] = await Promise.all([usable(set.http), usable(set.https)])
  if (!http && !https) return {}
  // Written as programs read them: a suffix, or a range of addresses.
  const direct = set.exceptions.map((each) => {
    const net = /^(\d+(?:\.\d+){0,2})\.\*$/.exec(each)?.[1]
    if (!net) return each.replace(/^\*\.?/, "")
    const parts = net.split(".")
    return `${[...parts, "0", "0", "0"].slice(0, 4).join(".")}/${parts.length * 8}`
  })
  return {
    ...(http ? { HTTP_PROXY: http } : {}),
    ...(https ? { HTTPS_PROXY: https } : {}),
    NO_PROXY: ["localhost", "127.0.0.1", "::1", ...direct].join(","),
  }
}

/** A proxy's address may carry a password; what is shown or kept of a failure does not. */
export const withoutPasswords = (text: string) => text.replace(/\/\/[^\s/]+@/g, "//***@")

import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { download } from "../src/server/download"
import { excepted, parseScutil, proxyEnvironment, proxyFor, withoutPasswords } from "../src/server/proxy"

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((clean) => clean()))

const printed = (port: number) => `<dictionary> {
  ExceptionsList : <array> {
    0 : *zhihu.com
    1 : *.local
    2 : 192.168.*
    3 : 169.254/16
    4 : smtp.gmail.com
  }
  ExcludeSimpleHostnames : 1
  HTTPEnable : 1
  HTTPPort : ${port}
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : ${port}
  HTTPSProxy : 127.0.0.1
}
`
const system = (port: number, env: Record<string, string> = {}) => ({ env, read: async () => printed(port) })

/** Stands in for a proxy: it is asked for the whole address, and answers in the source's place. */
function proxy() {
  const asked: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      asked.push(request.url)
      return new Response("through the proxy")
    },
  })
  cleanups.push(() => void server.stop(true))
  return { port: server.port!, asked }
}

describe("the system's proxy", () => {
  test("is read from what scutil prints", () => {
    expect(parseScutil(printed(7890))).toEqual({
      http: "http://127.0.0.1:7890",
      https: "http://127.0.0.1:7890",
      exceptions: ["*zhihu.com", "*.local", "192.168.*", "169.254/16", "smtp.gmail.com"],
      simple: true,
    })
    expect(parseScutil("<dictionary> {\n  SOCKSEnable : 1\n  SOCKSProxy : 127.0.0.1\n}\n")).toEqual({
      exceptions: [],
      simple: false,
    })
  })

  test("is not used for this computer or an excepted host", () => {
    const set = parseScutil(printed(1))
    for (const host of ["localhost", "127.0.0.1", "nas", "a.local", "www.zhihu.com", "192.168.1.2", "169.254.3.4"])
      expect([host, excepted(host, set)]).toEqual([host, true])
    for (const host of ["huggingface.co", "modelscope.cn", "170.1.1.1", "local.example.com"])
      expect([host, excepted(host, set)]).toEqual([host, false])
  })

  test("gives way to the environment's, and to going direct where it does not answer", async () => {
    const { port } = proxy()
    const url = "https://huggingface.co/a"
    expect(await proxyFor(url, system(port))).toBe(`http://127.0.0.1:${port}`)
    expect(await proxyFor(url, system(port, { HTTPS_PROXY: "http://other:1" }))).toBeUndefined()
    expect(await proxyFor(url, system(1))).toBeUndefined()
    expect(await proxyEnvironment(system(1))).toEqual({})
    expect(await proxyEnvironment(system(port, { http_proxy: "http://other:1" }))).toEqual({})
  })

  test("is handed to a program in its environment", async () => {
    const { port } = proxy()
    const set = await proxyEnvironment(system(port))
    expect(set.HTTPS_PROXY).toBe(`http://127.0.0.1:${port}`)
    expect(set.NO_PROXY).toBe("localhost,127.0.0.1,::1,zhihu.com,local,192.168.0.0/16,169.254/16,smtp.gmail.com")
  })

  test("carries a download", async () => {
    const { port, asked } = proxy()
    const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-proxy-"))
    cleanups.push(() => rmSync(directory, { recursive: true }))
    const file = path.join(directory, "file")
    await download(file, {
      url: "http://source.invalid/a/file",
      sha256: createHash("sha256").update("through the proxy").digest("hex"),
      proxy: system(port),
    })
    expect(asked).toEqual(["http://source.invalid/a/file"])
    expect(readFileSync(file, "utf8")).toBe("through the proxy")
  })

  test("never shows a password", () => {
    expect(withoutPasswords("error sending via http://me:s3cr@t@proxy:8080/x")).toBe(
      "error sending via http://***@proxy:8080/x",
    )
  })
})

import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { cpSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { fileUrl } from "../gui/sources"
import {
  DEFAULT_MODEL,
  Models,
  factsOf,
  inspect,
  locate,
  sourceOf,
  type Manifest,
  type ModelsSource,
} from "../src/server/model"
import { dramaFolder, safetensors } from "./support/model-folder"

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((clean) => clean()))

const temporary = () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-sayso-model-"))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

const put = (file: string, content: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

const FILES = { "config.json": '{"tts_model_type":"base"}', "speech_tokenizer/model.safetensors": "weights" }
const manifest: Manifest = {
  repo: "someone/a-model",
  revision: "abc123",
  files: Object.entries(FILES).map(([file, content]) => ({
    path: file,
    size: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  })),
}

/** A server that has the files of the manifest, and says what it was asked. */
function hub(behaviour: "ok" | "gone" | "silent" = "ok") {
  const asked: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url)
      asked.push(pathname)
      if (behaviour === "gone") return new Response("no", { status: 404 })
      if (behaviour === "silent") return new Response(new ReadableStream({ start() {} }))
      return new Response(FILES[pathname.split("/abc123/")[1] as keyof typeof FILES])
    },
  })
  cleanups.push(() => void server.stop(true))
  return { url: `http://127.0.0.1:${server.port}`, asked }
}

/**
 * A uv that makes the environment the way `uv sync` leaves it, or fails saying why. `partly`:
 * "everything" is there when it fails, or it is "slow" to end once all is there.
 */
function fakeUv(directory: string, fail = "", partly?: "everything" | "slow") {
  const file = path.join(directory, "uv")
  const site = '"$3/.venv/lib/python3.12/site-packages"'
  const make = `mkdir -p "$3/.venv/bin" ${site}/mlx ${site}/mlx_audio ${site}/numpy ${site}/transformers\ntouch "$3/.venv/bin/python"`
  const failing = `echo "${fail}" >&2\nexit 1`
  const body =
    partly === "slow"
      ? `${make}\ntouch "${directory}/there"\nexec sleep 20`
      : fail
        ? `${partly ? `${make}\n` : ""}${failing}`
        : make
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

function setup(source: Partial<ModelsSource> = {}) {
  const home = temporary()
  const uv = fakeUv(home)
  const models = new Models({
    manifest,
    directory: path.join(home, "models"),
    root: path.join(home, "plugin"),
    caches: [path.join(home, "cache")],
    uv: () => uv,
    free: () => 1e12,
    supported: true,
    proxy: { env: {}, read: async () => "" },
    ...source,
  })
  return { home, models }
}

async function finished(models: Models) {
  // oxlint-disable-next-line no-await-in-loop
  for (let tries = 0; models.work() && tries < 500; tries++) await Bun.sleep(10)
}

describe("where the model comes from and goes to", () => {
  test("is said by the page, else the option, else the environment", () => {
    expect(sourceOf("https://a.example/", "https://b.example", "https://c.example")).toEqual({
      address: "https://a.example",
      by: "page",
    })
    expect(sourceOf(undefined, "https://b.example", "https://c.example")).toMatchObject({ by: "option" })
    expect(sourceOf(undefined, undefined, "https://c.example")).toMatchObject({ by: "env" })
    expect(sourceOf(undefined, undefined, "")).toEqual({ address: "https://huggingface.co", by: "default" })
  })

  test("saves into a picked folder, and finds it there and nowhere else", async () => {
    const { home, models } = setup()
    const picked = path.join(home, "other")
    mkdirSync(picked)
    await models.start({ endpoint: hub().url, folder: picked })
    await finished(models)
    expect(await models.found(picked)).toEqual({ directory: path.join(picked, "a-model@abc123"), source: "downloaded" })
    expect(await models.found()).toBeUndefined()
  })

  test("goes on where it was begun", async () => {
    const { home, models } = setup()
    const picked = path.join(home, "other")
    put(path.join(picked, "a-model@abc123", "config.json"), FILES["config.json"])
    expect(models.begun(picked)).toBe(true)
    expect(models.begun()).toBe(false)
    const server = hub()
    await models.start({ endpoint: server.url, folder: picked })
    await finished(models)
    expect(server.asked).toHaveLength(1)
    expect(models.begun(picked)).toBe(false)
  })

  test("does not make up a folder whose disk is not there", async () => {
    const { home, models } = setup()
    await models.start({ endpoint: hub().url, folder: path.join(home, "gone") })
    await finished(models)
    expect(models.failure()).toEqual({ code: "folder" })
    expect(existsSync(path.join(home, "gone"))).toBe(false)
  })

  test("is not taken from a source that sends other files", async () => {
    const { models } = setup({ manifest: { ...manifest, files: [{ ...manifest.files[0], sha256: "0".repeat(64) }] } })
    await models.start({ endpoint: hub().url })
    await finished(models)
    expect(models.failure()).toMatchObject({ code: "differs", source: expect.stringContaining("127.0.0.1") })
    expect(await models.found()).toBeUndefined()
  })
})

const host = (url: string) => url.slice("http://".length)

describe("a source that cannot be had", () => {
  for (const [behaviour, reach] of [
    ["is not there", () => "http://127.0.0.1:1"],
    ["refuses", () => hub("gone").url],
    ["stalls", () => hub("silent").url],
  ] as const)
    test(`gives way to the other, once, when the first ${behaviour}`, async () => {
      const { home, models } = setup({ stall: 100 })
      const other = hub()
      // What was fetched of a file before is gone on with, whoever sends the rest.
      put(path.join(home, "models", "a-model@abc123", "config.json.part"), "")
      await models.start({ endpoint: reach(), fallback: other.url })
      await finished(models)
      expect(models.failure()).toBeUndefined()
      expect(await models.found()).toBeDefined()
      expect(other.asked).toHaveLength(2)
    })

  test("says who failed when both do", async () => {
    const { models } = setup()
    const other = hub("gone")
    await models.start({ endpoint: hub("gone").url, fallback: other.url })
    await finished(models)
    expect(models.failure()).toEqual({ code: "download", detail: "HTTP 404", source: host(other.url) })
    expect(other.asked).toHaveLength(1)
  })

  test("is not left where none was given in its place", async () => {
    const { models } = setup()
    const first = hub("gone")
    await models.start({ endpoint: first.url })
    await finished(models)
    expect(models.failure()).toMatchObject({ code: "download", source: host(first.url) })
  })

  test("is addressed in ModelScope's own way", () => {
    expect(fileUrl("https://modelscope.cn", "a/b", "abc", "x/y.json")).toBe(
      "https://modelscope.cn/models/a/b/resolve/master/x/y.json",
    )
    expect(fileUrl("https://hf-mirror.com", "a/b", "abc", "x/y.json")).toBe(
      "https://hf-mirror.com/a/b/resolve/abc/x/y.json",
    )
  })
})

describe("the default speech model", () => {
  test("is the pinned Qwen3-TTS, about 2.9 GB and more", () => {
    expect(DEFAULT_MODEL.repo).toBe("mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit")
    expect(DEFAULT_MODEL.revision).toBe("e7dd0585652209fa0d7783659aad4e8a324de11c")
    const bytes = DEFAULT_MODEL.files.reduce((total, file) => total + file.size, 0)
    expect(bytes / 1e9).toBeGreaterThan(2.9)
    expect(bytes / 1e9).toBeLessThan(3.2)
    expect(DEFAULT_MODEL.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))).toBe(true)
  })

  test("is not there until it is asked for, and then is fetched with its environment", async () => {
    const server = hub()
    const { home, models } = setup()
    expect(await models.found()).toBeUndefined()
    expect(models.environment()).toBe(false)
    expect(server.asked).toEqual([])

    await models.start({ endpoint: server.url })
    await finished(models)

    expect(models.failure()).toBeUndefined()
    expect(models.environment()).toBe(true)
    const directory = path.join(home, "models", "a-model@abc123")
    expect(await models.found()).toEqual({ directory, source: "downloaded" })
    expect(readFileSync(path.join(directory, "config.json"), "utf8")).toBe(FILES["config.json"])
    expect(server.asked[0]).toBe("/someone/a-model/resolve/abc123/config.json")
  })

  test("is used where it lies when a Hugging Face cache has it, and not fetched again", async () => {
    const server = hub()
    const { home, models } = setup()
    const snapshot = path.join(home, "cache", "models--someone--a-model", "snapshots", "abc123")
    for (const [file, content] of Object.entries(FILES)) put(path.join(snapshot, file), content)
    expect(await models.found()).toEqual({ directory: snapshot, source: "cache" })
    await models.start({ endpoint: server.url })
    await finished(models)
    expect(server.asked).toEqual([])
  })

  test("a cache with a file cut short is not taken", async () => {
    const { home, models } = setup()
    const snapshot = path.join(home, "cache", "models--someone--a-model", "snapshots", "abc123")
    for (const [file, content] of Object.entries(FILES)) put(path.join(snapshot, file), content.slice(1))
    expect(await models.found()).toBeUndefined()
  })

  for (const [behaviour, code] of [
    ["gone", "download"],
    ["silent", "stalled"],
  ] as const)
    test(`says ${code} when the server is ${behaviour}, and goes on at the next try`, async () => {
      const { models } = setup({ stall: 100 })
      await models.start({ endpoint: hub(behaviour).url })
      await finished(models)
      expect(models.failure()?.code).toBe(code)
      await models.start({ endpoint: hub().url })
      await finished(models)
      expect(models.failure()).toBeUndefined()
      expect(await models.found()).toBeDefined()
    })

  test("is not begun on a disk without room for it", async () => {
    const server = hub()
    const { models } = setup({ free: () => 1000 })
    await models.start({ endpoint: server.url })
    await finished(models)
    expect(models.failure()?.code).toBe("disk")
    expect(server.asked).toEqual([])
  })

  test("says what is needed when there is no uv, and fetches nothing", async () => {
    const server = hub()
    const { models } = setup({ uv: () => undefined })
    await models.start({ endpoint: server.url })
    await finished(models)
    expect(models.failure()?.code).toBe("noUv")
    expect(server.asked).toEqual([])
  })

  test("an environment whose making broke off part way is not ready, until it is made whole", async () => {
    const home = temporary()
    let uv = fakeUv(home, "no network", "everything")
    const { models } = setup({ uv: () => uv })
    await models.start({ endpoint: hub().url })
    await finished(models)
    expect(models.failure()?.code).toBe("env")
    expect(models.environment()).toBe(false)
    uv = fakeUv(temporary())
    await models.start({ endpoint: hub().url })
    await finished(models)
    expect(models.environment()).toBe(true)
  })

  test("nor one whose making was given up", async () => {
    const home = temporary()
    const { models } = setup({ uv: () => fakeUv(home, "", "slow") })
    await models.start({ endpoint: hub().url })
    const there = path.join(home, "there")
    // oxlint-disable-next-line no-await-in-loop
    for (let tries = 0; !existsSync(there) && tries < 500; tries++) await Bun.sleep(10)
    models.cancel()
    await finished(models)
    expect(models.environment()).toBe(false)
  })

  test("says why the environment could not be made", async () => {
    const home = temporary()
    const { models } = setup({ uv: () => fakeUv(home, "no network") })
    await models.start({ endpoint: hub().url })
    await finished(models)
    expect(models.failure()).toEqual({ code: "env", detail: "no network" })
  })

  test("can be given up, and is not fetched on any other system", async () => {
    const { models } = setup()
    await models.start({ endpoint: hub("silent").url })
    models.cancel()
    await finished(models)
    expect(models.work()).toBeUndefined()
    expect(models.failure()).toBeUndefined()

    const server = hub()
    const other = setup({ supported: false }).models
    await other.start({ endpoint: server.url })
    await finished(other)
    expect(server.asked).toEqual([])
  })
})

function folder(config: unknown, files = ["model.safetensors", "speech_tokenizer/model.safetensors"]) {
  const directory = temporary()
  if (config !== undefined) put(path.join(directory, "config.json"), JSON.stringify(config))
  for (const file of ["vocab.json", "merges.txt", "tokenizer_config.json", "speech_tokenizer/config.json"])
    put(path.join(directory, file), "{}")
  for (const file of files) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
    writeFileSync(path.join(directory, file), safetensors(4))
  }
  return directory
}
const qwen = (type: string, speakers = {}) => ({
  model_type: "qwen3_tts",
  tts_model_type: type,
  talker_config: { spk_id: speakers },
})

describe("a model of one's own", () => {
  test("is known by its config.json", async () => {
    expect(await inspect(folder(qwen("base")))).toEqual({ kind: "base" })
    expect(await inspect(folder(qwen("custom_voice", { aria: 3067 })))).toEqual({
      kind: "custom",
      speakers: ["aria"],
    })
  })

  for (const [name, directory, problem] of [
    ["a folder with no config.json", () => folder(undefined), "noConfig"],
    ["another kind of model", () => folder({ model_type: "llama" }), "notQwen"],
    ["a voice design model", () => folder(qwen("voice_design")), "voiceDesign"],
    ["a trained model with no speakers", () => folder(qwen("custom_voice")), "noSpeakers"],
    ["one without its weights", () => folder(qwen("base"), []), "incomplete"],
    ["no folder at all", () => "/nowhere/at/all", "notFolder"],
  ] as const)
    test(`${name} is refused as ${problem}`, async () => {
      expect(await inspect(directory())).toEqual({ problem })
    })

  for (const [name, spoil] of [
    [
      "a weight file cut short",
      (at: string) => writeFileSync(path.join(at, "model.safetensors"), safetensors(4).subarray(0, -1)),
    ],
    ["an empty weight file", (at: string) => writeFileSync(path.join(at, "speech_tokenizer/model.safetensors"), "")],
    [
      "a shard that is not there",
      (at: string) =>
        put(
          path.join(at, "model.safetensors.index.json"),
          '{"weight_map":{"a":"model.safetensors","b":"two.safetensors"}}',
        ),
    ],
    ["no tokenizer words", (at: string) => rmSync(path.join(at, "vocab.json"))],
    ["no config of the speech tokenizer", (at: string) => rmSync(path.join(at, "speech_tokenizer/config.json"))],
  ] as const)
    test(`a half-copied folder with ${name} is refused`, async () => {
      const directory = folder(qwen("base"))
      spoil(directory)
      expect(await inspect(directory)).toEqual({ problem: "incomplete" })
    })

  test("may be a Drama 3 model, which reads by reference", async () => {
    const directory = dramaFolder(temporary())
    expect(await inspect(directory)).toEqual({ kind: "base", family: "drama3" })
    expect(factsOf(directory)).toMatchObject({ family: "drama3", precision: "8-bit" })
  })

  for (const file of ["codec.safetensors", "tokenizer.json"])
    test(`a half-copied Drama 3 folder without ${file} is refused`, async () => {
      const directory = dramaFolder(temporary())
      rmSync(path.join(directory, file))
      expect(await inspect(directory)).toEqual({ problem: "incomplete" })
    })

  test("is taken from inside a folder that holds just the one", async () => {
    const outer = temporary()
    const inner = path.join(outer, "epoch-6")
    cpSync(folder(qwen("base")), inner, { recursive: true })
    expect(await locate(outer)).toEqual({ kind: "base", folder: inner })
    cpSync(inner, path.join(outer, "epoch-7"), { recursive: true })
    expect(await locate(outer)).toEqual({ problem: "several", folder: outer })
    const cached = path.join(temporary(), "models--org--name")
    const snapshot = path.join(cached, "snapshots", "abc")
    cpSync(inner, snapshot, { recursive: true })
    expect(await locate(cached)).toEqual({ kind: "base", folder: snapshot })
    put(path.join(snapshot, "config.json"), '{"model_type":"llama"}')
    expect(await locate(cached)).toEqual({ problem: "notQwen", folder: cached })
    expect(await locate(temporary())).toMatchObject({ problem: "noConfig" })
  })

  test("a folder that is refused leaves nothing made", () => {
    expect(existsSync("/nowhere")).toBe(false)
  })
})

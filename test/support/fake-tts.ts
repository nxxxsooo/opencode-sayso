/**
 * A stand-in for `local/tts_server.py`, run in its place. `--model` says how it behaves: "ok",
 * "load-error" (the model does not load), "refuse" (/speak answers with an error), "break"
 * (the sound stops midway), "endless" (it never stops) or "crash" (it dies on /speak). It
 * writes its process ID and what it was asked to say beside the reference text file, or beside
 * the model's folder when it was given none. "no-voice" answers /prepare with an error, and
 * "one-bad" does so for its second voice alone.
 */
import { appendFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const option = (name: string) => process.argv[process.argv.indexOf(name) + 1]
const model = option("--model")
// A model in a folder of its own is told by the folder's name; "slow…" takes a while to load.
const behaviour = path.basename(model)
const file = process.argv.includes("--ref-text-file") ? option("--ref-text-file") : model
const loadedAt = Date.now() + (behaviour.startsWith("slow") ? 600 : 0)

writeFileSync(`${file}.args`, JSON.stringify(process.argv))
writeFileSync(`${file}.pid`, String(process.pid))
// One line for each process: the voices it holds beside "default".
const others = process.argv.flatMap((value, index) => (value === "--voice" ? [process.argv[index + 1]] : []))
appendFileSync(`${file}.loads`, `${JSON.stringify(others)}\n`)

const head = (status: string, type: string, length?: number) =>
  `HTTP/1.1 ${status}\r\nContent-Type: ${type}\r\nConnection: close\r\n${
    length === undefined ? "Transfer-Encoding: chunked" : `Content-Length: ${length}`
  }\r\n\r\n`

function json(socket: Bun.Socket, status: string, body: unknown) {
  const text = JSON.stringify(body)
  socket.end(head(status, "application/json", Buffer.byteLength(text)) + text)
}

const piece = (socket: Bun.Socket, bytes: number) => {
  socket.write(`${bytes.toString(16)}\r\n`)
  socket.write(Buffer.alloc(bytes, 1))
  socket.write("\r\n")
}

/** It speaks HTTP by hand, as only that can end a response midway and see one closed. */
const endless = new Map<Bun.Socket, Timer>()
const server = Bun.listen({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    data(socket, data) {
      const request = data.toString("utf8")
      if (request.startsWith("GET /health"))
        return json(socket, "200 OK", {
          ready: !behaviour.endsWith("load-error") && Date.now() >= loadedAt,
          sample_rate: 24_000,
          ...(behaviour.endsWith("load-error") && Date.now() >= loadedAt ? { error: "no such model" } : {}),
        })
      appendFileSync(`${file}.log`, `${request.slice(request.indexOf("\r\n\r\n") + 4)}\n`)
      if (request.startsWith("POST /prepare") && (behaviour === "no-voice" || behaviour === "one-bad")) {
        if (behaviour === "no-voice" || request.includes('"v1"'))
          return json(socket, "400 Bad Request", { error: "unknown voice" })
      }
      if (behaviour === "crash") process.exit(3)
      if (behaviour === "refuse") return json(socket, "500 Internal Server Error", { error: "generation failed" })
      socket.write(head("200 OK", "audio/L16"))
      // An odd number of bytes: a piece may end in the middle of a sample.
      piece(socket, 4_801)
      if (behaviour === "break") return void setTimeout(() => socket.end(), 20)
      if (behaviour === "endless")
        return void endless.set(
          socket,
          setInterval(() => piece(socket, 4_800), 20),
        )
      setTimeout(() => {
        piece(socket, 4_799)
        socket.end("0\r\n\r\n")
      }, 20)
    },
    close(socket) {
      if (!endless.has(socket)) return
      clearInterval(endless.get(socket))
      endless.delete(socket)
      appendFileSync(`${file}.log`, "closed\n")
    },
  },
})
console.log(JSON.stringify({ port: server.port }))

process.stdin.on("end", () => process.exit(0))
process.stdin.resume()

/** A folder with what a Qwen3-TTS model has, in miniature. */
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

/** A safetensors file of no tensors, or of one said to be `bytes` long. */
export function safetensors(bytes = 0) {
  const header = Buffer.from(JSON.stringify(bytes ? { a: { data_offsets: [0, bytes] } } : {}))
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  return Buffer.concat([length, header, Buffer.alloc(bytes)])
}

export function modelFolder(directory: string, type: string, speakers: Record<string, number> = {}) {
  const config = { model_type: "qwen3_tts", tts_model_type: type, talker_config: { spk_id: speakers } }
  mkdirSync(path.join(directory, "speech_tokenizer"), { recursive: true })
  writeFileSync(path.join(directory, "config.json"), JSON.stringify(config))
  for (const file of ["vocab.json", "merges.txt", "tokenizer_config.json", "speech_tokenizer/config.json"])
    writeFileSync(path.join(directory, file), "{}")
  for (const file of ["model.safetensors", "speech_tokenizer/model.safetensors"])
    writeFileSync(path.join(directory, file), safetensors(4))
  return directory
}

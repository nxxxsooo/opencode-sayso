/** A folder with what a Qwen3-TTS model has, in miniature. */
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

/** A safetensors file of no tensors, or of one said to be `bytes` long. */
export function safetensors(bytes = 0, more: object = {}) {
  const header = Buffer.from(JSON.stringify({ ...more, ...(bytes ? { a: { data_offsets: [0, bytes] } } : {}) }))
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  return Buffer.concat([length, header, Buffer.alloc(bytes)])
}

/** And what a Drama 3 model has: its codec beside the weights, and no index of them. */
export function dramaFolder(directory: string) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    path.join(directory, "config.json"),
    JSON.stringify({ model_type: "fish_drama3", quantization: { bits: 8 } }),
  )
  writeFileSync(path.join(directory, "tokenizer.json"), "{}")
  writeFileSync(path.join(directory, "model-00001.safetensors"), safetensors(4))
  // The codec's header says `null` for its metadata.
  writeFileSync(path.join(directory, "codec.safetensors"), safetensors(4, { __metadata__: null }))
  return directory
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

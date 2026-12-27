/**
 * The runtime of the networks that run here. The WebAssembly build: the same files on every
 * platform, where the native package carries every platform's and none for an Intel Mac.
 */
export async function onnx() {
  const ort = await import("onnxruntime-web/wasm")
  // On this thread: threads of its own would need the server to start workers.
  ort.env.wasm.numThreads = 1
  return ort
}

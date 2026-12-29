/**
 * The runtime of the networks that run here. The WebAssembly build: the same files on every
 * platform, where the native package carries every platform's and none for an Intel Mac.
 *
 * `onnx-runtime.ts` says where it is. That is not left to `imports` in package.json, which a server
 * that was running before an update goes on reading as it was.
 */
export async function onnx() {
  const ort = await import("./onnx-runtime")
  // On this thread: threads of its own would need the server to start workers.
  ort.env.wasm.numThreads = 1
  return ort
}

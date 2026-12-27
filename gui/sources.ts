/** Where the default model can be fetched from: each has its own way to an address. */

export const HUGGING_FACE = "https://huggingface.co"
export const MODELSCOPE = "https://modelscope.cn"

/** The sources offered by name; any other is typed, and addressed as Hugging Face is. */
export const SOURCES = [
  { value: HUGGING_FACE, label: "Hugging Face" },
  { value: MODELSCOPE, label: "ModelScope" },
]

const isModelScope = (address: string) => address === MODELSCOPE || address === "https://www.modelscope.cn"

export const sourceName = (address: string) =>
  SOURCES.find((each) => each.value === address)?.label ?? address.replace(/^https?:\/\//, "")

/** The one to try where this one cannot be had. */
export const otherSource = (address: string) => (isModelScope(address) ? HUGGING_FACE : MODELSCOPE)

/**
 * ModelScope has no revisions of the manifest's kind, only its branch, which may move: the
 * hash of what comes is what says whether it is the file wanted.
 */
export const fileUrl = (address: string, repo: string, revision: string, file: string) =>
  isModelScope(address)
    ? `${address}/models/${repo}/resolve/master/${file}`
    : `${address}/${repo}/resolve/${revision}/${file}`

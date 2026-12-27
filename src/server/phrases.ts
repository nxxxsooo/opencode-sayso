/**
 * The fixed words of direct mode, where no model listens: what the user can say to do
 * something on the call itself, what is not worth a message, and the few lines the call says
 * of its own accord. A phrase counts only when it is everything that was said in one stretch
 * of speech; inside a sentence the same words are just words.
 */

/** Something to do on the call, as opposed to something to tell the session. */
export type Command = "hangup" | "stop" | "mute" | "send" | "withdraw"
/** An answer to a permission request. By voice it is this once, or no. */
export type Decision = "once" | "reject"

const COMMANDS: Record<Command, readonly string[]> = {
  hangup: [
    "挂断",
    "挂断电话",
    "挂电话",
    "挂电话吧",
    "挂了",
    "挂了吧",
    "结束通话",
    "hang up",
    "end call",
    "end the call",
  ],
  stop: ["停", "停下", "停下来", "停一下", "停止", "别做了", "stop", "stop it"],
  mute: ["静音", "mute"],
  send: ["发送", "发出去", "发吧", "send", "send it"],
  withdraw: ["撤回", "算了", "不发了", "别发", "cancel", "scratch that", "never mind"],
}

const DECISIONS: Record<Decision, readonly string[]> = {
  once: ["允许", "允许一次", "可以", "同意", "yes", "allow", "allow once", "allow it"],
  reject: ["拒绝", "不行", "不允许", "不可以", "不同意", "no", "reject", "deny"],
}

/**
 * The Chinese phrases, for the transcription to lean towards: a fixed phrase that is taken
 * down as some other word of the same sound is no phrase at all.
 */
export const PHRASES_HEARD = Object.values(COMMANDS)
  .flat()
  .filter((phrase) => /[\u3400-\u9fff]/u.test(phrase))

/** Sounds people make while they think. Speech that is nothing else is not a message. */
const FILLERS = ["嗯", "啊", "呃", "额", "哦", "噢", "唉", "诶", "欸", "那个", "这个", "就是", "然后"]
const FILLER_WORDS = new Set(["um", "uh", "er", "erm", "hmm", "hm", "mm", "mhm", "ah", "oh"])
/** One syllable that is an answer in itself. Any other lone syllable is a slip or a noise. */
const WORDS_OF_ONE = new Set(["好", "行", "对", "是", "不", "否", "有", "无"])
const HAN = /[\u3400-\u9fff]/u

/**
 * The characters of the phrases and fillers above as some recognizers write them: in
 * traditional form. A short word alone gives a recognizer nothing to tell the two by.
 */
const TRADITIONAL: Record<string, string> = {
  掛: "挂",
  斷: "断",
  電: "电",
  話: "话",
  結: "结",
  來: "来",
  別: "别",
  靜: "静",
  發: "发",
  許: "许",
  絕: "绝",
  對: "对",
  無: "无",
  這: "这",
  個: "个",
  後: "后",
  額: "额",
  誒: "诶",
}

/** The words alone: no punctuation, no spacing, no capitals, and in simplified characters. */
const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .replace(/[\u3400-\u9fff]/gu, (character) => TRADITIONAL[character] ?? character)

function lookup<Name extends string>(table: Record<Name, readonly string[]>, text: string): Name | undefined {
  const said = bare(text)
  if (!said) return undefined
  for (const name of Object.keys(table) as Name[]) if (table[name].some((phrase) => bare(phrase) === said)) return name
  return undefined
}

/** The words of a text one by one, as `bare` writes them: a Chinese character, or a run of letters and digits. */
const tokens = (text: string) =>
  (text.toLowerCase().match(/\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? []).map(bare)

/** Whether the words are in a text, together and in their order. */
export function mentions(text: string, words: string) {
  const all = tokens(text)
  const some = tokens(words)
  return all.some((_, at) => some.every((word, index) => all[at + index] === word))
}

/** What the stretch of speech asks the call to do, if it is one of the fixed phrases and nothing else. */
export const command = (text: string) => lookup(COMMANDS, text)

/** The decision the stretch of speech gives, if it is one of the fixed answers and nothing else. */
export const decision = (text: string) => lookup(DECISIONS, text)

/** Whether nothing was said that is worth a message: no words, fillers only, or a lone stray syllable. */
export function filler(text: string) {
  let rest = bare(text)
  if (!rest) return true
  if (!HAN.test(rest)) {
    const words = text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
    return words.every((word) => FILLER_WORDS.has(word))
  }
  if ([...rest].length === 1) return !WORDS_OF_ONE.has(rest)
  for (let found = true; found && rest;) {
    found = false
    for (const sound of FILLERS) {
      if (!rest.startsWith(sound)) continue
      rest = rest.slice(sound.length)
      found = true
    }
  }
  return !rest
}

/**
 * Whether the transcription marks the speech as breaking off, which it does with an
 * ellipsis ("我...", "然后再..."). Such a sentence is waited for, not sent.
 */
export const trailingOff = (text: string) => /(\.{2,}|…+)\s*$/u.test(text)

/**
 * A stretch that ends on one of these has not ended its sentence: the stop the transcription
 * put after it marks only the pause. Words that can end one, such as 的 or 对, are left out.
 */
const DANGLING =
  /(?:把|被|将|个|跟|和|与|或|比|从|向|给|让|因为|所以|但是|如果|然后|还有|就是|\b(?:the|a|an|and|or|but|because|to|of|with|from|my|your|our|their|its))$/iu

/** The stretches of one message as one text. No word is changed. */
export function joined(pieces: readonly string[]) {
  return pieces.reduce((text, piece) => {
    if (!text) return piece
    const open = text.replace(/(?<![.。])[.。]$/u, "")
    const before = open !== text && DANGLING.test(open) ? open : text
    // Latin is written with a space between, Chinese with none.
    const spaced = /[\x21-\x7e]$/.test(before) && /^[\x21-\x7e]/.test(piece)
    return `${before}${spaced ? " " : ""}${piece}`
  }, "")
}

export type Language = "zh" | "en"

/** The language of what they said, for the call's own lines: Chinese if any of it is. */
export const languageOf = (text: string): Language => (HAN.test(text) ? "zh" : "en")

/** What the session wants leave for, in a few spoken words. */
export interface Asked {
  action: string
  what?: string
}

const LINES = {
  zh: {
    noSession: "没有打开的会话。打开一个，我再发。",
    remote: "这个会话在另一台服务器上，语音发不过去。",
    notSent: "这句话没有发出去。",
    alreadySent: "已经发出去了，撤不回来。",
    failed: "会话出错了，详情在屏幕上。",
    again: "没听清。允许一次，还是拒绝？",
    onScreen: "请在屏幕上决定。",
    allowed: "已允许。",
    rejected: "已拒绝。",
    missed: "刚才换了连接，最后那句没记下来，请再说一遍。",
    unheard: "刚才有一小段没听清，请再说一遍。",
    other: "另一个会话",
  },
  en: {
    noSession: "No session is open. Open one and I will send it.",
    remote: "That session is on another server. Voice cannot reach it.",
    notSent: "That was not sent.",
    alreadySent: "It has been sent already and cannot be taken back.",
    failed: "The session ran into an error. The details are on screen.",
    again: "I did not catch that. Allow once, or reject?",
    onScreen: "Please decide on screen.",
    allowed: "Allowed.",
    rejected: "Rejected.",
    missed: "The connection changed and I did not take down what you said last. Please say it again.",
    unheard: "I missed a bit of what you just said. Please say it again.",
    other: "Another session",
  },
} as const

export type Line = keyof (typeof LINES)["en"]

/** One of the call's own lines, in the user's language. */
export const line = (name: Line, language: Language) => LINES[language][name]

/** Whose answer follows, when its session is not the one on screen. */
export function from(title: string | undefined, text: string, language: Language) {
  const name = title?.trim() || LINES[language].other
  return language === "zh" ? `${name}：${text}` : `${name}: ${text}`
}

/** What kind of thing each of OpenCode's actions is, as said of a request. */
const KINDS: { actions: RegExp; en: string; zh: string }[] = [
  { actions: /^(bash|shell)$/, en: "run a command", zh: "运行一条命令" },
  { actions: /^(edit|write|patch)$/, en: "change a file", zh: "修改文件" },
  { actions: /^(read|glob|grep|list)$/, en: "read files", zh: "读取文件" },
  { actions: /^external_directory$/, en: "work outside the project folder", zh: "访问项目目录以外的文件" },
  { actions: /^(webfetch|websearch)$/, en: "go on the web", zh: "访问网络" },
  { actions: /^(subagent|task)$/, en: "start a subagent", zh: "启动一个子代理" },
]

/**
 * What is said of a permission request where voice cannot decide it: with Grok, and with only
 * the user's voice taken. It is read on the screen, so what is asked for is not read out.
 */
export function deferred(asked: Asked, language: Language) {
  const kind = KINDS.find((each) => each.actions.test(asked.action))
  return language === "zh"
    ? `想${kind?.zh ?? "做一件需要你许可的事"}，请在屏幕上决定。`
    : `Wants to ${kind?.en ?? "do something that needs your permission"}. Please decide on screen.`
}

/** The question a permission request is put as. What is asked for comes from the session, so it is kept short. */
export function question(asked: Asked, language: Language) {
  const what = [asked.action, asked.what].filter(Boolean).join(language === "zh" ? "，" : ", ")
  return language === "zh"
    ? `需要你的许可：${what}。允许一次，还是拒绝？`
    : `Permission needed: ${what}. Allow once, or reject?`
}

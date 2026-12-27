/**
 * What there is to read for "Only my voice", about 15 s of it. Whoever speaks Chinese gets it
 * mixed with English terms, as it is spoken at a computer, whatever the app's own language.
 */

const PASSAGES = {
  mixed:
    "帮我打开 OpenCode，看一下今天这个 project 改了哪些地方。把 test 再跑一遍，告诉我哪几个没通过。如果全部通过，就写一个 commit，开个 PR 让我 review 一下。对，就这样。",
  traditional:
    "幫我打開 OpenCode，看一下今天這個 project 改了哪些地方。把 test 再跑一遍，告訴我哪幾個沒通過。如果全部通過，就寫一個 commit，開個 PR 讓我 review 一下。對，就這樣。",
  en: "Open OpenCode and show me what changed in this project today. Run the tests again and tell me which ones failed. If they all pass, write a commit and open a pull request for me to review. That is all.",
  de: "Öffne OpenCode und zeig mir, was sich heute in diesem Projekt geändert hat. Lass die Tests noch einmal laufen und sag mir, welche fehlschlagen. Wenn alle durchlaufen, schreib einen Commit und öffne einen Pull Request. Das war alles.",
}

/** `app` is the app's language, `speech` the "language you speak" setting. */
export function passage(app: string, speech: string, systemChinese: boolean) {
  if (app.startsWith("zht")) return PASSAGES.traditional
  if (app.startsWith("zh") || speech.startsWith("zh") || (speech === "auto" && systemChinese)) return PASSAGES.mixed
  return (speech === "auto" ? app : speech).startsWith("de") ? PASSAGES.de : PASSAGES.en
}

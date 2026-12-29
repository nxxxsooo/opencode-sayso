/**
 * The play button of the answers of a session: a speaker under each one, and the same in the
 * message's menu. It reads the answer aloud, and pressed again it stops.
 *
 * Tool calls part an answer into passages. Where there are several, the button opens a menu of
 * them. The message's menu is that of one step of the answer and reads that step's passage.
 *
 * The app has no way into its own row under an answer (copy icon, model name): the slot comes
 * after that row. So the button is made to the measure of the app's copy button and drawn up
 * onto that row, at its right end. It is always there, so that any answer can be played: in full under the latest one,
 * faint under an earlier one until the pointer is on it. The pointer on the message itself is not
 * told to the slot, so it cannot fade with the app's row.
 *
 * Neither can read only what is selected: the app (2.7.0) tells a plugin nothing of the selected
 * text. The menu's item is given the whole message, and its title cannot change.
 */
import ui from "@opencode/ui"

/** The plugin's own `icons/speaker.svg`. */
const SPEAKER = "speaker"
/** The app's copy button, and ours. */
const BUTTON = 20
/**
 * What the app leaves between its row and the slot, under the latest answer and under the others,
 * by version of the app, oldest first. A version not here is given the gaps of the one before it,
 * and `test/play-button.test.ts` fails until it is measured.
 */
export const GAPS: readonly (readonly [version: string, gap: { latest: number; earlier: number }])[] = [
  ["2.6.7", { latest: 18, earlier: 4 }],
  ["2.7.0", { latest: 18, earlier: 4 }],
]

const numbered = (version: string) => version.split(".").map((part) => Number.parseInt(part, 10))

/** The gaps of this version of the app; none for one older than any measured. */
function gapsOf(version: string) {
  const mine = numbered(version)
  return GAPS.findLast(([measured]) => {
    const theirs = numbered(measured)
    const at = theirs.findIndex((part, index) => part !== mine[index])
    return at < 0 || mine[at]! > theirs[at]!
  })?.[1]
}

/** What the server tells of an answer's passages: `passagesOf` in `src/server/replay.ts`. */
export interface Passages {
  /** The answer's first message, by which the interface knows it. */
  turn?: string
  /** The first words of each. */
  passages: string[]
  /** Those that hold text of the message asked about. */
  holding: number[]
}
/** The copy icon's grey, at half its strength. */
const FAINT = "#80808080"

const keyOf = (messageID: string) => `opencode-sayso-replay-${messageID}`

export function addReplay(
  ctx: WindowContext,
  input: {
    /** The message being read. */
    playing(): string | undefined
    /** The session on screen is on the app's own server. */
    local(): boolean
    toggle(sessionID: string, messageID: string, passage?: number): void
    /** Of the answer this message is part of; nothing, and said so, where it cannot be told. */
    passages(sessionID: string, messageID: string): Promise<Passages | undefined>
    onChange(listener: () => void): () => void
  },
) {
  const I18n = ctx.GetService("I18n")
  const Timeline = ctx.GetService("Timeline")
  const Menu = ctx.GetService("Menu")
  const gap = gapsOf(ctx.GetService("App").Version)
  const t = (key: string) => I18n.T(key)

  /** `clicked` is for the message's menu, which says which step of the answer was meant. */
  async function play(sessionID: string, messageID: string, clicked = false) {
    if (input.playing() === messageID) return input.toggle(sessionID, messageID)
    const found = await input.passages(sessionID, messageID)
    if (!found?.turn) return
    const { turn, passages, holding } = found
    if (input.playing() === turn || passages.length < 2) return input.toggle(sessionID, turn)
    if (clicked && holding.length === 1) return input.toggle(sessionID, turn, holding[0])
    const picked = await Menu.OpenAsync({
      anchorKey: keyOf(turn),
      side: "top",
      label: t("ui.play"),
      items: [
        { id: "all", title: t("ui.playAll"), icon: SPEAKER },
        { kind: "separator" },
        ...passages.map((title, index) => ({ id: String(index), title })),
      ],
    })
    if (picked) input.toggle(sessionID, turn, picked === "all" ? undefined : Number(picked))
  }

  // The app draws these once: they are taken out and put back when they have to look different.
  const add = () => [
    ctx.AddSlot({
      id: "replay",
      at: "session.message.footer",
      render: (view, props) => {
        if (!input.local() || !props.completed) return null
        // The footer is told no text. The turn it closes has all of it, by the same message.
        const turns = Timeline.Turns(props.sessionId)
        const turn = turns.find((item) => item.messageId === props.messageId)
        if (turn?.role !== "assistant" || !turn.text?.trim()) return null
        const latest = turn === turns.at(-1)
        const now = input.playing() === props.messageId
        const label = t(now ? "ui.stopPlay" : "ui.play")
        const full = latest ? "icon-weak" : FAINT
        const button = ui.box(
          {
            key: keyOf(props.messageId),
            w: BUTTON,
            h: BUTTON,
            ml: gap ? 0 : -2,
            center: true,
            radius: 4,
            role: "button",
            hover: "surface-hover",
            label,
            help: label,
            helpSide: "top",
            hoverGroup: true,
            onPress: view.Handler(() => void play(props.sessionId, props.messageId)),
          },
          [
            ui.icon(SPEAKER, {
              size: 15,
              color: now ? "accent" : full,
              hoverGroupColor: now ? "accent" : "icon-weak",
            }),
          ],
        )
        if (!gap) return ui.box({}, [button])
        // At the end of the row: beside the copy button the app shows the model's name.
        const mt = -((latest ? gap.latest : gap.earlier) + BUTTON)
        return ui.row({ w: "full", justify: "end", mt }, [button])
      },
    }),
    ctx.AddMenuItem({
      id: "replay",
      menu: "session.message",
      title: t("ui.play"),
      icon: SPEAKER,
      when: (_messageID, message) => input.local() && message?.role === "assistant" && !!message.text?.trim(),
      run: (_messageID, message) => {
        if (message) void play(message.sessionId, message.messageId, true)
      },
    }),
  ]
  const lookOf = () => [input.local(), input.playing(), I18n.Locale().id].join("\n")
  let look = lookOf()
  let added = add()
  const refresh = () => {
    const next = lookOf()
    if (next === look) return
    look = next
    for (const contribution of added) contribution.Withdraw()
    added = add()
  }
  const offChange = input.onChange(refresh)
  const locale = I18n.Changed.Connect(refresh)
  return () => {
    offChange()
    locale.Disconnect()
  }
}

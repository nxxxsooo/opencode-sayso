/**
 * The play button of the answers of a session: a speaker under each one, and the same in the
 * message's menu. It reads the answer aloud, and pressed again it stops.
 *
 * The app has no way into its own row under an answer (copy icon, model name): the slot comes
 * after that row. So the button is made to the measure of the app's copy button and drawn up
 * onto that row, at its right end. It is always there, so that any answer can be played: in full under the latest one,
 * faint under an earlier one until the pointer is on it. The pointer on the message itself is not
 * told to the slot, so it cannot fade with the app's row.
 *
 * Neither can read only what is selected: the app (2.6.7) tells a plugin nothing of the selected
 * text. The menu's item is given the whole message, and its title cannot change.
 */
import ui from "@opencode/ui"

/** The plugin's own `icons/speaker.svg`. */
const SPEAKER = "speaker"
/** The app's copy button, and ours. */
const BUTTON = 20
/** What the app leaves between its row and the slot, under the latest answer and under the others. */
const GAP = { latest: 18, earlier: 4 }
/**
 * The version of the app those gaps were measured on. On any other the button is not drawn up:
 * a button under the row is better than one lying over it.
 */
const MEASURED = "2.6.7"
/** The copy icon's grey, at half its strength. */
const FAINT = "#80808080"

export function addReplay(
  ctx: WindowContext,
  input: {
    /** The message being read. */
    playing(): string | undefined
    /** The session on screen is on the app's own server. */
    local(): boolean
    toggle(sessionID: string, messageID: string): void
    onChange(listener: () => void): () => void
  },
) {
  const I18n = ctx.GetService("I18n")
  const Timeline = ctx.GetService("Timeline")
  const measured = ctx.GetService("App").Version === MEASURED
  const t = (key: string) => I18n.T(key)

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
            key: `opencode-sayso-replay-${props.messageId}`,
            w: BUTTON,
            h: BUTTON,
            ml: measured ? 0 : -2,
            center: true,
            radius: 4,
            role: "button",
            hover: "surface-hover",
            label,
            help: label,
            helpSide: "top",
            hoverGroup: true,
            onPress: view.Handler(() => input.toggle(props.sessionId, props.messageId)),
          },
          [
            ui.icon(SPEAKER, {
              size: 15,
              color: now ? "accent" : full,
              hoverGroupColor: now ? "accent" : "icon-weak",
            }),
          ],
        )
        if (!measured) return ui.box({}, [button])
        // At the end of the row: beside the copy button the app shows the model's name.
        const mt = -((latest ? GAP.latest : GAP.earlier) + BUTTON)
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
        if (message) input.toggle(message.sessionId, message.messageId)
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

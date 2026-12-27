/** The voices as cards, the same in the call's voice panel and on the settings page. */
import ui from "@opencode/ui"

import type { Translate, VoiceCard } from "./model"

export const CARD_H = 58

export interface CardActions {
  choose(id: string): void
  preview(id: string): void
  /** Where an entry can be edited: opens its menu at the button of this key. */
  menu?(id: string, anchorKey: string): void
}

/**
 * Two to a row, one where there is no room for two. The arrow keys move between them, Enter
 * chooses and Space plays: the play button is what takes the keyboard where a voice has one.
 */
export function voiceCards(
  view: View,
  input: { prefix: string; cards: readonly VoiceCard[]; t: Translate; actions: CardActions },
): UiNode {
  const { prefix, t, actions } = input
  const card = (voice: VoiceCard) => {
    const usable = voice.unusable === undefined
    const choose = view.Handler(() => actions.choose(voice.id))
    const line = voice.unusable ?? voice.line ?? ""
    const name = [voice.name, line, voice.selected ? t("ui.voice.inUse") : ""].filter(Boolean).join(t("ui.voice.comma"))
    const playable = usable && voice.preview !== undefined
    const state = voice.preview === "idle" ? "ui.voice.preview" : "ui.voice.stopPreview"
    // With a menu there is a third thing to press, and Enter must stay the pressed one's own.
    const keyed = usable && !actions.menu
    return ui.frame(
      {
        key: `${prefix}-card-${voice.id}`,
        direction: "row",
        w: "48%",
        minW: 180,
        h: CARD_H,
        grow: 1,
        radius: 8,
        border: voice.selected ? "accent" : "border-weak",
        borderWidth: voice.selected ? 1.5 : 1,
        fill: voice.selected ? "surface-2" : undefined,
        keys: keyed ? ["Enter"] : undefined,
        onKey: keyed ? choose : undefined,
      },
      [
        ui.col(
          {
            key: `${prefix}-choose-${voice.id}`,
            grow: 1,
            shrink: true,
            minW: 0,
            h: "full",
            pl: 10,
            pr: 4,
            gap: 2,
            radius: 8,
            justify: "center",
            hover: usable && !voice.selected ? "surface-hover" : undefined,
            cursor: usable ? "pointer" : "default",
            focusable: usable && !(keyed && playable),
            role: keyed && playable ? "group" : "button",
            label: name,
            onPress: usable ? choose : undefined,
          },
          [
            ui.row({ w: "full", gap: 4, align: "center" }, [
              voice.selected ? ui.icon("check-small", { size: 16, color: "accent" }) : null,
              ui.text(voice.name, {
                shrink: true,
                minW: 0,
                size: 13,
                weight: "medium",
                color: usable ? "text-strong" : "text-weaker",
                truncate: true,
              }),
            ]),
            ui.text(line, {
              w: "full",
              size: 12,
              color: usable ? "text-weak" : "text-weaker",
              truncate: true,
              help: line || undefined,
            }),
          ],
        ),
        playable
          ? ui.box({ pt: 8, pr: 8 }, [
              ui.box(
                {
                  key: `${prefix}-play-${voice.id}`,
                  w: 26,
                  h: 26,
                  radius: 13,
                  center: true,
                  fill: voice.selected ? "surface-1" : "surface-2",
                  border: "border-base",
                  hover: "surface-hover",
                  cursor: "pointer",
                  focusable: true,
                  role: "button",
                  label: t(state, { name: voice.name }),
                  help: t(state, { name: voice.name }),
                  onPress: view.Handler(() => actions.preview(voice.id)),
                },
                [
                  voice.preview === "loading"
                    ? ui.loader({})
                    : ui.icon(voice.preview === "playing" ? "square" : "play", { size: 14 }),
                ],
              ),
            ])
          : null,
        actions.menu
          ? ui.box({ pt: 8, pr: 8, pl: playable ? -4 : 0 }, [
              ui.iconButton({
                key: `${prefix}-more-${voice.id}`,
                icon: "outline-dots",
                label: t("page.moreFor", { name: voice.name }),
                size: "small",
                variant: "ghost",
                menuTrigger: true,
                onPress: view.Handler(() => actions.menu!(voice.id, `${prefix}-more-${voice.id}`)),
              }),
            ])
          : null,
      ],
    )
  }
  return ui.frame(
    { direction: "row", w: "full", gap: 8, wrap: true, focusGroup: true, role: "group", label: t("ui.voices") },
    [
      ...input.cards.map(card),
      // Hold the places beside the last cards, which would otherwise be wider than the others: the
      // panel has two to a row, the settings page as many as fit.
      ...Array.from({ length: actions.menu ? 3 : input.cards.length % 2 }, (_, index) =>
        ui.box({ key: `${prefix}-card-none-${index}`, w: "48%", minW: 180, grow: 1, h: actions.menu ? 0 : undefined }),
      ),
    ],
  )
}

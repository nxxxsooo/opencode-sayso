/**
 * The two things a call needs from a speech service, and nothing of how it provides
 * them: ears that take down what the user says, and a mouth that says a text as it is
 * written. Today both are one realtime connection to Grok (`wire.ts`); separate
 * speech-to-text and text-to-speech services can take their place behind the same two
 * interfaces.
 */
import type { Judgement } from "./ears"

/** What the ears report. `id` names one stretch of speech, from its first sound to its words. */
export interface Hearing {
  /**
   * The user is speaking: a stretch began, or went on after a pause. `at` is when, as near as
   * it can be placed; unset when it cannot be.
   */
  began(id: string, at?: number): void
  /** Their words so far. */
  partial(id: string, text: string): void
  /** They have stopped, for now. The words of the stretch follow in `heard`, once. */
  paused(id: string): void
  /**
   * The words of a stretch, as transcribed. Empty when the sound was no words. `voice`: whose
   * it sounded like, when only the user's own voice is taken (`ears.ts`).
   */
  heard(id: string, text: string, voice?: Judgement): void
  /** A stretch is in someone else's voice; its words follow. Only the local voice tells this early. */
  another?(id: string): void
  /**
   * The words of a sound too short to have been reported as a stretch, which are all of a phrase
   * that stops or hangs up. Only the local voice tells this.
   */
  phrase?(id: string, text: string, voice?: Judgement): void
  /** The words of a stretch that began are lost and will not come. */
  gone(id: string): void
}

/** How a text that was to be said ended, and what of it reached the user's ears. */
export interface Spoken {
  /**
   * `heard` to the end; `cut` when it was stopped after some of it had been heard; `lost` when
   * not a sound of it was heard, or the rest of it could not be had; `unread` when nothing
   * could make a sound of it, so that there is no use in saying it again.
   */
  how: "heard" | "cut" | "lost" | "unread"
  /** What of it was heard. */
  text: string
  /** The voice broke off part way through it: the user did not stop it, and did not hear it out. */
  short?: boolean
  /** Of a text `heard`: how much sound of it reached the speaker, in milliseconds. */
  ms?: number
  /** Of a text `lost`: the voice was waited for as long as it is, so it is not asked again. */
  unanswered?: boolean
  /**
   * Of a text of which sound reached the speaker: how long nothing sounded before it, since the
   * sound before it ended or since it was given, whichever is later. In milliseconds.
   */
  silence?: number
}

export interface Mouth {
  /**
   * The local engine: this side judges the words it hears, so a permission may be asked and
   * answered through it. With any other the request is decided on screen.
   */
  readonly local?: boolean
  /**
   * Says the text as it is written, word for word. One text at a time. `voice`: the id of a
   * local voice to say this one text in; `began` is told of its first sound.
   *
   * `arrived` is told once all of its sound is here, where it is still to be heard. From then
   * on one more text may be given, which is heard after it.
   */
  say(text: string, voice?: string, began?: () => void, arrived?: () => void): Promise<Spoken>
  /**
   * Takes back the text given to be heard after another, which ends `lost`. False, with
   * nothing changed, once its turn at the speaker has come.
   */
  drop?(): boolean
  /**
   * The microphone has speech captured since `since` that recognition has not reported the end
   * of. Left out where that cannot be told.
   */
  behind?(since: number): boolean
  /** The microphone has closed: what recognition has open ends now. */
  cut?(): void
  /** Stops what is being said, at once. */
  hush(): void
}

/**
 * Speech that Grok's connection does not report, waited for and then sent again.
 *
 * Grok starts an answer of its own to every stretch of speech it takes in. Speech that begins
 * between the moment it takes a stretch in and the start of that answer is not reported as it
 * begins: no `speech_started` comes. That moment lies two to three and a half seconds after
 * their last word, which is when someone who paused to think goes on. Seen on live calls:
 *
 * - A sentence begun 0.1 s before the stretch was taken in: nothing while it was said. Once
 *   it was over, its beginning and its end were reported together, from where it began, and
 *   its words were whole. (Audio sent a second time right after it had ended was taken for
 *   more of the same speech, and the words came twice.)
 * - A lone "发送" in the same place, with a text given to Grok to say a second and a half
 *   later: never reported at all.
 *
 * So the microphone is listened to here as well (`Tape`), for that moment only. Sound loud
 * enough to be speech that began there is a stretch the listener is told of at once, so that
 * nothing is sent or read aloud over it. Then:
 *
 * - Grok reports it, late or not, from where it began: those are its words.
 * - Grok reports it from later than it began: its start was lost. Once they have stopped
 *   speaking, all of it is sent again, and the words of the second hearing stand for it; the
 *   words of the first, which lack the start, are not passed on, so nothing is doubled.
 * - Grok reports nothing for as long as it would take to: it is sent again.
 *
 * To the listener it is one stretch throughout, begun when the microphone heard it begin. A
 * stretch that is in no transcript after all that is reported as missed, so that the user is
 * told: sound that was loud enough to be speech never goes without a word.
 */
import type { Clock } from "./clock"
import { TAPE, type Tape } from "./tape"

export const REWIND = {
  /** This much loud sound, in milliseconds, is taken for speech. */
  enough: 160,
  /** How late Grok places the start of speech it hears from the start: 180 to 360 ms were measured. */
  late: 250,
  /**
   * A start that is missing by more than this beyond the usual lateness was lost. It is small,
   * since a syllable is short: taking a start for lost that was not costs a few seconds, the
   * other mistake costs a word.
   */
  clip: 100,
  /** How long after its answer started Grok is given to report speech before sound stops counting as at risk. */
  wait: 900,
  /** An answer of Grok's that has not ended is waited for this long before audio is sent again. */
  settle: 2_000,
  /**
   * The microphone has to have been quiet this long before audio is sent again. Grok decides
   * that speech is over after a second and a third of quiet and says so a third of a second
   * later; until then it may still report the speech itself, and audio sent before that
   * would be heard as more of the same speech.
   */
  quiet: 2_000,
  /** Quiet sent before and after the speech, and the most quiet left inside it. */
  lead: 300,
  tail: 250,
  pause: 600,
  /** How long Grok has to report the speech that was sent again. */
  answer: 2_500,
  /** How long after a stretch ended Grok may still take it in and answer it. */
  commit: 3_000,
  /** Speech that could not be sent again within this time is given up on. */
  most: TAPE.kept - 5_000,
}

export interface RewindIO {
  /** Sends microphone audio to Grok again. */
  audio(pcm: Uint8Array): void
  /** How many answers of Grok's own are still due. */
  due(): number
  /** The microphone heard a stretch begin that Grok has not reported. */
  began(id: string, at: number): void
  paused(id: string): void
  heard(id: string, text: string): void
  /** The words of a stretch are lost for good. */
  missed(id: string): void
  log?(entry: Record<string, unknown>): void
}

/** Speech at risk, from when the microphone heard it begin until its words are in. */
interface Take {
  /** The stretch as the listener knows it. */
  id: string
  /** Where it begins in the stream, and when that was. */
  start: number
  at: number
  made: number
  /** `open` until it is sent again, `sent` when it was. */
  state: "open" | "sent"
  /** Grok reported it from later than it began. */
  clipped: boolean
  /** Words of it that were not passed on. */
  held: string[]
  /** Grok reported it from where it first lay in the stream after it was sent again: its item may hold it twice. */
  late?: boolean
  twice?: boolean
  /** Where it lies in the stream the second time. */
  sent?: { start: number; end: number }
  /** Grok's item for the second hearing. */
  confirmed?: string
}

export class Rewind {
  /** Grok reports speech under way. */
  private open = false
  /** When a stretch was reported over that Grok has not taken in yet. */
  private stoppedAt: number | undefined
  /** Where the stretch last reported over ended. */
  private lastEnd: number | undefined
  /** From the end of the stretch Grok took in to the start of its answer: what is said here is at risk. */
  private gap: { from: number; committed: number; to?: number; answered?: number; closed: boolean } | undefined
  /** Grok's answer to the last stretch. */
  private own: { id: string; at: number; done: boolean } | undefined
  private take: Take | undefined
  /** Grok's items that are part of a stretch the listener knows by another name. */
  private readonly names = new Map<string, string>()
  /** Items whose words are not passed on: a second hearing stands for them. */
  private readonly withheld = new Set<string>()
  /** Items of a stretch that was given up on. */
  private readonly dead = new Set<string>()
  private count = 0
  private closed = false

  constructor(
    private readonly tape: Tape,
    private readonly io: RewindIO,
    private readonly clock: Clock,
  ) {}

  /**
   * Grok reports speech, with its position in the stream. Returns the stretch to report to the
   * listener, and when it began if that is known better here; nothing if it is not to be reported.
   */
  started(item: string, position: number | undefined): { id: string; at?: number } | undefined {
    this.open = true
    this.stoppedAt = undefined
    if (this.dead.has(item)) return undefined
    const take = this.take
    if (!take) {
      const gap = this.gap
      const begun = gap && !gap.closed && position !== undefined ? this.beginningOf(position, gap) : undefined
      if (gap) gap.closed = true
      if (!begun) return { id: this.names.get(item) ?? item }
      // Its start was lost before anything was suspected: the stretch keeps Grok's name for it.
      this.take = {
        id: item,
        start: begun.start,
        at: begun.at,
        made: this.clock.now(),
        state: "open",
        clipped: true,
        held: [],
      }
      this.withheld.add(item)
      this.io.log?.({ type: "rewind", what: "clipped", id: item, start: begun.start, reported: position })
      return { id: item, at: begun.at }
    }
    if (take.confirmed !== undefined && take.confirmed !== item) return { id: this.names.get(item) ?? item }
    this.names.set(item, take.id)
    if (take.sent && position !== undefined && position > take.sent.end) {
      // Speech that began after what was sent again: a stretch of its own.
      this.names.delete(item)
      return { id: item }
    }
    if (take.sent && (position === undefined || position >= take.sent.start - 50)) {
      // The second hearing.
      take.confirmed = item
      this.withheld.delete(item)
      this.io.log?.({ type: "rewind", what: "confirmed", id: take.id, item, reported: position })
      return { id: take.id, at: take.at }
    }
    if (position === undefined || position - REWIND.late - take.start < REWIND.clip) {
      // Heard from where it began, however late that is said: these are its words.
      this.io.log?.({ type: "rewind", what: "heard", id: take.id, item, start: take.start, reported: position })
      if (!take.sent) {
        this.take = undefined
        if (this.gap) this.gap.closed = true
        return { id: take.id, at: take.at }
      }
      // It had been sent again already, and Grok may take that for more of the same speech.
      take.confirmed = item
      take.late = true
      this.withheld.delete(item)
      return { id: take.id, at: take.at }
    }
    take.clipped = true
    this.withheld.add(item)
    this.io.log?.({ type: "rewind", what: "clipped", id: take.id, item, start: take.start, reported: position })
    return { id: take.id, at: take.at }
  }

  /** Grok reports the speech over, at a position in the stream. Returns the stretch to report as paused. */
  stopped(item: string, end: number | undefined) {
    this.open = false
    this.stoppedAt = this.clock.now()
    this.lastEnd = end ?? this.tape.length
    const take = this.take
    if (take?.late && take.confirmed === item && take.sent)
      take.twice = end === undefined || end > take.sent.start + REWIND.lead
    this.clock.after(REWIND.commit, () => this.look())
    return this.name(item)
  }

  /** The stretch an item is reported as, while it is being said. */
  name(item: string) {
    return this.dead.has(item) ? undefined : (this.names.get(item) ?? item)
  }

  /** Grok has taken a stretch in. Its answer follows, and what is said until then is at risk. */
  committed() {
    const now = this.clock.now()
    this.stoppedAt = undefined
    this.gap = { from: this.lastEnd ?? this.tape.length, committed: now, closed: false }
    this.look()
    this.clock.after(REWIND.settle + REWIND.wait, () => this.look())
  }

  /** Grok's answer to the stretch has started. */
  answering(id: string) {
    const now = this.clock.now()
    this.own = { id, at: now, done: false }
    const gap = this.gap
    if (gap && gap.to === undefined) {
      gap.to = this.tape.length
      gap.answered = now
    }
    this.look()
    this.clock.after(REWIND.wait, () => this.look())
    this.clock.after(REWIND.settle, () => this.look())
  }

  /** A response has ended. */
  answered(id: string) {
    if (this.own?.id !== id) return
    this.own.done = true
    this.look()
  }

  /** The words of an item. Returns the stretch they belong to, or nothing if they are not to be passed on. */
  words(item: string, text: string): { id: string; text: string } | undefined {
    if (this.dead.delete(item)) return undefined
    const take = this.take
    if (this.withheld.has(item)) {
      this.io.log?.({ type: "rewind", what: "withheld", item, text })
      if (take && this.names.get(item) === take.id && text) take.held.push(text)
      return undefined
    }
    const id = this.names.get(item) ?? item
    this.names.delete(item)
    if (take?.confirmed !== item) return { id, text }
    const said = take.twice ? once(text) : text
    this.io.log?.({ type: "rewind", what: "done", id, text: said })
    this.forget(take)
    return { id, text: said }
  }

  close() {
    this.closed = true
  }

  /**
   * Where the speech Grok reports at `position` really began, if that is so much earlier
   * that its start was lost, and it began where speech is at risk.
   */
  private beginningOf(position: number, gap: { from: number; to?: number }) {
    const run = this.tape.runs(gap.from, gap.to).findLast((candidate) => candidate.start <= position)
    if (!run || run.end < position - REWIND.late - TAPE.breath) return undefined
    return position - REWIND.late - run.start >= REWIND.clip ? run : undefined
  }

  /** Looks for speech at risk, and sends it again once Grok has had its time to report it. Called as audio comes in. */
  look() {
    if (this.closed) return
    const now = this.clock.now()
    const gap = this.gap
    if (!this.take && gap && !gap.closed) {
      const run = this.tape.runs(gap.from, gap.to).find((candidate) => candidate.loud >= REWIND.enough)
      if (run) {
        this.take = {
          id: `again_${++this.count}`,
          start: run.start,
          at: run.at,
          made: now,
          state: "open",
          clipped: false,
          held: [],
        }
        this.io.log?.({ type: "rewind", what: "suspected", id: this.take.id, start: run.start })
        this.io.began(this.take.id, run.at)
      } else if (gap.answered !== undefined ? now - gap.answered >= REWIND.wait : now - gap.committed >= REWIND.settle)
        gap.closed = true
    }
    const take = this.take
    if (!take || take.state !== "open") return
    if (now - take.made > REWIND.most) return this.fail(take)
    if (!this.safe(now)) return
    const sent = this.tape.again(
      take.start - REWIND.lead,
      (this.tape.spokeUntil ?? take.start) + REWIND.tail,
      REWIND.pause,
    )
    take.sent = { start: sent.start, end: sent.end }
    take.state = "sent"
    this.io.log?.({ type: "rewind", what: "sent", id: take.id, from: take.start, ...take.sent, clipped: take.clipped })
    for (const pcm of sent.pcm) this.io.audio(pcm)
    this.io.paused(take.id)
    this.clock.after(REWIND.answer, () => {
      if (this.take === take && take.confirmed === undefined) this.fail(take)
    })
  }

  /** Whether audio sent now would be heard as it is: nobody speaking, and no answer of Grok's about to start. */
  private safe(now: number) {
    if (this.open || this.tape.quiet() < REWIND.quiet || this.io.due() > 0) return false
    if (this.stoppedAt !== undefined && now - this.stoppedAt < REWIND.commit) return false
    return !this.own || this.own.done || now - this.own.at >= REWIND.settle
  }

  private forget(take: Take) {
    if (this.take === take) this.take = undefined
    for (const [item, id] of this.names) {
      if (id !== take.id) continue
      this.names.delete(item)
      if (this.withheld.delete(item)) this.dead.add(item)
    }
    // Their words have mostly come and gone already; the names are kept only for those still to come.
    if (this.dead.size > 64) this.dead.clear()
  }

  /** The second hearing brought nothing, or could not be had. */
  private fail(take: Take) {
    if (this.closed) return
    this.io.log?.({ type: "rewind", what: "failed", id: take.id, clipped: take.clipped, state: take.state })
    this.forget(take)
    if (this.gap) this.gap.closed = true
    this.io.paused(take.id)
    // Words that are whole are passed on after all. Anything else is said to be missing.
    if (!take.clipped && take.held.length) this.io.heard(take.id, take.held.join(" "))
    else this.io.missed(take.id)
  }
}

/** A text that is the same words twice over, once. */
function once(text: string) {
  const whole = text.trim()
  for (let at = 1; at < whole.length; at++) {
    const first = whole.slice(0, at).trim()
    if (first && first === whole.slice(at).trim()) return first
  }
  return whole
}

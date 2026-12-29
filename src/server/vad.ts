/**
 * Where the user's speech begins and ends in the microphone stream, for the local voice. A
 * detector says of each piece of audio whether it is speech (`detector.ts`); this makes
 * stretches of that. PCM16 mono at the wire rate.
 *
 * While the call's own voice sounds from the speaker, what the microphone picks up of it is
 * speech too, to any detector. The audio helper cancels most of it and what is left is faint,
 * so speech that begins under the call's own voice has to be loud as well, and for longer,
 * before it is taken for the user. A clear voice is; a remnant of the reading is not.
 *
 * Speech that begins in the quiet is handed over with what was voiced before it was taken for
 * speech (`lead`). That never reaches back into audio picked up while the voice sounded, which
 * may hold the reading: speech that begins under it gets the pre-roll alone.
 */
import { level, loudness, type Detector } from "./detector"
import { SAMPLE_RATE } from "./realtime"

const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000

export const VAD = {
  /** A piece is speech from this likelihood, and once speech is under way down to `still`. */
  speech: 0.5,
  still: 0.35,
  /** This much speech, in milliseconds, is taken for the user speaking. Less is a click or a cough. */
  enough: 160,
  /** Quiet longer than this before there was enough of it starts the count again. */
  gap: 200,
  /** Audio kept from before the first sound of speech, so that a soft beginning is not cut off. */
  preroll: 300,
  /**
   * What was voiced in the quiet before the decision is part of what was said: a first word and
   * then a pause. It is kept back over pauses of up to `gap`, and no further than `most` before
   * the decision.
   */
  lead: { gap: 600, most: 2_000 },
  /** Quiet kept after the last. */
  tail: 200,
  /** A stretch is ended at this length whatever goes on: a recognizer takes half a minute at once. */
  longest: 28_000,
  /** From this length it is ended at the first short pause, `breath` long, rather than in the middle of a word later. */
  long: 20_000,
  breath: 250,
  /**
   * Under the call's own voice: speech counts from this share of full scale, or this share of
   * how loud the user has been if that is more, and this much of it `within` this long is
   * taken for the user.
   */
  over: { level: 0.01, share: 0.3, enough: 250, within: 600 },
  /**
   * A sound under the call's own voice that never was speech: it is over after this much `quiet`,
   * and may have been a short word where its loud part is at `least` this long and all of it
   * within `longest`.
   */
  short: { least: 120, quiet: 300, longest: 600 },
}

/** A sound under the call's own voice that was not taken for speech: how long and how loud. */
export interface Rejected {
  /** Milliseconds of it that were voiced, and of those loud enough to count. */
  voiced: number
  loud: number
  /** The mean and the greatest loudness of its voiced pieces, as shares of full scale. */
  level: number
  peak: number
}

export interface VadHandlers {
  /** Speech began this far into the stream, in milliseconds. `own`: while the call's own voice sounded. */
  started(at: number, own: boolean): void
  /**
   * The sound of the stretch under way, as it comes: at its start with what was kept from before
   * it, then piece by piece until it is over, pauses included.
   */
  flow?(pcm: Uint8Array): void
  /** It is over, as judged this far into the stream, and this is its sound. */
  stopped(pcm: Uint8Array, at: number): void
  /** A sound under the call's own voice was not taken for speech, and it is over. */
  rejected?(sound: Rejected): void
  /** It was loud long enough to have been a short word, and this is its sound. */
  short?(pcm: Uint8Array): void
  /** The detector failed; speech is told by loudness from here on. */
  failed?(cause: unknown): void
}

interface Frame {
  pcm: Uint8Array
  /** Where it ends in the stream, in milliseconds. */
  end: number
  /** The call's own voice sounded while it was picked up. */
  own: boolean
}

export class Vad {
  private rest = new Uint8Array(0)
  /** Pieces that are still to be judged, in order. */
  private waiting: { pcm: Uint8Array; own: boolean; end?: boolean; fresh?: boolean }[] = []
  private judging = false
  private position = 0
  /** The latest frames: the pre-roll, or the whole of the speech under way. */
  private frames: Frame[] = []
  private voiced = 0
  /** Where the latest loud pieces of speech end. */
  private loud: number[] = []
  private onset: number | undefined
  /** The speech that may be beginning began under the call's own voice. */
  private own = false
  private lastVoiced = 0
  /** Where the voice that has gone on in the quiet, pauses and all, began. */
  private run: number | undefined
  /** The frames of the quiet just before those in `frames`, and the ones put in front of the stretch. */
  private earlier: Frame[] = []
  private lead: Frame[] = []
  private speaking = false
  /** The sound under the call's own voice that is being followed, to tell of it if it is never speech. */
  private sound:
    | (Omit<Rejected, "level"> & { frames: Frame[]; sum: number; from?: number; to?: number; last: number })
    | undefined
  /** How loud the user's speech has been, and the sum for the stretch under way. */
  private usual: number | undefined
  private heard = { sum: 0, frames: 0 }

  constructor(
    private readonly silence: number,
    private readonly handlers: VadHandlers,
    private detector: Detector = loudness(),
    /** Under the call's own voice, speech counts from this share of full scale. */
    private readonly over = VAD.over.level,
    /** The longest a stretch may be; unlimited for who takes its sound as it comes. */
    private readonly longest = VAD.longest,
  ) {}

  /** A stretch is open, or may be beginning. */
  get open() {
    return this.speaking || this.onset !== undefined
  }

  /** Microphone audio. `own`: the call's own voice is sounding from the speaker. */
  add(pcm: Uint8Array, own = false) {
    const size = this.detector.frame * BYTES_PER_MS
    const all = new Uint8Array(this.rest.length + pcm.length)
    all.set(this.rest)
    all.set(pcm, this.rest.length)
    let at = 0
    for (; at + size <= all.length; at += size) this.waiting.push({ pcm: all.slice(at, at + size), own })
    this.rest = all.slice(at)
    if (!this.judging) this.judge()
  }

  /** The microphone has closed: what is open ends, with what there is of it. */
  end() {
    this.waiting.push({ pcm: new Uint8Array(0), own: false, end: true })
    if (!this.judging) this.judge()
  }

  /** Another microphone: what is open ends, and nothing heard on the one before is kept. */
  restart() {
    this.rest = new Uint8Array(0)
    this.waiting.push({ pcm: new Uint8Array(0), own: false, end: true, fresh: true })
    if (!this.judging) this.judge()
  }

  /** Judges what is waiting, in order: at once, or as the detector answers. */
  private judge() {
    this.judging = true
    for (let next = this.waiting.shift(); next; next = this.waiting.shift()) {
      const { pcm, own } = next
      if (next.end) {
        if (this.speaking) this.stop()
        else this.reset()
        this.run = undefined
        this.earlier = []
        this.sound = undefined
        if (next.fresh) {
          this.frames = []
          this.usual = undefined
        }
        continue
      }
      let likely: number | Promise<number>
      try {
        likely = this.detector.judge(pcm)
      } catch (cause) {
        likely = this.fallBack(cause, pcm)
      }
      if (typeof likely !== "number") {
        void likely.catch((cause: unknown) => this.fallBack(cause, pcm)).then((value) => this.took(pcm, own, value))
        return
      }
      this.take(pcm, own, likely)
    }
    this.judging = false
  }

  private took(pcm: Uint8Array, own: boolean, likely: number) {
    this.take(pcm, own, likely)
    this.judge()
  }

  close() {
    this.waiting = []
    this.detector.close?.()
  }

  private fallBack(cause: unknown, pcm: Uint8Array) {
    this.detector.close?.()
    this.detector = loudness(this.detector.frame)
    this.handlers.failed?.(cause)
    return this.detector.judge(pcm) as number
  }

  private take(pcm: Uint8Array, own: boolean, likely: number) {
    const length = this.detector.frame
    const voiced = likely >= (this.speaking || this.onset !== undefined ? VAD.still : VAD.speech)
    const volume = level(pcm)
    this.position += length
    this.frames.push({ pcm, end: this.position, own })
    if (own) this.run = undefined
    else if (voiced && (this.run === undefined || this.position - length - this.lastVoiced > VAD.lead.gap))
      this.run = this.position - length
    if (voiced) this.lastVoiced = this.position
    if (!this.speaking) this.follow(own, voiced, volume)
    if (this.speaking) {
      this.handlers.flow?.(pcm)
      if (voiced) {
        this.heard.sum += volume
        this.heard.frames++
      }
      const quiet = this.position - this.lastVoiced
      const lasted = this.position - (this.onset ?? 0)
      const long = lasted >= this.longest - (VAD.longest - VAD.long)
      if (quiet >= this.silence || lasted >= this.longest || (long && quiet >= VAD.breath)) this.stop()
      return
    }
    if (voiced) {
      if (this.onset === undefined) {
        this.onset = this.position - length
        this.own = own
      }
      this.voiced += length
      if (this.clear(volume)) this.loud.push(this.position)
      this.heard.sum += volume
      this.heard.frames++
    } else if (this.onset !== undefined && this.position - this.lastVoiced > VAD.gap) this.reset()
    this.loud = this.loud.filter((at) => at > this.position - VAD.over.within)
    if (this.onset !== undefined && this.own) {
      // It is taken from where it became loud: what came before may be the call's own voice.
      const taken = this.loud.length * length >= VAD.over.enough
      this.keep(Math.max(this.onset, (taken ? this.loud[0] : this.position - VAD.over.within) - length))
      if (!taken) return
      this.onset = Math.max(this.onset, this.loud[0] - length)
    } else {
      this.keep(this.onset ?? this.position)
      if (this.onset === undefined || this.voiced < VAD.enough) return
    }
    this.speaking = true
    this.sound = undefined
    this.lead = this.led()
    this.handlers.started(this.onset, this.own)
    this.handlers.flow?.(Buffer.concat([...this.lead, ...this.frames].map((frame) => frame.pcm)))
  }

  /** Loud enough to count as the user under the call's own voice. */
  private clear(volume: number) {
    return volume >= Math.max(this.over, (this.usual ?? 0) * VAD.over.share)
  }

  /** Follows a sound under the call's own voice until it is quiet, and then tells of it. */
  private follow(own: boolean, voiced: boolean, volume: number) {
    const length = this.detector.frame
    const start = this.position - length
    let sound = this.sound
    if (sound) sound.frames.push(this.frames[this.frames.length - 1])
    else {
      // One that began in the quiet needs no more than ever to be speech.
      if (!own || !voiced || (this.onset !== undefined && !this.own)) return
      const frames = this.frames.filter((frame) => frame.end > start - VAD.preroll)
      sound = this.sound = { frames, voiced: 0, loud: 0, sum: 0, peak: 0, last: this.position }
    }
    const clear = voiced && this.clear(volume)
    if (voiced) {
      sound.voiced += length
      sound.sum += volume * length
      sound.peak = Math.max(sound.peak, volume)
    }
    if (clear) {
      sound.loud += length
      sound.from ??= start
      sound.to = this.position
    }
    // Once something of it was loud, what is faint does not keep it going: the reading's remnant is.
    if (clear || (voiced && !sound.loud)) sound.last = this.position
    if (!sound.loud) while (sound.frames[0].end <= this.position - VAD.short.longest - VAD.preroll) sound.frames.shift()
    if (this.position - sound.last < VAD.short.quiet) return
    this.sound = undefined
    const { loud, from = 0, to = 0 } = sound
    this.handlers.rejected?.({ voiced: sound.voiced, loud, level: sound.sum / sound.voiced, peak: sound.peak })
    if (loud < VAD.short.least || to - from > VAD.short.longest) return
    const kept = sound.frames.filter((frame) => frame.end > from - VAD.preroll && frame.end <= to + VAD.tail)
    this.handlers.short?.(Buffer.concat(kept.map((frame) => frame.pcm)))
  }

  /** Drops the audio from before the pre-roll of speech that began at `onset`. */
  private keep(onset: number) {
    const from = onset - VAD.preroll
    while (this.frames.length && this.frames[0].end <= from) {
      const dropped = this.frames.shift()!
      if (dropped.own) this.earlier = []
      else this.earlier.push(dropped)
    }
    const oldest = this.position - VAD.lead.most - VAD.preroll
    while (this.earlier.length && this.earlier[0].end <= oldest) this.earlier.shift()
  }

  /** What goes in front of the stretch that has just been taken for speech. */
  private led() {
    if (this.own || this.run === undefined || this.frames.some((frame) => frame.own)) return []
    const from = Math.max(this.run, this.position - VAD.lead.most) - VAD.preroll
    return this.earlier.filter((frame) => frame.end > from)
  }

  private reset() {
    this.onset = undefined
    this.own = false
    this.voiced = 0
    this.loud = []
    this.heard = { sum: 0, frames: 0 }
  }

  private stop() {
    const kept = [...this.lead, ...this.frames.filter((frame) => frame.end <= this.lastVoiced + VAD.tail)]
    // What began in the quiet is the user's voice, and says how loud that is.
    if (!this.own && this.heard.frames) {
      const mean = this.heard.sum / this.heard.frames
      this.usual = this.usual === undefined ? mean : this.usual * 0.7 + mean * 0.3
    }
    this.speaking = false
    this.frames = []
    this.earlier = []
    this.lead = []
    this.run = undefined
    this.reset()
    this.handlers.stopped(Buffer.concat(kept.map((frame) => frame.pcm)), this.position)
  }
}

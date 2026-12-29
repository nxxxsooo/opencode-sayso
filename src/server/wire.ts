/**
 * Ears and a mouth on one realtime connection to Grok, with its model left out of it.
 *
 * The connection transcribes what the user says, and speaks a text word for word when given
 * one (`force_message`). Its model cannot be switched off: it starts an answer of its own to
 * every stretch of speech it takes in. That answer is told to stop as it starts, which it
 * mostly does not, and is never played. Sound is played only for the response that carries a
 * text this side asked for, told by its ID. The first response after a stretch is taken in is
 * Grok's answer, and a text is not asked for until that has shown up; any other response is
 * taken for the text only once its own words show it to be the text.
 *
 * A text is spoken once, to the end, unless the user speaks over it; then it stops and the
 * rest is not said. When the connection drops, what had arrived goes on playing and a text
 * that had not all arrived is reported lost, for whoever asked to say again on the next one.
 */
import { systemClock, type Clock } from "./clock"
import { SAMPLE_RATE, type GrokEvent } from "./realtime"
import { Rewind } from "./rewind"
import type { Hearing, Mouth, Spoken } from "./speech"
import type { Tape } from "./tape"

export interface WireIO {
  send(message: Record<string, unknown>): void
  /** Speaker audio for the helper, as PCM16 mono. */
  /** Plays audio. False when it did not reach the speaker. */
  play(pcm: Uint8Array): boolean
  /** Drop speaker audio that has not been heard yet. */
  clear(): void
  /** When the audio at this position of the microphone stream, in milliseconds, was received. */
  micTime?(position: number): number | undefined
  /**
   * The microphone as it was sent, and the way to send some of it again. With both, speech
   * that Grok throws away as it starts its own answer is sent again (`rewind.ts`).
   */
  tape?: Tape
  again?(pcm: Uint8Array): void
  log?(entry: Record<string, unknown>): void
  /** The sound of the text being said has all arrived. */
  arrived?(): void
  error(message: string, code?: string): void
  /** The connection is the local engine's (`Mouth.local`). */
  local?: boolean
  /** Its speech detector has a stretch open, or one is being recognised. */
  busy?(): boolean
  cut?(): void
}

/** The loudspeaker, which outlives a connection: what one left playing, the next speaks after. */
export interface Speaker {
  /** When the last sound sent to it will have been heard. */
  playEnd: number
  /** When what it was playing was last cut short. */
  cut?: number
  /** The texts whose sound may still be coming from it, and until when. */
  sounding?: { text: string; end: number }[]
}

export const WIRE = {
  /** Loud sound shorter than this, in milliseconds, is a click and not a word. */
  word: 100,
  /**
   * How long Grok's answer to a stretch of speech is expected after the stretch is taken in.
   * It comes at that moment or up to half a second later; the first response in this time is it.
   */
  answer: 2_000,
  /** How long a text has to start being spoken before it is asked for again, once. */
  start: 5_000,
  /** How long a text that is being spoken may bring nothing new before it is given up on. */
  stall: 15_000,
}

const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000
const UNWANTED_KEPT = 32

/** What is left to compare: Grok gives its words back without some of the marks, quotation marks above all. */
const squash = (text: string) => text.replace(/[\s\p{P}]+/gu, "")

/** Whether `soFar` is how `text` begins. */
function startsAs(text: string, soFar: string) {
  const begun = squash(soFar)
  return begun.length > 0 && squash(text).startsWith(begun)
}

/** A text on its way to the user's ears. */
interface Saying {
  text: string
  /** A local voice for this text alone. */
  voice?: string
  /** Told when its first sound goes to the speaker. */
  began?: () => void
  /** The response taken for it. */
  id?: string
  /** That response's words have shown it to be this text. */
  ours: boolean
  /** Its sound, until then. */
  held: Uint8Array[]
  /** Its words as they have arrived. */
  soFar: string
  /** When its sound starts and ends at the speaker. */
  start?: number
  end?: number
  /** How much of its sound reached the speaker, in milliseconds. */
  ms: number
  /** All of its sound has arrived. */
  complete: boolean
  /** Some of its sound did not reach the speaker. */
  dropped?: boolean
  /** It is not asked for yet: an answer of Grok's own is due first. */
  waiting?: boolean
  asked: number
  settle(spoken: Spoken): void
  cancelStart?: () => void
  cancelStall?: () => void
  cancelHeard?: () => void
}

export class Wire implements Mouth {
  private saying: Saying | undefined
  /** Responses that are not to be heard: Grok's own answers, and what was cut short. */
  private readonly unwanted = new Set<string>()
  /** When Grok took in each stretch of speech whose answer has not shown up yet. */
  private owed: number[] = []
  /**
   * The response last refused as Grok's answer while a text had been asked for, and its words:
   * it may have been the text after all.
   */
  private stray: { id: string; soFar: string } | undefined
  /** A refused response that turned out to carry the text. The text is asked for again when it ends. */
  private again: string | undefined
  private refusedAt = Number.NEGATIVE_INFINITY
  /** The stretch of speech events without an ID belong to. */
  private stretch = "speech"
  private stretches = 0
  private closed = false
  /** Where in the microphone stream the last stretch reported over ends. */
  private coveredTo = 0
  private readonly rewind: Rewind | undefined

  get local() {
    return this.io.local
  }

  constructor(
    private readonly io: WireIO,
    private readonly hearing: Hearing,
    private readonly speaker: Speaker,
    private readonly clock: Clock = systemClock,
  ) {
    const again = io.again?.bind(io)
    if (io.tape && again)
      this.rewind = new Rewind(
        io.tape,
        {
          audio: again,
          due: () => this.due(),
          began: (id, at) => {
            this.hearing.began(id, Math.min(this.clock.now(), at))
            this.stop()
          },
          paused: (id) => this.hearing.paused(id),
          heard: (id, text) => this.hearing.heard(id, text),
          missed: (id) => this.hearing.gone(id),
          log: io.log?.bind(io),
        },
        clock,
      )
  }

  behind(since: number) {
    // The local voice knows speech from noise, so it is asked instead of the loudness.
    if (this.io.busy) return this.io.busy()
    const tape = this.io.tape
    return !!tape?.runs(this.coveredTo).some((run) => run.loud >= WIRE.word && tape.at(run.end)! >= since)
  }

  cut() {
    this.io.cut?.()
  }

  /** Microphone audio has come in: what is owed to Grok a second time may go now. */
  tick() {
    if (!this.closed) this.rewind?.look()
  }

  handle(event: GrokEvent) {
    if (this.closed) return
    const now = this.clock.now()
    switch (event.kind) {
      case "speech-started": {
        // Grok reports speech late; the position in the microphone stream says when it began.
        const heard = event.audioStartMs === undefined ? undefined : this.io.micTime?.(event.audioStartMs)
        this.stretch = event.itemID ?? `speech_${++this.stretches}`
        const stretch = this.rewind ? this.rewind.started(this.stretch, event.audioStartMs) : { id: this.stretch }
        // Speech that is sent to Grok a second time began when the microphone first heard it.
        const at = stretch?.at ?? heard
        if (stretch) this.hearing.began(stretch.id, at === undefined ? undefined : Math.min(now, at))
        this.stop()
        return
      }
      case "speech-stopped": {
        const item = event.itemID ?? this.stretch
        this.coveredTo = Math.max(this.coveredTo, event.audioEndMs ?? this.io.tape?.length ?? 0)
        const id = this.rewind ? this.rewind.stopped(item, event.audioEndMs) : item
        if (id) this.hearing.paused(id)
        return
      }
      case "committed":
        this.owed.push(now)
        this.clock.after(WIRE.answer, () => this.release())
        this.rewind?.committed()
        return
      case "user-partial": {
        const id = this.rewind ? this.rewind.name(event.itemID || this.stretch) : event.itemID || this.stretch
        if (id && event.text.trim()) this.hearing.partial(id, event.text.trim())
        return
      }
      case "user-transcript": {
        const item = event.itemID || this.stretch
        const words = this.rewind ? this.rewind.words(item, event.text.trim()) : { id: item, text: event.text.trim() }
        if (words) this.hearing.heard(words.id, words.text, event.voice)
        return
      }
      case "user-other":
        this.hearing.another?.(event.itemID)
        return
      case "user-phrase":
        this.hearing.phrase?.(event.itemID, event.text, event.voice)
        return
      case "user-unheard":
        this.hearing.gone(event.itemID)
        return
      case "response-created":
        this.created(event.responseID)
        return
      case "assistant-delta":
        this.words(event.responseID, event.text)
        return
      case "audio":
        this.sound(event.responseID, event.audio)
        return
      case "response-done":
        this.done(event.responseID, event.status)
        return
      case "error":
        // A response we stopped may have just ended by itself; that Grok says so is no failure.
        if (now - this.refusedAt < 5_000 && /cancel|no active response/i.test(event.message)) return
        this.io.error(event.message, event.code)
        return
      default:
    }
  }

  say(text: string, voice?: string, began?: () => void): Promise<Spoken> {
    if (this.saying) throw new Error("The mouth says one text at a time")
    if (this.closed) return Promise.resolve({ how: "lost", text: "" })
    return new Promise((resolve) => {
      const saying: Saying = {
        text,
        voice,
        began,
        ours: false,
        held: [],
        soFar: "",
        ms: 0,
        complete: false,
        asked: 0,
        settle: resolve,
      }
      this.saying = saying
      this.ask(saying)
    })
  }

  hush() {
    this.stop()
  }

  /** All the sound that was asked for is here. */
  get complete() {
    return !this.saying || this.saying.complete
  }

  /** The connection is gone. What had arrived of a text plays on; the rest of it will not come. */
  close() {
    if (this.closed) return
    this.closed = true
    this.rewind?.close()
    const saying = this.saying
    if (!saying) return
    saying.cancelStart?.()
    saying.cancelStall?.()
    if (saying.complete) return
    const text = saying.ours ? saying.soFar : ""
    this.settle(saying, { how: "lost", text, ...(saying.end === undefined ? {} : { short: true }) })
  }

  /** The answers of Grok's own that are still due. */
  private due() {
    const now = this.clock.now()
    this.owed = this.owed.filter((at) => now - at < WIRE.answer)
    return this.owed.length
  }

  /** Asks for the text that waited for Grok's answers, once none is due. */
  private release() {
    const saying = this.saying
    if (this.closed || !saying?.waiting || this.due()) return
    saying.waiting = false
    this.ask(saying)
  }

  private ask(saying: Saying) {
    if (this.due()) {
      saying.waiting = true
      return
    }
    saying.asked++
    saying.cancelStart?.()
    saying.cancelStart = this.clock.after(WIRE.start, () => {
      if (this.saying !== saying || saying.ours) return
      if (saying.id) this.refuse(saying.id)
      saying.id = undefined
      saying.held = []
      saying.soFar = ""
      if (saying.asked < 2) return this.ask(saying)
      this.settle(saying, { how: "lost", text: "" })
    })
    // No response.create: the text is the turn.
    this.io.send({
      type: "conversation.item.create",
      item: {
        type: "force_message",
        role: "assistant",
        content: [{ type: "output_text", text: saying.text, ...(saying.voice ? { voice: saying.voice } : {}) }],
      },
    })
  }

  /** Stops a response and makes sure nothing more of it is played. */
  private refuse(id: string) {
    this.unwanted.add(id)
    if (this.unwanted.size > UNWANTED_KEPT) this.unwanted.delete(this.unwanted.values().next().value as string)
    this.refusedAt = this.clock.now()
    this.io.send({ type: "response.cancel", response_id: id })
  }

  private created(id: string) {
    // The first response after a stretch of speech is taken in is Grok's answer to it.
    if (this.due()) {
      this.owed.shift()
      // Only a text that had been asked for by now can have this response.
      const saying = this.saying
      this.stray = saying && saying.asked > 0 && saying.id === undefined ? { id, soFar: "" } : undefined
      this.rewind?.answering(id)
      this.refuse(id)
      return this.release()
    }
    const saying = this.saying
    if (saying && saying.id === undefined && !saying.complete) {
      saying.id = id
      return
    }
    this.refuse(id)
  }

  private words(id: string, text: string) {
    const saying = this.saying
    if (saying?.id === id) {
      saying.soFar += text
      this.alive(saying)
      if (saying.ours || !squash(saying.soFar)) return
      if (!startsAs(saying.text, saying.soFar)) {
        // Somebody else's words: not a sound of it is played, and the text's own response is still to come.
        this.io.log?.({ type: "other-words", id, text: saying.soFar })
        this.refuse(id)
        saying.id = undefined
        saying.held = []
        saying.soFar = ""
        return
      }
      saying.ours = true
      saying.cancelStart?.()
      for (const pcm of saying.held.splice(0)) this.play(saying, pcm)
      return
    }
    if (this.stray?.id !== id) return
    this.stray.soFar += text
    // It was refused as Grok's answer, and speaks the text: the text is asked for again.
    if (saying && saying.id === undefined && startsAs(saying.text, this.stray.soFar)) this.again = id
  }

  private sound(id: string, audio: string) {
    const saying = this.saying
    // Nothing is played that is not the response of a text this side asked for.
    if (!saying || saying.id !== id || this.unwanted.has(id)) return
    const pcm = Buffer.from(audio, "base64")
    if (!pcm.length) return
    if (!saying.ours) {
      saying.held.push(pcm)
      return
    }
    this.play(saying, pcm)
  }

  private play(saying: Saying, pcm: Uint8Array) {
    this.alive(saying)
    if (!this.io.play(pcm)) {
      // It never reached the speaker: whatever else of the text does, the text was not heard.
      saying.dropped = true
      return
    }
    // The helper plays audio in the order it arrives, so each piece starts where the last ends.
    const start = Math.max(this.clock.now(), this.speaker.playEnd)
    if (saying.start === undefined) saying.began?.()
    saying.start ??= start
    saying.end = start + pcm.length / BYTES_PER_MS
    this.speaker.playEnd = saying.end
    saying.ms += pcm.length / BYTES_PER_MS
    const now = this.clock.now()
    const sounding = (this.speaker.sounding ?? []).filter((each) => each.end > now && each.text !== saying.text)
    this.speaker.sounding = [...sounding, { text: saying.text, end: saying.end }]
  }

  private alive(saying: Saying) {
    saying.cancelStall?.()
    saying.cancelStall = this.clock.after(WIRE.stall, () => {
      if (this.saying !== saying || saying.complete) return
      if (saying.id) this.refuse(saying.id)
      this.settle(saying, { how: "lost", text: saying.ours ? saying.soFar : "" })
    })
  }

  private done(id: string, status: string) {
    this.rewind?.answered(id)
    const saying = this.saying
    if (this.again === id) {
      this.again = undefined
      if (saying && saying.id === undefined) this.ask(saying)
    }
    if (!saying || saying.id !== id) return
    if (status === "unread") return this.settle(saying, { how: "unread", text: "" })
    if (!saying.ours) {
      // It ended without a word: not the text.
      saying.id = undefined
      saying.held = []
      return
    }
    // The local voice gave out part way: what it had made is heard to its end.
    const short = status === "broken"
    if (status !== "completed" && !short) {
      // Grok stopped it, as it does when it hears the user before this side is told.
      const now = this.clock.now()
      const sounded = saying.start !== undefined && now > saying.start
      this.unwanted.add(id)
      return this.settle(saying, sounded ? { how: "cut", text: this.heardOf(saying, now) } : { how: "lost", text: "" })
    }
    saying.complete = true
    saying.cancelStall?.()
    this.io.arrived?.()
    // Not a sound of it reached the speaker.
    if (saying.dropped && saying.end === undefined) return this.settle(saying, { how: "lost", text: "" })
    const end = saying.end ?? this.clock.now()
    saying.cancelHeard = this.clock.after(Math.max(0, end - this.clock.now()), () => {
      const cut = this.speaker.cut
      // The speaker may have been silenced since, by a connection that came after this one.
      if (cut !== undefined && cut < end && cut >= (saying.start ?? end))
        return this.settle(saying, { how: "cut", text: this.heardOf(saying, cut) })
      // With a piece of it missing it is still to be said, and nothing was asked.
      if (saying.dropped) return this.settle(saying, { how: "lost", text: "" })
      if (short) return this.settle(saying, { how: "cut", text: saying.soFar, short })
      this.settle(saying, { how: "heard", text: saying.text, ms: saying.ms })
    })
  }

  /**
   * Silences the speaker and ends the text that was being said. Stopped before a sound of it
   * was heard, it was not said at all and is reported lost, for whoever asked to say afterwards.
   */
  private stop() {
    const now = this.clock.now()
    const saying = this.saying
    if (this.speaker.playEnd > now) {
      this.io.clear()
      this.speaker.playEnd = now
      this.speaker.cut = now
    }
    if (!saying) return
    const sounded = saying.start !== undefined && now > saying.start
    // A connection that is gone has nobody left to tell.
    if (saying.id && !this.closed) this.refuse(saying.id)
    this.settle(saying, sounded ? { how: "cut", text: this.heardOf(saying, now) } : { how: "lost", text: "" })
  }

  /** What of the text had reached the user's ears at `now`. */
  private heardOf(saying: Saying, now: number) {
    if (saying.start === undefined || saying.end === undefined || now <= saying.start) return ""
    if (now >= saying.end) return saying.complete ? saying.text : saying.soFar
    const share = (now - saying.start) / (saying.end - saying.start)
    return saying.soFar.slice(0, Math.floor(saying.soFar.length * share))
  }

  private settle(saying: Saying, spoken: Spoken) {
    saying.cancelStart?.()
    saying.cancelStall?.()
    saying.cancelHeard?.()
    if (this.saying === saying) this.saying = undefined
    saying.settle(spoken)
  }
}

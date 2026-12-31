/**
 * Reading an answer aloud with no call on: the speech side alone. Nothing is listened to; the
 * audio helper is given the sound over a link of its own, and the speakers stay ready for a
 * while after a reading, so that the next one starts at once. The next piece is made while the
 * one before is heard; with Grok's voice it is asked for while that one is still arriving.
 */
import { LIMITS } from "./limits"
import { LOCAL, firstSpeaker } from "./local"
import type { CallLog } from "./log"
import { moved, sentenceAt, type Move } from "./position"
import { lasts } from "./prose"
import { SAMPLE_RATE } from "./realtime"
import { startRelay } from "./relay"
import { CutShort, speakWith, type Speaker } from "./speak"
import { stretched } from "./stretch"

/** No more than this much sound is made ahead of what is being heard, in milliseconds. */
const AHEAD = 30_000
/** How long the last of the sound has to leave the speaker after it was due. */
const TAIL = 250
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000
/** How long a service has for the first sound before what is on this computer reads. */
const CLOUD = 8_000
/** So much speech, in milliseconds, is asked for ahead of a service, in no more than MOST pieces. */
const COVER = 8_000
const MOST = 3
/** A piece shorter than this is over before a service has answered for the next, in milliseconds. */
const SHORT = 5_000

export type ReadingState = {
  readID: string
  /** "playing" at its first sound; "standIn" when the system's voice has taken over. */
  state: "playing" | "standIn" | "done" | "stopped" | "failed"
  message?: string
  /** Why Grok's voice is not the one reading, and which one is. */
  code?: "grokDown" | "grokDownSystem"
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** Takes the sound as it is made, before it is asked for, holding no more than AHEAD of it. */
function early(sound: AsyncIterable<Uint8Array>, signal: AbortSignal): AsyncIterable<Uint8Array> {
  const held: Uint8Array[] = []
  let bytes = 0
  let over = false
  let failure: { cause: unknown } | undefined
  let more = Promise.withResolvers<void>()
  let room = Promise.withResolvers<void>()
  signal.addEventListener("abort", () => room.resolve(), { once: true })
  const full = () => bytes > AHEAD * BYTES_PER_MS && !signal.aborted
  const take = async () => {
    try {
      for await (const pcm of sound) {
        held.push(pcm)
        bytes += pcm.length
        more.resolve()
        // oxlint-disable-next-line no-await-in-loop -- until some of it has been taken
        while (full()) await room.promise
        if (signal.aborted) break
      }
    } catch (cause) {
      failure = { cause }
    }
    over = true
    more.resolve()
  }
  void take()
  return (async function* () {
    for (;;) {
      const pcm = held.shift()
      if (pcm) {
        bytes -= pcm.length
        room.resolve()
        room = Promise.withResolvers()
        yield pcm
      } else if (over) break
      else {
        // oxlint-disable-next-line no-await-in-loop -- until there is more of it
        await more.promise
        more = Promise.withResolvers()
      }
    }
    if (failure) throw failure.cause
  })()
}

/** What a reading is asked for with, to ask for it again from another place. */
interface Asked {
  pieces: readonly string[]
  /** The section of each piece; none where it cannot be paused or moved in. */
  sections?: readonly number[]
  key: string
  speakers: () => Speaker[]
  speed: number
  cloud?: Speaker
}

/** A place in a reading: a piece, what of it is still to be said, and how long its section was heard. */
interface Spot {
  at: number
  text: string
  heard: number
}

/** A piece that was sent: where it is, and when its sound plays. */
interface Sent {
  at: number
  text: string
  start: number
  end: number
  done: boolean
}

/** How long a character takes to say, for a piece whose sound is not all here, in milliseconds. */
const PER_CHAR = 150

export class Reader {
  private voices: { key: string; speakers: Speaker[]; alive: AbortController; idle?: Timer } | undefined
  private current:
    | { readID: string; asked: Asked; spot(): Spot; end(state: ReadingState["state"], message?: string): void }
    | undefined
  /** The last reading that was stopped before its end. */
  private kept: (Spot & { readID: string; asked: Asked }) | undefined

  /** `record` makes the log of one reading; without it none is kept. */
  constructor(
    private readonly tell: (state: ReadingState) => void,
    private readonly record?: () => CallLog | undefined,
  ) {}

  /**
   * Starts reading these pieces once the helper has taken the link; a reading under way stops.
   * `key` tells one set of speakers from another: they are made anew when it changes.
   * `cloud` reads before them, at its own pace, and is asked afresh at every reading.
   */
  start(
    pieces: readonly string[],
    key: string,
    speakers: () => Speaker[],
    speed = 1,
    readID: string = crypto.randomUUID(),
    cloud?: Speaker,
    sections?: readonly number[],
    from = 0,
  ) {
    return this.read({ pieces, sections, key, speakers, speed, cloud }, readID, {
      at: from,
      text: pieces[from]!,
      heard: 0,
    })
  }

  /**
   * Goes on with the reading named, or moves to another of its sections, under the name
   * `next`; "toggle" stops one that is being read. `ended` where there is nothing further, and
   * nothing where it is neither being read nor kept.
   */
  control(readID: string, move: Move, next: string, how: Pick<Asked, "key" | "speakers" | "speed" | "cloud">) {
    const live = this.current?.readID === readID ? this.current : undefined
    const kept = this.kept?.readID === readID ? this.kept : undefined
    const asked = live?.asked ?? kept?.asked
    if (!asked?.sections) return
    const spot = live?.spot() ?? kept!
    if (move === "toggle" && live) {
      this.stop()
      return { ended: true as const }
    }
    const at = move === "toggle" ? spot.at : moved(asked.sections, spot.at, spot.heard, move)
    this.stop()
    this.kept = undefined
    if (at === undefined) return { ended: true as const }
    const where = move === "toggle" ? spot : { at, text: asked.pieces[at]!, heard: 0 }
    return this.read({ ...asked, ...how }, next, where)
  }

  private read(asked: Asked, readID: string, from: Spot) {
    const { pieces, sections, key, speakers, speed, cloud } = asked
    this.stop()
    if (this.voices && this.voices.key !== key) this.unload()
    this.voices ??= { key, speakers: speakers(), alive: new AbortController() }
    const voices = this.voices
    clearTimeout(voices.idle)
    const stop = new AbortController()
    const sent: Sent[] = []
    /** Where it stands now. */
    const spot = (): Spot => {
      const now = Date.now()
      let found = sent.find((each) => !each.done || now < each.end)
      const last = sent.at(-1)
      // All that was sent has been heard: it stands at the piece after.
      if (!found && last && pieces[last.at + 1] !== undefined)
        found = { at: last.at + 1, text: pieces[last.at + 1]!, start: now, end: now, done: false }
      found ??= last ?? { at: from.at, text: from.text, start: now, end: now, done: false }
      const section = sections?.[found.at]
      const begun = sent.find((each) => sections?.[each.at] === section)
      const heard = (begun ? Math.max(0, now - begun.start) : 0) + (section === sections?.[from.at] ? from.heard : 0)
      const length = Math.max(found.end - found.start, found.done ? 0 : found.text.length * PER_CHAR)
      const share = length ? Math.min(1, Math.max(0, now - found.start) / length) : 0
      const at = sentenceAt(found.text, Math.floor(found.text.length * share))
      return { at: found.at, text: found.text.slice(at).trim(), heard }
    }
    const log = this.record?.()
    log?.write({ type: "reading", readID, pieces: pieces.length - from.at })
    let open = false
    const relay = startRelay({
      audio: () => {},
      open: () => {
        open = true
        void run()
      },
      closed: (reason) => end(open ? "stopped" : "failed", reason),
    })
    const end = (state: ReadingState["state"], message?: string) => {
      if (this.current?.readID !== readID) return
      if (state === "stopped" && sections) this.kept = { ...spot(), readID, asked }
      this.current = undefined
      stop.abort()
      if (state !== "done") relay.clear()
      relay.close()
      voices.idle = setTimeout(() => this.unload(), this.kept ? LIMITS.readPaused : LIMITS.readIdle)
      voices.idle.unref?.()
      log?.write({ type: "end", state, message })
      this.tell({ readID, state, ...(message ? { message } : {}) })
    }
    /** When the last sound sent will have been heard. */
    let playEnd = 0
    let stoodIn = false
    const until = async (time: number) => {
      while (!stop.signal.aborted && Date.now() < time) {
        // oxlint-disable-next-line no-await-in-loop
        await Bun.sleep(Math.min(200, time - Date.now()))
      }
    }
    /** When the reading could first have sounded. */
    let began = 0
    /** Plays one piece; false when the reading was stopped. `started` is told of its first sound. */
    const play = async (sound: AsyncIterable<Uint8Array>, at: number, text: string, started?: () => void) => {
      let mark: Sent | undefined
      log?.write({ type: "read", kind: "reading", text })
      /** How long nothing sounded before it, and how much sound of it there was. */
      let silence: number | undefined
      let length = 0
      try {
        for await (const pcm of sound) {
          if (stop.signal.aborted) return false
          relay.send(pcm)
          if (!playEnd) this.tell({ readID, state: "playing" })
          if (silence === undefined) {
            silence = Math.max(0, Date.now() - (playEnd || began))
            started?.()
          }
          length += pcm.length / BYTES_PER_MS
          if (!mark) sent.push((mark = { at, text, start: Math.max(Date.now(), playEnd), end: 0, done: false }))
          playEnd = Math.max(Date.now(), playEnd) + pcm.length / BYTES_PER_MS
          mark.end = playEnd
          await until(playEnd - AHEAD)
        }
        if (mark) mark.done = true
        return !stop.signal.aborted
      } finally {
        log?.write({ type: "read-end", silence, sound: Math.round(length) })
      }
    }
    const toSay = (at: number) => (at === from.at ? from.text : pieces[at]!)
    const run = async () => {
      const signal = AbortSignal.any([stop.signal, voices.alive.signal])
      began = Date.now()
      try {
        let unread = from.at
        if (cloud) {
          /** Gives up what was asked for ahead, when the cloud reads no further. */
          const drop = new AbortController()
          const within = AbortSignal.any([signal, drop.signal])
          const ask = (text: string) =>
            speakWith([cloud], text, { signal: within, call: within, budget: CLOUD, took: () => {} })
          /** The pieces after the one being played that have been asked for. */
          const coming: AsyncIterable<Uint8Array>[] = []
          for (; unread < pieces.length; unread++) {
            const sound = coming.shift() ?? ask(toSay(unread))
            // It takes more than one text at a time, so what follows is asked for as this one
            // sounds: more than one piece where they are short, or they would be over too soon.
            const ahead = () => {
              const following = pieces.slice(unread + 1)
              let time = following.slice(0, coming.length).reduce((sum, text) => sum + lasts(text), 0)
              while (coming.length < Math.min(MOST, following.length) && time < COVER) {
                const text = following[coming.length]!
                time += lasts(text)
                coming.push(early(ask(text), within))
              }
            }
            try {
              const playing = play(sound, unread, toSay(unread), ahead)
              // A short one would be over before what is asked for at its first sound has come.
              if (lasts(toSay(unread)) < SHORT) ahead()
              // oxlint-disable-next-line no-await-in-loop -- one piece after another
              if (!(await playing)) return
            } catch (cause) {
              if (signal.aborted) return
              log?.write({ type: "error", message: reasonOf(cause) })
              drop.abort()
              if (!voices.speakers.length) throw cause
              // What had sounded is not read again.
              if (cause instanceof CutShort) unread++
              break
            }
          }
        }
        if (unread < pieces.length) {
          await firstSpeaker(voices.speakers, signal)
          if (cloud)
            this.tell({ readID, state: "standIn", code: voices.speakers[0].system ? "grokDownSystem" : "grokDown" })
        }
        for (; unread < pieces.length; unread++) {
          const said = toSay(unread)
          try {
            const sound = speakWith(voices.speakers, said, {
              signal,
              call: voices.alive.signal,
              reserve: LOCAL.reserve,
              took: () => {
                if (stoodIn) return
                stoodIn = true
                this.tell({ readID, state: "standIn" })
              },
            })
            // oxlint-disable-next-line no-await-in-loop -- one piece after another
            if (!(await play(stretched(sound, speed), unread, said))) return
          } catch (cause) {
            // What had sounded is not read again; the next piece is, by whoever is next.
            if (!(cause instanceof CutShort)) throw cause
            log?.write({ type: "error", message: cause.message })
          }
          if (signal.aborted) return
        }
        await until(playEnd + TAIL)
        end("done")
      } catch (cause) {
        if (!signal.aborted) end("failed", reasonOf(cause))
      }
    }
    this.current = { readID, asked, spot, end }
    return { readID, url: relay.url, token: relay.token }
  }

  stop() {
    this.current?.end("stopped")
  }

  /** Lets go of what was read with last, and of the model it may have loaded. */
  unload() {
    const voices = this.voices
    if (!voices) return
    this.voices = undefined
    clearTimeout(voices.idle)
    voices.alive.abort()
    for (const speaker of voices.speakers) speaker.close()
  }

  close() {
    this.stop()
    this.unload()
  }
}

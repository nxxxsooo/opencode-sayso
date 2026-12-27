/**
 * Reading an answer aloud with no call on: the speech side alone. Nothing is listened to; the
 * audio helper is given the sound over a link of its own, and the speakers stay ready for a
 * while after a reading, so that the next one starts at once.
 */
import { LIMITS } from "./limits"
import { LOCAL, firstSpeaker } from "./local"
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

export type ReadingState = {
  readID: string
  /** "playing" at its first sound; "standIn" when the system's voice has taken over. */
  state: "playing" | "standIn" | "done" | "stopped" | "failed"
  message?: string
  /** Why Grok's voice is not the one reading, and which one is. */
  code?: "grokDown" | "grokDownSystem"
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

export class Reader {
  private voices: { key: string; speakers: Speaker[]; alive: AbortController; idle?: Timer } | undefined
  private current: { readID: string; end(state: ReadingState["state"], message?: string): void } | undefined

  constructor(private readonly tell: (state: ReadingState) => void) {}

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
  ) {
    this.stop()
    if (this.voices && this.voices.key !== key) this.unload()
    this.voices ??= { key, speakers: speakers(), alive: new AbortController() }
    const voices = this.voices
    clearTimeout(voices.idle)
    const stop = new AbortController()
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
      this.current = undefined
      stop.abort()
      if (state !== "done") relay.clear()
      relay.close()
      voices.idle = setTimeout(() => this.unload(), LIMITS.readIdle)
      voices.idle.unref?.()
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
    /** Plays one piece; false when the reading was stopped. */
    const play = async (sound: AsyncIterable<Uint8Array>) => {
      for await (const pcm of sound) {
        if (stop.signal.aborted) return false
        relay.send(pcm)
        if (!playEnd) this.tell({ readID, state: "playing" })
        playEnd = Math.max(Date.now(), playEnd) + pcm.length / BYTES_PER_MS
        await until(playEnd - AHEAD)
      }
      return !stop.signal.aborted
    }
    const run = async () => {
      const signal = AbortSignal.any([stop.signal, voices.alive.signal])
      try {
        let from = 0
        if (cloud)
          for (; from < pieces.length; from++) {
            try {
              const sound = speakWith([cloud], pieces[from], { signal, call: signal, budget: CLOUD, took: () => {} })
              // oxlint-disable-next-line no-await-in-loop -- one piece after another
              if (!(await play(sound))) return
            } catch (cause) {
              if (signal.aborted) return
              if (!voices.speakers.length) throw cause
              // What had sounded is not read again.
              if (cause instanceof CutShort) from++
              break
            }
          }
        if (from < pieces.length) {
          await firstSpeaker(voices.speakers, signal)
          if (cloud)
            this.tell({ readID, state: "standIn", code: voices.speakers[0].system ? "grokDownSystem" : "grokDown" })
        }
        for (const text of pieces.slice(from)) {
          try {
            const sound = speakWith(voices.speakers, text, {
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
            if (!(await play(stretched(sound, speed)))) return
          } catch (cause) {
            // What had sounded is not read again; the next piece is, by whoever is next.
            if (!(cause instanceof CutShort)) throw cause
          }
          if (signal.aborted) return
        }
        await until(playEnd + TAIL)
        end("done")
      } catch (cause) {
        if (!signal.aborted) end("failed", reasonOf(cause))
      }
    }
    this.current = { readID, end }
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

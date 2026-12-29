/**
 * Sends Grok the user's speech and nothing else. Grok bills a connection on which it detects the
 * turns itself for as long as it is open, silence included, and one on which the turns are ended
 * for it by the audio it is sent. So the speech is told here, by the detector of the local engine
 * (`vad.ts`): what was kept from just before it and then the speech as it comes are sent on, and
 * when it has been quiet long enough the turn is committed. Outside this the connection sees what
 * one that detects turns would report: a stretch begun and over, then its words, and whose voice
 * they are in when only the user's own is taken.
 */
import type { Detector } from "./detector"
import type { Judgement } from "./ears"
import { inTime, LOCAL } from "./local"
import type { GrokEvent, Upstream } from "./realtime"
import { Vad } from "./vad"

export const GATE = {
  /**
   * Added to the configured silence: how much longer than that Grok was measured to wait before
   * it ended a turn, so that turns still end when they did.
   */
  judged: 300,
  /**
   * The most sent in one message, in bytes: 100 ms. The audio kept from before a stretch comes as one
   * piece, and a gateway may close the connection over a message of more than 32 KB.
   */
  piece: 4_800,
}

export function gated(
  up: Upstream,
  input: {
    detector: Detector
    /** The configured quiet after which speech is over, in milliseconds. */
    silence: number
    /** Under the call's own voice, speech counts from this share of full scale. */
    over: number
    /** Whose voice a stretch is in, when only the user's own is taken (`ears.ts`). */
    judge?(pcm: Uint8Array): Promise<Judgement | undefined>
    log?(entry: Record<string, unknown>): void
  },
): Upstream {
  let closed = false
  let listener: ((event: GrokEvent) => void) | undefined
  let stretches = 0
  // A message may still hold stretches of the connection before this one.
  const name = crypto.randomUUID().slice(0, 8)
  let current = ""
  let open = false
  /** Stretches committed whose item Grok has yet to name, and the names it gave. */
  const committed: string[] = []
  const names = new Map<string, string>()
  /** Whose voice each stretch is in, until its words have gone through. */
  const voices = new Map<string, Promise<Judgement | undefined>>()
  /** Words are handed on in the order they came. */
  let order: Promise<void> = Promise.resolve()

  const judge = async (itemID: string, whose: Promise<Judgement | undefined>) => {
    voices.set(itemID, whose)
    const voice = await whose
    if (voice) input.log?.({ type: "voice", itemID, ...voice })
    // Nobody waits for the words of someone else; once they have gone through, it is too late.
    if (!closed && voice?.other && voices.has(itemID)) listener?.({ kind: "user-other", itemID })
  }

  const vad = new Vad(
    input.silence + GATE.judged,
    {
      started: (at) => {
        current = `turn_${name}_${++stretches}`
        open = true
        listener?.({ kind: "speech-started", itemID: current, audioStartMs: at })
      },
      flow: (pcm) => {
        for (let at = 0; at < pcm.length; at += GATE.piece) up.audio(pcm.subarray(at, at + GATE.piece))
      },
      stopped: (pcm, at) => {
        open = false
        committed.push(current)
        input.log?.({ type: "commit", itemID: current })
        up.send({ type: "input_audio_buffer.commit" })
        listener?.({ kind: "speech-stopped", itemID: current, audioEndMs: at })
        const whose = input.judge?.(pcm).catch(() => undefined)
        if (whose) void judge(current, whose)
      },
      failed: (cause) => input.log?.({ type: "error", message: `The speech detector failed: ${String(cause)}` }),
    },
    input.detector,
    input.over,
    Number.POSITIVE_INFINITY,
  )

  /** Grok names a stretch when it takes it in; words that come before that are of the open one. */
  const named = (itemID: string) => {
    if (!names.has(itemID) && open) names.set(itemID, current)
    return names.get(itemID) ?? itemID
  }

  const end = () => {
    if (closed) return
    closed = true
    vad.close()
  }

  return {
    ...up,
    gated: true,
    audio(pcm, own) {
      if (!closed) vad.add(pcm, own)
    },
    busy: () => vad.open,
    switched: () => vad.restart(),
    cut() {
      setTimeout(() => {
        if (!closed) vad.end()
      }, LOCAL.cut)
    },
    close() {
      end()
      up.close()
    },
    listen(handlers) {
      listener = handlers.event
      up.listen({
        closed: (reason) => {
          end()
          handlers.closed(reason)
        },
        event: (event) => {
          if (event.kind === "committed") {
            const id = committed.shift()
            if (id && event.itemID) names.set(event.itemID, id)
            return
          }
          if (event.kind === "user-partial") return handlers.event({ ...event, itemID: named(event.itemID) })
          if (event.kind === "user-transcript") {
            const itemID = named(event.itemID)
            const whose = voices.get(itemID)
            if (!whose) return handlers.event({ ...event, itemID })
            const before = order
            const pass = async () => {
              await before
              const voice = await inTime(whose, LOCAL.voice)
              voices.delete(itemID)
              if (!closed) handlers.event({ ...event, itemID, ...(voice ? { voice } : {}) })
            }
            order = pass()
            return
          }
          handlers.event(event)
        },
      })
    },
  }
}

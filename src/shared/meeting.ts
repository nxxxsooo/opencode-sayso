/** Meeting mode as the server and the interface both know it. */
import { z } from "zod"

export const Cue = z.object({
  id: z.string(),
  kind: z.enum(["warn", "ask", "say"]),
  /** The kind in the language of the cue, with its punctuation. */
  label: z.string(),
  text: z.string(),
  /** Milliseconds since the meeting began. */
  at: z.number(),
  /** The user had started to answer before it came. */
  late: z.boolean().optional(),
})
export type Cue = z.infer<typeof Cue>

/** What is written into the conversation, in the interface's own words where they suit the meeting's. */
export const MeetingWords = z.object({
  me: z.string(),
  them: z.string(),
  /** These three begin a cue's line, with their own punctuation. */
  warn: z.string(),
  ask: z.string(),
  say: z.string(),
  /** Begins what the model reads of a cue row. */
  cue: z.string(),
  /** The visible message that asks for the minutes. */
  minutes: z.string(),
})
export type MeetingWords = z.infer<typeof MeetingWords>

/**
 * "recording": Hex is no longer recording this meeting. "noThem": nothing of the other side is
 * heard. "model": the model failed twice running. "modelChanged": the conversation is on another
 * model than the meeting's. "gone": the conversation was deleted. "quiet": nobody has spoken for
 * a long while. All but "noThem" stop cues.
 */
export const MeetingProblem = z.enum(["recording", "noThem", "model", "modelChanged", "gone", "quiet", "tools"])
export type MeetingProblem = z.infer<typeof MeetingProblem>

export const MeetingState = z.object({
  sessionID: z.string(),
  /** The conversation's project, which what the window asks of it is sent to. */
  directory: z.string(),
  title: z.string(),
  /**
   * "unfinished": it did not end properly and waits for the user. "stopping": the recording is
   * finishing. "writing": the minutes are being written, which is the one turn with the tools off.
   */
  phase: z.enum(["starting", "listening", "unfinished", "stopping", "writing", "done"]),
  /** When the listening began. */
  startedAt: z.number(),
  /** The name of the model the words go to. */
  model: z.string().optional(),
  thinking: z.boolean(),
  problem: MeetingProblem.optional(),
  detail: z.string().optional(),
  cue: Cue.optional(),
})
export type MeetingState = z.infer<typeof MeetingState>

/** Why a meeting cannot start. */
export const MeetingRefusal = z.enum(["call", "meeting", "hexMissing", "hexOff", "hexBusy", "model", "failed"])
export type MeetingRefusal = z.infer<typeof MeetingRefusal>

/** The conversation's model, and the address what is said goes to where it is not its provider's own. */
export const MeetingModel = z.object({
  name: z.string(),
  provider: z.string(),
  host: z.string().optional(),
})
export type MeetingModel = z.infer<typeof MeetingModel>

export const MeetingSheet = z.object({
  title: z.string(),
  model: MeetingModel.optional(),
  refusal: MeetingRefusal.optional(),
  detail: z.string().optional(),
})
export type MeetingSheet = z.infer<typeof MeetingSheet>

/** What Hex is doing, for a window that offers to sit in. */
export const HexMeeting = z.object({
  /** Hex is there, runs and has Meetings on. */
  available: z.boolean(),
  /** A meeting it records that nothing here listens to yet. */
  recording: z.object({ id: z.string(), title: z.string() }).optional(),
  /** A call is on, in whichever window: only that call can go over to the meeting. */
  calling: z.boolean().optional(),
})
export type HexMeeting = z.infer<typeof HexMeeting>

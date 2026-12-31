/**
 * What the call logic says, in English. The terminal uses these as they are; the desktop app
 * looks the same keys up in `gui/locales/<language>.json`, whose English file repeats them.
 */
export const MESSAGES = {
  connecting: "Connecting to Grok…",
  connectingLocal: "Starting the local voice…",
  connectedDirect:
    'Connected. What you say goes to the session on screen. Say "hang up" or run /voice to end the call.',
  connectedDirectShortcut:
    'Connected. What you say goes to the session on screen. Say "hang up", press {{shortcut}}, or run /voice to end the call.',
  unsentWithdrawn: "Withdrawn, not sent: “{{text}}”",
  unsentNoSession: "Not sent, because no session was opened: “{{text}}”",
  unsentRemote: "Not sent, because the session on screen is on another server: “{{text}}”",
  unsentFailed: "Not sent ({{detail}}): “{{text}}”",
  unsentPermission: "Not sent: a permission request was waiting for “allow once” or “reject”. You said: “{{text}}”",
  unsentScreen: "Not sent: the permission request is decided on screen. You said: “{{text}}”",
  unsentVoice: "Left out, not your voice: “{{text}}”",
  unsentUnheard: "A bit of what you just said was not heard. Please say it again.",
  readUnavailable: "Reading aloud is not available right now. The answer is on screen.",
  askUnread: "Reading aloud is not available right now. Please decide the permission request on screen.",
  hearingUnavailable: "Your words could not be taken down and are lost. Please say them again in a moment.",
  startUnavailable:
    "The voice call cannot start right now because the voice service is not available. Check the network connection and try again later.",
  previewInCall: "This call cannot play that voice. Listen to it after the call.",
  inMeeting: "Not read aloud during a meeting: Hex would hear it as them.",
  readInstead: "That voice is not available right now, so the system voice reads instead.",
  grokDown: "Grok cannot be reached, so the local voice reads instead.",
  grokDownSystem: "Grok cannot be reached, so the system voice reads instead.",
  startNoQuota:
    "The voice call cannot start: Grok's quota is used up, and the local voice service is not available either. Try again later.",
  startNoQuotaUntil:
    "The voice call cannot start: Grok's quota is used up until {{time}}, and the local voice service is not available either.",
  failureNoQuota:
    "The call ended: Grok's quota is used up, and the local voice service is not available either. Try again later.",
  failureNoQuotaUntil:
    "The call ended: Grok's quota is used up until {{time}}, and the local voice service is not available either.",
  hearingInstead: "Another speech recognition service has stepped in to take down your words.",
  startNoGrok:
    "The voice call cannot start: Grok cannot be reached at the moment, and the local voice service is not available either. Try again later.",
  failureNoGrok:
    "The call ended: Grok cannot be reached at the moment, and the local voice service is not available either. Try again later.",
  "lack.noRecognizer": "No recognizer is switched on: choose one under Recognition.",
  "lack.hexMissing": "Hex is not installed: install Hex, or add another recognizer under Recognition.",
  "lack.hexPath": "There is no Hex at the program path set: correct it under Recognition.",
  "lack.hexFailed": "Hex cannot take speech down: open Hex and pick an installed model.",
  "lack.server": "The recognition server cannot be used: check it under Recognition.",
  "lack.grokHears": "The Grok recognizer cannot be used: connect xAI, or choose another under Recognition.",
  "lack.noVoice": "No voice can read aloud: add one under Speech, or allow the system voice there.",
  startLacking: "The voice call cannot start. {{why}}",
  startLackingKeyless:
    "The voice call cannot start. Grok has nothing connected, and the local engine cannot listen. {{why}}",
  localQuota: "Grok's quota is used up, so this call uses the local voice.",
  localUnreachable: "Grok cannot be reached at the moment, so this call uses the local voice.",
  localKeyless: "Grok has no key, so this call uses the local voice.",
  takenOver: "This call replaced the one in another window.",
  microphoneAsking: "macOS is asking whether {{app}} may use the microphone. Allow it to start the call.",
  microphoneDenied:
    "Microphone access is turned off for {{app}}. Allow it in System Settings › Privacy & Security › Microphone, then call again.",
  thisApp: "this app",
  noInput:
    "No sound is arriving from {{device}}. Check that it is switched on and not muted, or choose another microphone in your system's sound settings.",
  theMicrophone: "the microphone",
  failed: "The call failed",
  closed: "Call closed",
  helperStopped: "Audio stopped unexpectedly: {{detail}}",
  helperMismatch:
    'The audio helper is from another version of Say So. In a checkout, run "bun run build:native"; otherwise install Say So again. Then restart OpenCode and call again.',
  linkClosed: "The audio link to OpenCode closed",
  lostServer: "Lost contact with the OpenCode server, so the call was ended. Start it again once the server is back.",
  ended: "Call ended.",
  endedAfter: "Call ended after {{duration}}.",
  endedReason: "Call ended ({{reason}}).",
  endedReasonAfter: "Call ended ({{reason}}) after {{duration}}.",
  underMinute: "under a minute",
  minutes: "{{minutes}} min",
  reasonMoved: "moved to another window",
  reasonAbandoned: "the window that started the call closed",
  reasonReloaded: "the plugin reloaded",
  reasonVoice: "ended by voice",
  reasonEvents: "lost the OpenCode event stream: {{detail}}",
  failureDropped: "The connection to Grok dropped: {{detail}}",
  reconnecting: "The connection to Grok dropped: {{detail}}. Reconnecting…",
  reconnected: "Reconnected. Go on; you may have to repeat what you said last.",
  failureHelperLost: "The audio helper disconnected",
  failureHelperMissing: "The audio helper did not connect",
  // The desktop app's own words: where a call can be made, its commands and its voice picker.
  name: "Say So",
  needSession: "Open a session to start a voice call.",
  remoteSession:
    "Voice calls work only in sessions on this computer's own OpenCode server, because the microphone, the speaker and the audio link are here. This session runs on {{server}}.",
  serverPart: "The {{app}} plugin did not answer on this computer's OpenCode server: {{detail}}",
  notSignedIn:
    "{{app}} has nothing to reach Grok with. Under Settings → {{app}}, set up a SuperGrok sign-in, an xAI API key or your own gateway, then call again.",
  helperMissing: "The audio helper cannot be started: {{detail}}",
  commandToggle: "Voice call: start or end ({{app}})",
  commandStop: "Voice call: end",
  commandMute: "Voice call: mute or unmute (hold to talk)",
  commandTalk: "Voice call: talk (space bar, push to talk)",
  commandPanel: "Voice call: show transcript",
  commandVoice: "Voice call: choose voice",
  settingsNotApplied: "Not applied to this call.",
  replayFailed: "This answer can no longer be read again.",
  answerChanged: "This answer has changed or is gone. Choose again from its menu.",
  nothingToRead: "There is nothing in it to read aloud.",
  notCopied:
    "The clipboard has no text from an answer of this session. Selecting or quoting text does not copy it: copy it first, then try again.",
  commandSend: "Voice call: send what I said now",
  commandDiscard: "Voice call: discard what I said",
  panelTitle: "Voice transcript",
  voiceTitle: "Voice for Grok",
  voiceBody: "A running call starts again with the new voice.",
  voiceUnknown: "Grok has no voice called “{{voice}}”. Choose one of: {{voices}}.",
} as const

export type MessageKey = keyof typeof MESSAGES

/** How the server names the ways a call ends; see `code` on its `state` event. */
export const END_CODES: Record<string, MessageKey> = {
  moved: "reasonMoved",
  abandoned: "reasonAbandoned",
  reloaded: "reasonReloaded",
  voice: "reasonVoice",
  events: "reasonEvents",
  dropped: "failureDropped",
  noGrok: "failureNoGrok",
  noQuota: "failureNoQuota",
  noQuotaUntil: "failureNoQuotaUntil",
  "helper-lost": "failureHelperLost",
  "helper-missing": "failureHelperMissing",
}

export type Variables = Record<string, string | number>

/** Puts `variables` into the `{{name}}` places of a message. */
export function fill(message: string, variables: Variables = {}) {
  return message.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(variables[name] ?? ""))
}

export const english = (key: MessageKey, variables?: Variables) =>
  fill(MESSAGES[key], { app: MESSAGES.name, ...variables })

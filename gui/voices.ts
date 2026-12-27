/**
 * Grok's built-in voices, shared by the desktop and terminal pickers, with the tone of each in
 * English. Any other voice ID Grok knows can still be typed by hand.
 */
export const TONES = {
  claudia: "Cool & airy",
  carina: "Soft & soothing",
  zagan: "Powerful & dramatic",
  helix: "Bold & dynamic",
  orion: "Rich & cinematic",
  luna: "Gentle & patient",
  iris: "Friendly & upbeat",
  altair: "Elegant & refined",
  zenith: "Sharp & driven",
  perseus: "Strong & trustworthy",
  helios: "Upbeat & versatile",
  lux: "Calm & wise",
  kepler: "Inventive & charismatic",
  rigel: "Precise & calm",
  cosmo: "Bright & curious",
  celeste: "Compassionate & reassuring",
  ursa: "Warm & steadfast",
  sirius: "Clever & playful",
  lumen: "Warm & articulate",
  castor: "Charismatic & easygoing",
  naksh: "Thoughtful & wise",
  atlas: "Confident & commanding",
  aurora: "Serene & radiant",
  liora: "Calm & luminous",
  ara: "Warm & friendly",
  eve: "Energetic & upbeat",
  leo: "Authoritative & strong",
  rex: "Confident & clear",
  sal: "Smooth & balanced",
} as const

export type Voice = keyof typeof TONES

export const VOICES = Object.keys(TONES) as Voice[]

export const voiceName = (voice: string) => voice.charAt(0).toUpperCase() + voice.slice(1)

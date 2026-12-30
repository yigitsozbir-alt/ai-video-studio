/** What was measured in a source, before anybody looks at it. All times are seconds in the source. */

export const ANALYSIS_VERSION = 1;

/** Sizes of Whisper, the best first. */
export const TRANSCRIBERS = ['turbo', 'small', 'base'] as const;
export type Transcriber = (typeof TRANSCRIBERS)[number];

export interface Analysis {
  version: typeof ANALYSIS_VERSION;
  picture: PictureMeasures | null;
  sound: SoundMeasures | null;
  /** Only looked for in sound files. */
  music: MusicMeasures | null;
}

/** Samples of the picture, `step` seconds apart. Lengths and speeds are percent of the picture width. */
export interface PictureMeasures {
  step: number;
  /** Where one shot ends and the next one starts, when the source is already edited. */
  cuts: number[];
  /** Brightness (0 to 255) of the darkest, the middle and the brightest parts. */
  dark: number[];
  middle: number[];
  bright: number[];
  /** Average colour as the difference from grey: blue (u) and red (v). */
  u: number[];
  v: number[];
  /** Speed of what moves in front of the camera, per second. */
  action: number[];
  /** Speed of the camera, per second. Positive x turns right, positive y turns up. */
  panX: number[];
  panY: number[];
  /** Growth of the picture in percent per second. */
  zoom: number[];
  /** Trembling of the camera around its path. */
  shake: number[];
  /** 0 to 100. */
  sharpness: number[];
}

/** Samples of the sound, `step` seconds apart. */
export interface SoundMeasures {
  step: number;
  /** Loudness in dB, 0 is the loudest possible. */
  level: number[];
  /** Loudness of the quietest parts, which is what silence sounds like here. */
  floor: number;
  /** Sudden loud moments, the strongest first. */
  peaks: Array<{ at: number; rise: number }>;
}

/** A guess of what makes a sound, such as "Applause" or "Engine". */
export interface SoundEvent {
  name: string;
  start: number;
  end: number;
  /** 0 to 1. */
  certainty: number;
}

export interface MusicMeasures {
  /** Beats per minute. */
  tempo: number;
  /** 0 to 1: how sure it is that there is a steady beat at all. */
  confidence: number;
  beats: number[];
  /** Index of the first beat of a bar, among the first four beats. */
  firstDownbeat: number;
  /** 4 when it is left out. */
  beatsPerBar?: number;
  /** Parts of similar energy. `energy` is 0 to 1 within the track. */
  sections: Array<{ start: number; end: number; energy: number }>;
}

export interface SpokenWord {
  text: string;
  start: number;
  end: number;
}

/** A sentence, or a part of one that is followed by a pause. */
export interface SpokenLine {
  start: number;
  end: number;
  words: SpokenWord[];
  /** 0 to 1: how far two different recognisers agree about what was said. */
  certainty: number;
}

/** What can be heard in a source. */
export interface Listening {
  version: typeof ANALYSIS_VERSION;
  events: SoundEvent[];
  model: Transcriber;
  /** ISO 639 code of what is spoken most. */
  language: string | null;
  lines: SpokenLine[];
}

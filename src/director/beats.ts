import type { MusicMeasures } from '../core/analysis.ts';

/** Below this there is probably no steady beat, and cutting to it would look random. */
export const STEADY = 0.4;

/** The beats of a piece of music on the timeline of the film, in seconds. */
export interface BeatGrid {
  /** Id of the music in the plan. */
  id: string;
  /** Beats from the start of the music on. */
  times: number[];
  /** Index of the first beat of a bar, counted in `times`. */
  downbeat: number;
  beatsPerBar: number;
  tempo: number;
}

/** Null when the music has no beat that can be relied on. */
export function gridOf(id: string, music: MusicMeasures | null | undefined, start: number, from: number, speed: number): BeatGrid | null {
  if (!music || music.confidence < STEADY || music.beats.length < 4) return null;
  // A beat that falls on the very first moment is part of the piece.
  const first = music.beats.findIndex((beat) => beat >= from - 0.05);
  if (first === -1) return null;
  const times = music.beats.slice(first).map((beat) => start + (beat - from) / speed);
  const { beatsPerBar = 4 } = music;
  return { id, times, downbeat: modulo(music.firstDownbeat - first, beatsPerBar), beatsPerBar, tempo: music.tempo * speed };
}

/** Second at which a beat falls. Fractions lie between two beats, and the last beats go on at the same pace. */
export function timeOfBeat({ times, tempo }: BeatGrid, beat: number): number {
  const length = 60 / tempo;
  const last = times.length - 1;
  if (beat < 0) return times[0]! + beat * length;
  if (beat >= last) return times[last]! + (beat - last) * length;
  const index = Math.floor(beat);
  return times[index]! + (times[index + 1]! - times[index]!) * (beat - index);
}

/** Position of a moment among the beats. Whole numbers are beats. */
export function beatAt({ times, tempo }: BeatGrid, second: number): number {
  const length = 60 / tempo;
  if (second <= times[0]!) return (second - times[0]!) / length;
  const last = times.length - 1;
  if (second >= times[last]!) return last + (second - times[last]!) / length;
  const index = times.findLastIndex((time) => time <= second);
  return index + (second - times[index]!) / (times[index + 1]! - times[index]!);
}

/** How a person would name a beat: bar 5, beat 1. */
export function nameOfBeat({ downbeat, beatsPerBar }: BeatGrid, beat: number): string {
  const fromBar = Math.round(beat) - downbeat;
  return `bar ${Math.floor(fromBar / beatsPerBar) + 1} beat ${modulo(fromBar, beatsPerBar) + 1}`;
}

const modulo = (value: number, by: number) => ((value % by) + by) % by;

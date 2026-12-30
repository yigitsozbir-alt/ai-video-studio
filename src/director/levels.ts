import type { SoundMeasures } from '../core/analysis.ts';
import { MAX_VOLUME } from '../core/document.ts';
import { clamp } from '../core/time.ts';
import { hasPicture, wordsOf, type Source } from './source.ts';
import type { Span } from './speech-cuts.ts';

/**
 * Cameras and microphones record at very different levels. Before the volumes of
 * a plan apply, every sound is brought to the level that is usual for its kind,
 * so a volume of 1 means the same for all footage.
 */

/** Average loudness in dB. The finished mix is made louder as a whole. */
const SPEECH = -20;
const MUSIC = -20;
const SURROUNDINGS = -26;
/** Quiet surroundings are mostly the noise of the microphone, so they are raised only a little. */
const MOST_SURROUNDINGS = 2;
const LEAST = 0.1;

/** Times are not exact enough for a smaller difference to change a level. */
const EDGE = 0.002;

/** Seconds of speech from which on a sound is treated as speech. */
const SPOKEN = 0.4;

export type SoundRole = 'speech' | 'music' | 'surroundings';

/** Gain that brings a part of a source to the usual level. */
export function levelGain(source: Source, range: Span): number {
  const sound = source.analysis?.sound;
  // Sound effects are made at the level they need.
  if (!sound || source.hit !== undefined) return 1;
  const role = roleOf(source, range);
  // One gain for all speech of a source, so a voice does not change from shot to shot.
  const spans = role === 'speech' ? spokenIn(source, [0, source.media.duration]) : role === 'music' ? null : [range];
  const level = loudness(sound, spans);
  if (level === null) return 1;
  const target = role === 'speech' ? SPEECH : role === 'music' ? MUSIC : SURROUNDINGS;
  const most = role === 'surroundings' ? MOST_SURROUNDINGS : MAX_VOLUME;
  return Math.round(clamp(10 ** ((target - level) / 20), LEAST, most) * 100) / 100;
}

export function roleOf(source: Source, range: Span): SoundRole {
  const spoken = spokenIn(source, range).reduce((sum, [from, to]) => sum + to - from, 0);
  if (spoken > 0 && spoken >= Math.min(SPOKEN, (range[1] - range[0]) / 2) - EDGE) return 'speech';
  return !hasPicture(source) && isMusic(source) ? 'music' : 'surroundings';
}

export function isMusic({ analysis, listening, label }: Source): boolean {
  if (label.startsWith('M')) return true;
  if (listening && listening.events.length > 0) {
    const length = (name: string) =>
      listening.events.filter((event) => event.name === name).reduce((sum, { start, end }) => sum + end - start, 0);
    return length('Music') > length('Speech');
  }
  return (analysis?.music?.confidence ?? 0) >= 0.4;
}

function spokenIn(source: Source, [from, to]: Span): Span[] {
  return wordsOf(source)
    .filter((word) => word.end > from && word.start < to)
    .map((word): Span => [Math.max(from, word.start), Math.min(to, word.end)]);
}

/** Average power in dB. Without spans, of the louder half of the whole sound. */
function loudness({ level, step }: SoundMeasures, spans: readonly Span[] | null): number | null {
  let values: number[];
  if (spans) {
    const wanted = new Set<number>();
    for (const [from, to] of spans) {
      for (let index = Math.floor(from / step + EDGE); index < to / step - EDGE; index += 1) wanted.add(index);
    }
    values = [...wanted].map((index) => level[index]).filter((value) => value !== undefined);
  } else {
    values = level.toSorted((a, b) => b - a).slice(0, Math.ceil(level.length / 2));
  }
  if (values.length === 0) return null;
  const power = values.reduce((sum, value) => sum + 10 ** (value / 10), 0) / values.length;
  // Digital silence has no level to speak of.
  return power < 1e-8 ? null : 10 * Math.log10(power);
}

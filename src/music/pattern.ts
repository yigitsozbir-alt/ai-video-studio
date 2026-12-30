import { chordOf, noteOf, type Chord } from './theory.ts';

/**
 * The notation of a score. Bars are separated by |, and % repeats the bar
 * before. Everything inside of a bar shares its length evenly: "1 5" is two
 * halves of a bar, "x...x...x...x..." sixteen steps of it.
 */

interface Bar {
  /** Beats that a metronome would count while the bar plays. */
  length: number;
  /** Where the beats lie, as parts of the bar. In some meters the last one is longer. */
  beats: readonly number[];
  /** Usual number of steps, and all that are allowed. */
  steps: number;
  counts: readonly number[];
}

const even = (beats: number, steps: number, counts: readonly number[]): Bar => ({
  ...{ length: beats, steps, counts },
  beats: Array.from({ length: beats }, (_, beat) => beat / beats),
});

export const METERS = {
  '4/4': even(4, 16, [1, 2, 3, 4, 6, 8, 12, 16, 24, 32]),
  '3/4': even(3, 12, [1, 2, 3, 6, 9, 12, 24]),
  '6/8': even(2, 12, [1, 2, 4, 6, 12, 24]),
  '12/8': even(4, 24, [1, 2, 4, 8, 12, 24]),
  '7/8': { length: 3.5, beats: [0, 2 / 7, 4 / 7], steps: 14, counts: [1, 7, 14, 28] },
  '9/8': { length: 4.5, beats: [0, 2 / 9, 4 / 9, 6 / 9], steps: 18, counts: [1, 3, 9, 18, 36] },
} satisfies Record<string, Bar>;
export type Meter = keyof typeof METERS;

/** One note of a pattern. Positions and lengths are parts of a bar, counted from the start of the pattern. */
export interface Step<Sound> {
  at: number;
  length: number;
  sound: Sound;
  strength: Strength;
}

export type Strength = 'soft' | 'normal' | 'strong';

/** What a pitched step plays: exact notes, degrees of the chord of the moment, or the whole chord. */
export type Pitch = { note: number } | { degree: number; octave: number; shift: number } | 'chord';

export interface Pattern<Sound> {
  bars: number;
  steps: Array<Step<Sound>>;
}

export class NotationError extends Error {}

/** Splits into bars and writes out the repeated ones. */
function barsOf(text: string): string[] {
  const bars = text
    .split(/[|\n]/)
    .map((bar) => bar.trim())
    .filter((bar) => bar !== '');
  if (bars.length === 0) throw new NotationError('it is empty');
  bars.forEach((bar, index) => {
    if (bar !== '%') return;
    if (index === 0) throw new NotationError('% repeats the bar before, so it cannot come first');
    bars[index] = bars[index - 1]!;
  });
  return bars;
}

function checkCount(count: number, bar: number, meter: Meter): void {
  const { counts, steps } = METERS[meter];
  if (counts.includes(count)) return;
  throw new NotationError(`bar ${bar} has ${count} steps. A bar of ${meter} takes ${counts.join(', ')} steps, usually ${steps}`);
}

const HITS: Record<string, Strength> = { x: 'normal', X: 'strong', o: 'soft' };

/** "x...o...X...x.4." for a drum. A digit fills its step with that many quick hits. */
export function readHits(text: string, meter: Meter): Pattern<'hit'> {
  const steps: Array<Step<'hit'>> = [];
  const { steps: usual } = METERS[meter];
  const bars = barsOf(text).flatMap((bar) => {
    const plain = bar.replaceAll(/\s/g, '');
    // Bars are easily run together when they all have sixteen steps.
    return plain.length > usual * 1.5 && plain.length % usual === 0 ? plain.match(new RegExp(`.{${usual}}`, 'g'))! : [plain];
  });
  bars.forEach((bar, index) => {
    const wrong = /[^xXo.\-2-4]/.exec(bar);
    if (wrong) throw new NotationError(`bar ${index + 1} has "${wrong[0]}". Use x, X, o, 2 to 4 and .`);
    checkCount(bar.length, index + 1, meter);
    [...bar].forEach((sign, position) => {
      if (sign === '.' || sign === '-') return;
      const hits = HITS[sign] ? 1 : Number(sign);
      for (let hit = 0; hit < hits; hit += 1) {
        const length = 1 / bar.length / hits;
        steps.push({ at: index + position / bar.length + hit * length, length, sound: 'hit', strength: HITS[sign] ?? (hit === 0 ? 'normal' : 'soft') });
      }
    });
  });
  return { bars: bars.length, steps };
}

const DEGREE = /^([b#]?)(1[0-5]|[1-9])([',]*)$/;

function pitchOf(name: string): Pitch {
  if (name === 'c') return 'chord';
  const match = DEGREE.exec(name);
  if (match) {
    const octave = [...match[3]!].reduce((sum, mark) => sum + (mark === "'" ? 1 : -1), 0);
    return { degree: Number(match[2]), octave, shift: match[1] === '#' ? 1 : match[1] === 'b' ? -1 : 0 };
  }
  const note = noteOf(name);
  if (note === null) throw new NotationError(`"${name}" is no note. Use c, degrees such as 1, 5 or 3', or names such as F#4`);
  return { note };
}

/** "1 . 5 - c! . E4+G4? ." for everything that has a pitch. */
export function readNotes(text: string, meter: Meter): Pattern<Pitch[]> {
  const steps: Array<Step<Pitch[]>> = [];
  const bars = barsOf(text);
  bars.forEach((bar, index) => {
    const tokens = bar.split(/\s+/);
    checkCount(tokens.length, index + 1, meter);
    tokens.forEach((token, position) => {
      const at = index + position / tokens.length;
      const length = 1 / tokens.length;
      if (token === '.') return;
      if (/^[-_~]+$/.test(token)) {
        // A held note goes on, across the bar line as well. Holding a rest is a rest.
        const last = steps.at(-1);
        if (last && Math.abs(last.at + last.length - at) < 1e-6) last.length += length;
        return;
      }
      const strength: Strength = token.endsWith('!') ? 'strong' : token.endsWith('?') ? 'soft' : 'normal';
      const sound = token.replace(/[!?]$/, '').split('+').map(pitchOf);
      steps.push({ at, length, sound, strength });
    });
  });
  return { bars: bars.length, steps };
}

/** "Am7 | F G | % " as chords with the part of a bar at which each begins. */
export function readChords(text: string): { bars: number; changes: Array<{ at: number; chord: Chord }> } {
  const bars = barsOf(text);
  const changes = bars.flatMap((bar, index) => {
    const names = bar.split(/\s+/);
    return names.flatMap((name, position) => {
      // A hyphen or a point leaves the chord as it is, like in the other patterns.
      if (/^[-.%]$/.test(name) && index + position > 0) return [];
      const chord = chordOf(name);
      if (!chord) throw new NotationError(`"${name}" is no chord that is known here`);
      return [{ at: index + position / names.length, chord }];
    });
  });
  return { bars: bars.length, changes };
}

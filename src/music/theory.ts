/** Notes are MIDI numbers: 60 is the C in the middle of a piano, 12 more is an octave higher. */

const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const modulo = (value: number, by: number) => ((value % by) + by) % by;

/** "F#3" is 54. Null when it is not the name of a note. */
export function noteOf(name: string): number | null {
  const match = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  return match ? pitchClass(match[1]!, match[2]!) + 12 * (Number(match[3]) + 1) : null;
}

export const nameOfNote = (note: number): string => `${NAMES[modulo(Math.round(note), 12)]}${Math.floor(Math.round(note) / 12) - 1}`;

const pitchClass = (letter: string, sign: string) => LETTERS[letter]! + (sign === '#' ? 1 : sign === 'b' ? -1 : 0);

export interface Chord {
  name: string;
  /** 0 to 11, C is 0. */
  root: number;
  /** What the bass plays, which is the root unless the chord says otherwise. */
  bass: number;
  /** Semitones above the root, in rising order. */
  tones: readonly number[];
}

const KINDS: Record<string, readonly number[]> = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '5': [0, 7],
  '6': [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  mmaj7: [0, 3, 7, 11],
  dim7: [0, 3, 6, 9],
  m7b5: [0, 3, 6, 10],
  '7sus4': [0, 5, 7, 10],
  '7b9': [0, 4, 7, 10, 13],
  '7#9': [0, 4, 7, 10, 15],
  add9: [0, 4, 7, 14],
  madd9: [0, 3, 7, 14],
  '69': [0, 4, 7, 9, 14],
  '9': [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  '9sus4': [0, 5, 7, 10, 14],
  '11': [0, 7, 10, 14, 17],
  m11: [0, 3, 7, 10, 14, 17],
  '13': [0, 4, 10, 14, 21],
};

/** Other ways to write the same chords. */
const SPELLINGS: Array<[RegExp, string]> = [
  [/^(?:min|mi|-)/, 'm'],
  [/^(?:M|Maj|major|ma)(?=\d|$)/, 'maj'],
  [/^maj$/, ''],
  [/^(?:o|°)/, 'dim'],
  [/^\+/, 'aug'],
  [/^ø7?$/, 'm7b5'],
  [/^m(?:M|Maj|maj)7$/, 'mmaj7'],
  [/^sus$/, 'sus4'],
  [/^2$/, 'sus2'],
  [/^6\/?9$/, '69'],
];

/** "F#m7/C#". Null when it is no chord that is known here. */
export function chordOf(name: string): Chord | null {
  const match = /^([A-G])([#b]?)([^\s/]*(?:6\/9)?)(?:\/([A-G])([#b]?))?$/.exec(name.trim());
  if (!match) return null;
  let kind = match[3]!.replaceAll(/[()]/g, '');
  for (const [pattern, plain] of SPELLINGS) kind = kind.replace(pattern, plain);
  const tones = Object.hasOwn(KINDS, kind) ? KINDS[kind]! : null;
  if (!tones) return null;
  const root = modulo(pitchClass(match[1]!, match[2]!), 12);
  return { name: name.trim(), root, bass: match[4] ? modulo(pitchClass(match[4], match[5]!), 12) : root, tones };
}

/** The lowest note at or above `from` with this pitch class. */
export const lowest = (pitch: number, from: number): number => from + modulo(pitch - from, 12);

/**
 * Semitones above the root for a degree as musicians count: 3 is the third of
 * this chord, major or minor, 8 the root an octave higher.
 */
export function degree(chord: Chord, number: number): number {
  const octaves = Math.floor((number - 1) / 7);
  const step = ((number - 1) % 7) + 1;
  const tone = (...choices: number[]) => choices.find((choice) => chord.tones.some((value) => value % 12 === choice));
  const isMinor = tone(3) !== undefined && tone(4) === undefined;
  const above = [
    0,
    tone(2, 1) ?? 2,
    // A chord without a third has nothing better than its fourth or its root.
    tone(4, 3, 5) ?? 12,
    5,
    tone(7, 6, 8) ?? 7,
    tone(9) ?? (isMinor ? 8 : 9),
    tone(11, 10, 9) ?? (isMinor ? 10 : 11),
  ][step - 1]!;
  return above + 12 * octaves;
}

/**
 * A chord as somebody at a keyboard would play it: around `centre`, and with
 * the fingers moving as little as possible from the chord before.
 */
export function voicing(chord: Chord, centre: number, before: readonly number[] | null): number[] {
  // The bass has the root of a big chord, and its fifth adds nothing.
  const wanted = chord.tones.length > 4 ? chord.tones.filter((tone) => tone !== 0 && tone !== 7) : chord.tones;
  const pitches = [...new Set(wanted.map((tone) => (chord.root + tone) % 12))];
  let best: number[] = [];
  let least = Number.POSITIVE_INFINITY;
  for (const first of pitches) {
    for (const start of [lowest(first, centre - 14), lowest(first, centre - 2)]) {
      const notes = [start];
      for (const pitch of pitches.toSorted((a, b) => modulo(a - first, 12) - modulo(b - first, 12)).slice(1)) {
        notes.push(lowest(pitch, notes.at(-1)! + 1));
      }
      const middle = notes.reduce((sum, note) => sum + note, 0) / notes.length;
      const movement = before ? distance(notes, before) + distance(before, notes) : 0;
      const cost = movement + (before ? 0.5 : 1) * Math.abs(middle - centre);
      if (cost < least) [least, best] = [cost, notes];
    }
  }
  return best;
}

const distance = (from: readonly number[], to: readonly number[]) =>
  from.reduce((sum, note) => sum + Math.min(...to.map((other) => Math.abs(other - note))), 0);

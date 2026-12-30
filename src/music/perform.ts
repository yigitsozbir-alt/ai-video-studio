import { randomFrom, seedOf } from './dsp.ts';
import type { Stroke } from './drums.ts';
import { DRUM_NAMES, INSTRUMENTS, KITS, drumNote, type DrumName, type Instrument, type Kit } from './instruments.ts';
import { METERS, NotationError, readChords, readHits, readNotes, type Meter, type Pattern, type Pitch, type Strength } from './pattern.ts';
import type { Part, Score, Section } from './score.ts';
import type { PlayedNote } from './synth.ts';
import { degree, lowest, nameOfNote, voicing, type Chord } from './theory.ts';

/** A value that moves evenly from one moment to another. */
export interface Ramp {
  from: number;
  to: number;
  start: number;
  end: number;
}

export interface PlayedPart {
  part: Part;
  instrument: Instrument;
  notes: PlayedNote[];
  volume: Ramp[];
  tone: Ramp[];
}

export interface PlayedSection {
  name: string;
  /** Number of its first bar, counted from 1. */
  bar: number;
  bars: number;
  start: number;
  end: number;
}

/** A score with every note at its time. Seconds from the start of the piece. */
export interface Performance {
  score: Score;
  /** When the last bar ends. The last notes ring longer. */
  seconds: number;
  bar: number;
  beats: number[];
  beatsPerBar: number;
  sections: PlayedSection[];
  parts: PlayedPart[];
  drums: { kit: Kit; strokes: Map<DrumName, Stroke[]>; volume: Ramp[]; tone: Ramp[] };
  /** What the composer probably did not intend. */
  remarks: string[];
}

/** What is wrong with a score, for the composer. */
export class ScoreProblems extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

const LONGEST = 480;
const DEFAULT_VOLUME = 0.7;
const STRENGTHS: Record<Strength, number> = { soft: 0.45, normal: 0.72, strong: 0.98 };

export function perform(score: Score): Performance {
  const meter = METERS[score.meter];
  const bar = (meter.length * 60) / score.tempo;
  const total = score.sections.reduce((sum, section) => sum + section.bars, 0);
  const problems: string[] = [];
  if (total * bar > LONGEST) problems.push(`The piece lasts ${Math.round(total * bar)} seconds, and ${LONGEST} is the most.`);
  const names = new Set<string>();
  for (const { name } of score.parts) {
    if (names.has(name)) problems.push(`Two parts are called ${name}.`);
    names.add(name);
  }

  const read = <Result>(place: string, work: () => Result): Result | null => {
    try {
      return work();
    } catch (error) {
      if (!(error instanceof NotationError)) throw error;
      problems.push(`${place}: ${error.message}.`);
      return null;
    }
  };

  const sections: PlayedSection[] = [];
  const remarks: string[] = [];
  const players = new Map(score.parts.map((part) => [part.name, new Player(part, score, bar, remarks)]));
  const kit: Kit = KITS[score.kit ?? 'acoustic'];
  const strokes = new Map<DrumName, Stroke[]>();
  const drums = { kit, strokes, volume: [] as Ramp[], tone: [] as Ramp[] };
  const random = randomFrom(seedOf(score.title));
  const clock = clockOf(score, bar);
  let chords: Chords | null = null;
  let first = 0;

  for (const section of score.sections) {
    const place = `sections[${section.name}]`;
    const [start, end] = [first * bar, (first + section.bars) * bar];
    sections.push({ name: section.name, bar: first + 1, bars: section.bars, start, end });
    if (section.chords !== undefined) {
      const written = section.chords;
      chords = read(`${place}.chords`, () => readChords(written));
    }
    const frame = { section, first, start, end, clock };

    for (const play of section.play ?? []) {
      const player = players.get(play.part);
      const where = `${place}.play[${play.part}].notes`;
      if (!player) {
        problems.push(`${place}: there is no part called ${play.part}.`);
        continue;
      }
      const pattern = read(where, () => readNotes(play.notes, score.meter));
      if (!pattern) continue;
      if (!chords && pattern.steps.some(({ sound }) => sound.some((pitch) => pitch === 'chord' || 'degree' in pitch))) {
        problems.push(`${where} uses the chord of the moment, but the section has no chords.`);
        continue;
      }
      if (pattern.bars > section.bars) remarks.push(`${where} has ${pattern.bars} bars, but the section only ${section.bars}. The rest is not played.`);
      player.play(pattern, play, chords, frame);
    }

    for (const drum of DRUM_NAMES) {
      const written = section.drums?.[drum];
      if (written === undefined) continue;
      const where = `${place}.drums.${drum}`;
      if (!kit.built[drum] && drumNote(kit, drum) === null) problems.push(`${where}: the kit has none.`);
      const pattern = read(where, () => readHits(written, score.meter));
      if (!pattern) continue;
      if (pattern.bars > section.bars) remarks.push(`${where} has ${pattern.bars} bars, but the section only ${section.bars}. The rest is not played.`);
      const played = strokes.get(drum) ?? [];
      strokes.set(drum, played);
      for (const { at, strength } of repeated(pattern, section.bars)) {
        const time = clock(first + at);
        // The hand is lighter between the beats.
        const eighth = (at * meter.length * 2) % 1;
        const place = isOnBeat(at, score.meter) ? 1 : Math.min(eighth, 1 - eighth) < 1e-6 ? 0.92 : 0.8;
        const isTimekeeper = drum === 'hat' || drum === 'shaker' || drum === 'ride';
        const natural = (isTimekeeper && strength === 'normal' ? place : 1) * (1 + 0.1 * (random() - 0.5));
        const late = drum === 'kick' ? 0 : 0.0025 * (random() - 0.5);
        played.push({ start: Math.max(0, time + late), strength: Math.min(1, STRENGTHS[strength] * natural), until: Number.POSITIVE_INFINITY });
      }
    }
    const volume = section.drumVolume ?? DEFAULT_VOLUME;
    drums.volume.push({ from: volume, to: section.drumVolumeEnd ?? volume, start, end });
    const tone = section.drumTone ?? 1;
    drums.tone.push({ from: tone, to: section.drumToneEnd ?? tone, start, end });
    first += section.bars;
  }
  if (problems.length > 0) throw new ScoreProblems(problems);

  for (const played of strokes.values()) played.sort((a, b) => a.start - b.start);
  choke(strokes.get('open_hat'), strokes.get('hat'));
  const parts = [...players.values()].map((player) => player.finish(total * bar));
  for (const { part, notes } of parts) if (notes.length === 0) remarks.push(`The part ${part.name} never plays.`);
  if (parts.every(({ notes }) => notes.length === 0) && strokes.size === 0) throw new ScoreProblems(['Nothing plays in this score.']);
  return {
    score,
    seconds: total * bar,
    bar,
    beats: Array.from({ length: total }, (_, index) => meter.beats.map((beat) => (index + beat) * bar)).flat(),
    beatsPerBar: meter.beats.length,
    sections,
    parts: parts.filter(({ notes }) => notes.length > 0),
    drums,
    remarks,
  };
}

interface Frame {
  section: Section;
  first: number;
  start: number;
  end: number;
  clock: (bars: number) => number;
}

type Chords = ReturnType<typeof readChords>;

const isOnBeat = (at: number, meter: Meter): boolean => METERS[meter].beats.some((beat) => Math.abs((at % 1) - beat) < 1e-6 || (at % 1) - beat > 1 - 1e-6);

/** Seconds at which a position in bars is played. Swing moves the notes between the beats. */
function clockOf({ swing, meter }: Score, bar: number): (bars: number) => number {
  const { length } = METERS[meter];
  // Meters with a longer beat have a swing of their own.
  if (!swing || swing.amount === 0 || length % 1 !== 0) return (bars) => bars * bar;
  const pairs = length * (swing.unit === 8 ? 1 : 2);
  const middle = 0.5 + swing.amount / 6;
  return (bars) => {
    const position = bars * pairs + 1e-9;
    const pair = Math.floor(position);
    const inside = position - pair;
    const moved = inside < 0.5 ? (inside / 0.5) * middle : middle + ((inside - 0.5) / 0.5) * (1 - middle);
    return ((pair + moved) / pairs) * bar;
  };
}

/** The steps of a pattern over and over until the section is full. */
function* repeated<Sound>({ bars, steps }: Pattern<Sound>, section: number) {
  for (let round = 0; round < section; round += bars) {
    for (const step of steps) {
      const at = round + step.at;
      if (at < section - 1e-6) yield { ...step, at, length: Math.min(step.length, section - at) };
    }
  }
}

function chordAt({ bars, changes }: Chords, at: number): Chord {
  const position = (at + 1e-6) % bars;
  return (changes.findLast((change) => change.at <= position) ?? changes.at(-1)!).chord;
}

/** A closed hi-hat ends an open one. */
function choke(open: Stroke[] | undefined, closed: Stroke[] | undefined): void {
  if (!open || !closed) return;
  for (const stroke of open) stroke.until = closed.find(({ start }) => start > stroke.start + 0.01)?.start ?? stroke.until;
}

class Player {
  readonly #part: Part;
  readonly #instrument: Instrument;
  readonly #score: Score;
  readonly #bar: number;
  readonly #random: () => number;
  readonly #remarks: string[];
  readonly #notes: PlayedNote[] = [];
  readonly #volume: Ramp[] = [];
  readonly #tone: Ramp[] = [];
  readonly #moved = new Set<string>();
  #hand: number[] | null = null;

  constructor(part: Part, score: Score, bar: number, remarks: string[]) {
    this.#part = part;
    this.#instrument = INSTRUMENTS[part.instrument];
    this.#score = score;
    this.#bar = bar;
    this.#remarks = remarks;
    this.#random = randomFrom(seedOf(`${score.title}/${part.name}`));
  }

  play(pattern: Pattern<Pitch[]>, { volume, volumeEnd, tone, toneEnd, gate = 1 }: NonNullable<Section['play']>[number], chords: Chords | null, frame: Frame): void {
    const { section, first, start, end, clock } = frame;
    const loud = volume ?? this.#part.volume ?? DEFAULT_VOLUME;
    this.#volume.push({ from: loud, to: volumeEnd ?? loud, start, end });
    const open = tone ?? this.#part.tone ?? 1;
    this.#tone.push({ from: open, to: toneEnd ?? open, start, end });

    const { loose = 0, strum = 0 } = this.#instrument;
    for (const { at, length, sound, strength } of repeated(pattern, section.bars)) {
      const chord = chords ? chordAt(chords, at) : null;
      const notes = sound.flatMap((pitch) => this.#notesOf(pitch, chord));
      const from = clock(first + at);
      const to = clock(first + at + length * gate);
      const isStrong = isOnBeat(at, this.#score.meter);
      const isFirst = at % 1 < 1e-6;
      // Hands go down on the beat and up in between.
      const inOrder = isStrong ? notes : notes.toReversed();
      const drift = loose * (this.#random() - 0.5);
      inOrder.forEach((note, index) => {
        const accent = STRENGTHS[strength] + (isFirst ? 0.05 : isStrong ? 0 : -0.04) + 0.07 * (this.#random() - 0.5);
        const time = Math.max(0, from + drift + index * strum);
        this.#notes.push({ start: time, length: Math.max(0.03, to - time - 0.004), note, strength: Math.min(1, Math.max(0.1, accent)) });
      });
    }
  }

  #notesOf(pitch: Pitch, chord: Chord | null): number[] {
    const { base, centre, role } = this.#instrument;
    const shift = 12 * (this.#part.octave ?? 0);
    if (pitch === 'chord') {
      this.#hand = voicing(chord!, centre + shift, this.#hand);
      return this.#hand.map((note) => this.#reach(note));
    }
    if ('note' in pitch) return [this.#reach(pitch.note, true)];
    const root = lowest(role === 'bass' && pitch.degree === 1 ? chord!.bass : chord!.root, base) + shift;
    return [this.#reach(root + degree(chord!, pitch.degree) + 12 * pitch.octave + pitch.shift)];
  }

  /** Brings a note to where the instrument can play it. */
  #reach(note: number, isWritten = false): number {
    const [low, high] = this.#instrument.range;
    let reached = note;
    while (reached < low) reached += 12;
    while (reached > high && reached - 12 >= low) reached -= 12;
    if (isWritten && reached !== note) this.#moved.add(nameOfNote(note));
    return reached;
  }

  finish(seconds: number): PlayedPart {
    if (this.#moved.size > 0) {
      const [low, high] = this.#instrument.range;
      const notes = [...this.#moved].slice(0, 6).join(', ');
      this.#remarks.push(`${this.#part.name}: ${notes} lies outside of what ${this.#part.instrument} plays (${nameOfNote(low)} to ${nameOfNote(high)}) and was moved by an octave.`);
    }
    const notes = this.#notes.filter(({ start }) => start < seconds).toSorted((a, b) => a.start - b.start);
    return { part: this.#part, instrument: this.#instrument, notes, volume: this.#volume, tone: this.#tone };
  }
}

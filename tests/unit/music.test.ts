import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, onTestFinished, test } from 'vitest';
import { gridOf, nameOfBeat, timeOfBeat } from '../../src/director/beats.ts';
import { isMusic, levelGain } from '../../src/director/levels.ts';
import { compose, loadComposition } from '../../src/music/compose.ts';
import { hertz, RATE } from '../../src/music/dsp.ts';
import { INSTRUMENT_NAMES, INSTRUMENTS, KIT_NAMES } from '../../src/music/instruments.ts';
import { METERS, NotationError, readChords, readHits, readNotes, type Meter } from '../../src/music/pattern.ts';
import { perform, ScoreProblems } from '../../src/music/perform.ts';
import { record } from '../../src/music/record.ts';
import { playRecorded } from '../../src/music/recorded.ts';
import { scoreSchema, type Score } from '../../src/music/score.ts';
import { chordOf, degree, nameOfNote, noteOf, voicing } from '../../src/music/theory.ts';
import { LoudnessMeter } from '../../src/worker/loudness.ts';
import { temporaryDirectory } from '../support/media.ts';

const signal = new AbortController().signal;

const score = (changes: Partial<Score> & Pick<Score, 'sections'>): Score => scoreSchema.parse({ title: 'Test', tempo: 120, meter: '4/4', parts: [], ...changes });
const problemsOf = (piece: Score): string[] => {
  try {
    perform(piece);
    return [];
  } catch (error) {
    if (error instanceof ScoreProblems) return error.problems;
    throw error;
  }
};

describe('notes and chords', () => {
  test('knows the names of notes', () => {
    expect([noteOf('C4'), noteOf('A4'), noteOf('F#3'), noteOf('Bb5'), noteOf('Cb4'), noteOf('B-1')]).toEqual([60, 69, 54, 82, 59, 11]);
    expect([noteOf('H4'), noteOf('c4'), noteOf('C')]).toEqual([null, null, null]);
    for (let note = 12; note < 120; note += 1) expect(noteOf(nameOfNote(note))).toBe(note);
  });

  test('reads chords however they are spelled', () => {
    const tones = (name: string) => chordOf(name)?.tones ?? null;
    for (const name of ['Cmaj7', 'CM7', 'CMaj7', 'Cma7']) expect(tones(name), name).toEqual([0, 4, 7, 11]);
    for (const name of ['Cm7', 'Cmin7', 'C-7', 'Cmi7']) expect(tones(name), name).toEqual([0, 3, 7, 10]);
    for (const name of ['Cdim', 'Co', 'C°']) expect(tones(name), name).toEqual([0, 3, 6]);
    expect(tones('C6/9')).toEqual([0, 4, 7, 9, 14]);
    expect(tones('Csus')).toEqual([0, 5, 7]);
    expect(chordOf('F#m7/C#')).toMatchObject({ root: 6, bass: 1 });
    expect(chordOf('Bb')).toMatchObject({ root: 10, bass: 10 });
    expect([chordOf('Xm'), chordOf('Cfoo'), chordOf('')]).toEqual([null, null, null]);
  });

  test('counts degrees within the chord', () => {
    const [major, minor, seventh, power] = ['C', 'Am', 'G7', 'E5'].map((name) => chordOf(name)!) as [never, never, never, never];
    expect([1, 3, 5, 7, 8, 10].map((number) => degree(major, number))).toEqual([0, 4, 7, 11, 12, 16]);
    expect([1, 3, 5, 7, 8, 10].map((number) => degree(minor, number))).toEqual([0, 3, 7, 10, 12, 15]);
    expect(degree(seventh, 7)).toBe(10);
    // Without a third there is nothing that would sound wrong in its place.
    expect(degree(power, 3)).toBe(12);
  });

  test('leads from chord to chord with small steps', () => {
    const names = ['C', 'Am', 'F', 'G7', 'Dm7', 'Ebmaj7', 'F#dim', 'Bb', 'Em9', 'Asus4', 'Db', 'B7'];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...names), { minLength: 2, maxLength: 12 }), fc.integer({ min: 48, max: 72 }), (progression, centre) => {
        let hand: number[] | null = null;
        for (const name of progression) {
          const chord = chordOf(name)!;
          const before = hand;
          hand = voicing(chord, centre, before);
          const allowed = new Set(chord.tones.map((tone) => (chord.root + tone) % 12));
          expect(hand.every((note) => allowed.has(note % 12))).toBe(true);
          expect(new Set(hand).size).toBe(hand.length);
          expect(Math.abs(hand.reduce((sum, note) => sum + note, 0) / hand.length - centre)).toBeLessThan(12);
          if (before) for (const note of hand) expect(Math.min(...before.map((other) => Math.abs(other - note)))).toBeLessThanOrEqual(6);
        }
      }),
    );
  });
});

describe('notation', () => {
  test('spreads the steps of a bar evenly and repeats bars', () => {
    expect(readHits('x...o...X...x...', '4/4').steps.map(({ at, strength }) => [at, strength])).toEqual([
      [0, 'normal'],
      [0.25, 'soft'],
      [0.5, 'strong'],
      [0.75, 'normal'],
    ]);
    expect(readHits('x... | % | ..3.', '4/4').steps.map(({ at }) => Math.round(at * 1000) / 1000)).toEqual([0, 1, 2.5, 2.583, 2.667]);
    // Bars that were run together.
    expect(readHits('x...x...x...x...x.......x.......', '4/4').bars).toBe(2);
    expect(readHits('x...x...x...x...x.......x.......x...............', '4/4').bars).toBe(3);
  });

  test('holds notes across the bar line, but not through a rest', () => {
    const { steps, bars } = readNotes('A4 - . 1 | - - 5! c?', '4/4');
    expect(bars).toBe(2);
    expect(steps.map(({ at, length, strength }) => [at, length, strength])).toEqual([
      [0, 0.5, 'normal'],
      [0.75, 0.75, 'normal'],
      [1.5, 0.25, 'strong'],
      [1.75, 0.25, 'soft'],
    ]);
    expect(readNotes(". - 3' b7,", '4/4').steps.map(({ sound }) => sound)).toEqual([[{ degree: 3, octave: 1, shift: 0 }], [{ degree: 7, octave: -1, shift: -1 }]]);
    expect(readNotes('E4+G#4+1', '4/4').steps[0]!.sound).toHaveLength(3);
  });

  test('puts several chords into a bar', () => {
    const { bars, changes } = readChords('Am | F G | % | - - C -');
    expect(bars).toBe(4);
    expect(changes.map(({ at, chord }) => [at, chord.name])).toEqual([[0, 'Am'], [1, 'F'], [1.5, 'G'], [2, 'F'], [2.5, 'G'], [3.5, 'C']]);
  });

  test('says which bar is wrong', () => {
    expect(() => readHits('x... | x....', '4/4')).toThrow(new NotationError('bar 2 has 5 steps. A bar of 4/4 takes 1, 2, 3, 4, 6, 8, 12, 16, 24, 32 steps, usually 16'));
    expect(() => readHits('x..k', '4/4')).toThrow(/"k"/);
    expect(() => readNotes('1 2 H4 .', '4/4')).toThrow(/"H4" is no note/);
    expect(() => readChords('Am | Zq')).toThrow(/"Zq" is no chord/);
    expect(() => readChords('% | Am')).toThrow(/cannot come first/);
    expect(() => readNotes(' | ', '4/4')).toThrow(/empty/);
  });
});

describe('a performance', () => {
  test('places sections, beats and notes in every meter', () => {
    const expected: Record<Meter, [bar: number, beats: number[]]> = {
      '4/4': [2, [0, 0.5, 1, 1.5]],
      '3/4': [1.5, [0, 0.5, 1]],
      '6/8': [1, [0, 0.5]],
      '12/8': [2, [0, 0.5, 1, 1.5]],
      '7/8': [1.75, [0, 0.5, 1]],
      '9/8': [2.25, [0, 0.5, 1, 1.5]],
    };
    for (const meter of Object.keys(METERS) as Meter[]) {
      const [bar, beats] = expected[meter];
      const drums = { kick: 'x', hat: 'x'.repeat(METERS[meter].steps) };
      const played = perform(score({ meter, sections: [{ name: 'a', bars: 2, drums }, { name: 'b', bars: 3 }] }));
      expect(played.bar, meter).toBeCloseTo(bar, 9);
      expect(played.beatsPerBar).toBe(beats.length);
      expect(played.beats.slice(0, beats.length).every((beat, index) => Math.abs(beat - beats[index]!) < 1e-9)).toBe(true);
      expect(played.beats).toHaveLength(5 * beats.length);
      expect(played.sections.map(({ bar: first, start, end }) => [first, start, end])).toEqual([[1, 0, 2 * bar], [3, 2 * bar, 5 * bar]]);
      expect(played.drums.strokes.get('kick')).toHaveLength(2);
      expect(played.drums.strokes.get('hat')).toHaveLength(2 * METERS[meter].steps);
    }
  });

  test('plays chords and degrees where the instrument can play them', () => {
    const parts: Score['parts'] = [{ name: 'low', instrument: 'finger_bass' }, { name: 'keys', instrument: 'piano' }, { name: 'tune', instrument: 'flute' }];
    const piece = score({
      parts,
      sections: [
        { name: 'a', bars: 2, chords: 'Am | F/A', play: [{ part: 'low', notes: '1 . 5 8' }, { part: 'keys', notes: 'c' }, { part: 'tune', notes: 'A2 - - -' }] },
        // Goes on with the chords of the section before.
        { name: 'b', bars: 1, play: [{ part: 'low', notes: '1' }] },
      ],
    });
    const { parts: played, remarks } = perform(piece);
    const [low, keys, tune] = played.map(({ notes }) => notes.map(({ note }) => note)) as [number[], number[], number[]];
    expect(low.map(nameOfNote)).toEqual(['A1', 'E2', 'A2', 'A1', 'C2', 'F2', 'A1']);
    expect(new Set(keys.slice(0, 3).map((note) => note % 12))).toEqual(new Set([9, 0, 4]));
    expect(tune.every((note) => note >= INSTRUMENTS.flute.range[0])).toBe(true);
    expect(remarks.join(' ')).toMatch(/tune: A2 lies outside of what flute plays/);
  });

  test('swings the notes between the beats and leaves the beats alone', () => {
    const drums = { hat: 'x.x.x.x.x.x.x.x.' };
    const [straight, swung] = [undefined, { unit: 8 as const, amount: 1 }].map((swing) =>
      perform(score({ ...(swing && { swing }), sections: [{ name: 'a', bars: 1, drums }] })).drums.strokes.get('hat')!.map(({ start }) => start),
    ) as [number[], number[]];
    straight.forEach((time, index) => expect(time).toBeCloseTo(index * 0.25, 2));
    swung.forEach((time, index) => expect(time).toBeCloseTo(Math.floor(index / 2) * 0.5 + (index % 2) * (1 / 3), 2));
  });

  test('cuts patterns off where their section ends', () => {
    const { parts, remarks } = perform(
      score({
        parts: [{ name: 'pad', instrument: 'warm_pad' }],
        sections: [{ name: 'a', bars: 3, chords: 'C', play: [{ part: 'pad', notes: '1 | -' }] }, { name: 'b', bars: 1, play: [{ part: 'pad', notes: '1 | 5' }] }],
      }),
    );
    expect(parts[0]!.notes.map(({ start, length }) => [Math.round(start), Math.round(length)])).toEqual([[0, 4], [4, 2], [6, 2]]);
    expect(remarks.join(' ')).toMatch(/has 2 bars, but the section only 1/);
  });

  test('lists everything that is wrong at once', () => {
    const problems = problemsOf(
      score({
        parts: [{ name: 'a', instrument: 'piano' }, { name: 'a', instrument: 'harp' }],
        sections: [
          { name: 'one', bars: 1, play: [{ part: 'a', notes: 'c' }, { part: 'nobody', notes: 'C4' }] },
          { name: 'two', bars: 1, chords: 'Q', drums: { kick: 'x.x' } },
          { name: 'three', bars: 1, chords: 'C', drums: { snare: '..y.' } },
        ],
      }),
    );
    expect(problems).toHaveLength(5);
    expect(problems.join('\n')).toMatch(/Two parts are called a[^]*has no chords[^]*no part called nobody[^]*"Q" is no chord[^]*"y"/);
    expect(problemsOf(score({ tempo: 60, sections: [{ name: 'long', bars: 128, drums: { kick: 'x' } }] }))).toEqual(['The piece lasts 512 seconds, and 480 is the most.']);
    expect(problemsOf(score({ sections: [{ name: 'empty', bars: 4 }] }))).toEqual(['Nothing plays in this score.']);
  });
});

/** Where a sound starts after silence, in seconds. */
function onsetAfter(samples: Float32Array, from: number): number {
  const start = Math.round(from * RATE);
  let peak = 0;
  for (let index = start; index < start + RATE / 4; index += 1) peak = Math.max(peak, Math.abs(samples[index * 2]!));
  for (let index = start; index < start + RATE / 4; index += 1) if (Math.abs(samples[index * 2]!) > peak / 4) return index / RATE;
  return Number.NaN;
}

describe('a recording', () => {
  test('has the right loudness, no overshoot and exact times', async () => {
    const piece = score({
      parts: [{ name: 'bass', instrument: 'synth_bass' }, { name: 'keys', instrument: 'piano' }, { name: 'pad', instrument: 'strings' }],
      kit: 'club',
      sections: [
        { name: 'a', bars: 2, drums: { kick: 'x...|....' } },
        { name: 'b', bars: 4, chords: 'Am | F | C | G', drums: { kick: 'x...x...x...x...', hat: '..x...x...x...x.' }, play: [{ part: 'bass', notes: '1 . 1 5' }, { part: 'keys', notes: 'c . c .' }, { part: 'pad', notes: 'c' }] },
      ],
    });
    const { samples, seconds, loudness } = await record(perform(piece), { signal });
    expect(samples.every(Number.isFinite)).toBe(true);
    expect(samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0)).toBeLessThan(0.9);
    const meter = new LoudnessMeter();
    meter.add(samples);
    expect(Math.abs(meter.result()! + 14)).toBeLessThan(1);
    expect(seconds).toBeGreaterThan(13);
    expect(loudness[1]!).toBeGreaterThan(loudness[0]!);
    expect(onsetAfter(samples, 0)).toBeLessThan(0.01);
    // Nothing plays in the second bar, so the first note of the third stands alone.
    expect(Math.abs(onsetAfter(samples, 3.95) - 4)).toBeLessThan(0.01);
    // Dies away instead of being cut off.
    expect(samples.slice(-RATE / 10).every((value) => Math.abs(value) < 0.01)).toBe(true);
  });

  test('sounds the same every time', async () => {
    const piece = score({ kit: 'jazz', parts: [{ name: 'bell', instrument: 'bell' }], sections: [{ name: 'a', bars: 1, drums: { ride: 'x.x.' }, play: [{ part: 'bell', notes: 'C5 E5 G5 .' }] }] });
    const [first, second] = [await record(perform(piece), { signal }), await record(perform(piece), { signal })];
    expect(Buffer.from(first.samples.buffer).equals(Buffer.from(second.samples.buffer))).toBe(true);
  });

  test('every kit has all of its drums', async () => {
    for (const kit of KIT_NAMES) {
      const drums = { kick: 'x...', snare: '.x..', clap: '..x.', hat: '...x', crash: 'x...' };
      const { samples } = await record(perform(score({ kit, tempo: 60, sections: [{ name: 'a', bars: 1, drums }] })), { signal });
      for (const beat of [0, 1, 2, 3]) {
        const part = samples.subarray(beat * RATE * 2, (beat * RATE + RATE / 5) * 2);
        expect(part.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0), `${kit}, beat ${beat}`).toBeGreaterThan(0.01);
      }
    }
  });

  test('recorded instruments are in tune and sound where they are written', async () => {
    // Drums, bells and voices have no single pitch that could be measured this way.
    const unclear = new Set(['timpani', 'taiko', 'glockenspiel', 'organ']);
    for (const name of INSTRUMENT_NAMES) {
      const { sound, centre } = INSTRUMENTS[name];
      if (typeof sound === 'string' || unclear.has(name)) continue;
      const [left] = await playRecorded(sound, [{ start: 0.01, length: 0.6, note: centre, strength: 0.7 }], Math.round(0.6 * RATE));
      expect(Math.abs(centsOff(left as Float32Array, centre)), name).toBeLessThan(30);
    }
  });
});

/** Distance from the pitch a note should have, by how well the sound matches itself one period later. */
function centsOff(samples: Float32Array, note: number): number {
  const period = RATE / hertz(note);
  const from = Math.round(0.12 * RATE);
  const match = (lag: number) => {
    let sum = 0;
    for (let index = from; index < from + 9600; index += 1) sum += (samples[index]! - samples[index + lag]!) ** 2;
    return sum;
  };
  // Several periods at once are more exact than one.
  const periods = Math.max(1, Math.round(600 / period));
  let best = { lag: 0, value: Number.POSITIVE_INFINITY };
  for (let lag = Math.floor(period * periods * 0.965); lag <= Math.ceil(period * periods * 1.035); lag += 1) {
    const value = match(lag);
    if (value < best.value) best = { lag, value };
  }
  return 1200 * Math.log2((period * periods) / best.lag);
}

describe('a composition', () => {
  test('is a source whose beats and energy are known exactly', async () => {
    const { directory, remove } = await temporaryDirectory('composition');
    onTestFinished(remove);
    const piece = score({
      ...{ tempo: 100, meter: '9/8', kit: 'acoustic' },
      sections: [{ name: 'quiet', bars: 1, drums: { shaker: 'o.o.o.o..' } }, { name: 'loud', bars: 3, drums: { kick: 'x.x.x.x..', snare: '.x.x.x.xx', crash: 'x' } }],
    });
    const music = await compose(piece, { label: 'M1', into: directory, signal });
    expect(music).toMatchObject({ label: 'M1', kind: 'audio', name: 'Test', media: { kind: 'audio', hasAudio: true } });
    expect((await readFile(path.join(music.directory, 'original'))).toString('latin1', 0, 4)).toBe('RIFF');

    const grid = gridOf('music', music.analysis!.music, 0, 0, 1);
    expect(isMusic(music)).toBe(true);
    expect(levelGain(music, [0, 5])).toBeGreaterThan(0.2);
    expect(grid && nameOfBeat(grid, 5)).toBe('bar 2 beat 2');
    expect(grid && timeOfBeat(grid, 4)).toBeCloseTo(2.7, 3);
    const [quiet, loud] = music.analysis!.music!.sections;
    expect(loud!.energy).toBe(1);
    expect(quiet!.energy).toBeLessThan(0.7);
    expect(music.report).toMatch(/^"Test": 4 bars of 9\/8 at 100 beats per minute/);
    expect(music.report).toMatch(/the last one of a bar half as long again/);
    expect(music.report).toMatch(/- loud: bars 2–4, 2\.70–10\.80 s, energy 100%/);

    // A later edit finds everything in the folder, whatever the piece is called there.
    const { assetId: id, media } = music;
    const record = { ...{ id, media, label: 'M2', name: 'Müzik: Test', kind: 'audio' as const }, directory: music.directory, picture: null, recordedAt: null, turn: 0 as const };
    expect(await loadComposition(record)).toEqual({ ...music, label: 'M2' });
  });
});

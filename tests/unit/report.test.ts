import { describe, expect, it } from 'vitest';
import { compilePlan, type Compiled } from '../../src/director/compile.ts';
import { describeLoudness, hearingNote, loudMoments } from '../../src/director/facts.ts';
import { Mix } from '../../src/director/mix.ts';
import { planSchema, type Plan } from '../../src/director/plan.ts';
import { filmReport } from '../../src/director/report.ts';
import { describeReview, soundtrack } from '../../src/director/review.ts';
import type { SourceMap } from '../../src/director/source.ts';
import { line, mapOf, music, photo, planOf, video } from '../support/director.ts';

const compile = (plan: Plan, sources: SourceMap): Compiled => compilePlan(planSchema.parse(plan), { sources });
const remarksOf = (plan: Plan, sources: SourceMap) => filmReport(plan, compile(plan, sources)).remarks.join('\n');
const db = (gain: number) => 20 * Math.log10(gain);

describe('how loud everything is', () => {
  const talk = video('V1', { lines: [line(4, 'bir iki üç dört beş altı yedi sekiz')], speech: -30, room: -60 });
  const song = music('S1');
  const plan = planOf([{ source: 'V1', out: 10 }], { music: [{ id: 'song', source: 'S1' }] });

  it('follows volumes, ducking and fades like the real mix', () => {
    const mix = new Mix(compile(plan, mapOf(talk, song)));
    // The voice is brought to −20 dB, the music to −20 dB and down to 0.3 below the voice.
    const [voice, quieter] = mix.layers(4.4 * 25, 6.5 * 25);
    expect(voice).toMatchObject({ id: 's1', level: expect.closeTo(-20, 0) });
    expect(quieter).toMatchObject({ id: 'song', level: expect.closeTo(-20 + db(0.3), 0) });
    const [alone] = mix.layers(1 * 25, 3 * 25);
    expect(alone).toMatchObject({ id: 'song', level: expect.closeTo(-20, 0) });
    expect(mix.total(1 * 25, 3 * 25)).toBeCloseTo(alone!.level, 0);
    expect(mix.layers(0.6 * 25, 3 * 25).map(({ id }) => id)).toContain('song');
  });

  it('finds the stretches in which nothing can be heard', () => {
    const quiet = planOf([{ source: 'V1', in: 4, out: 7.1 }, { source: 'P1', out: 3 }]);
    const compiled = compile(quiet, mapOf(talk, photo('P1')));
    const { start, end } = compiled.shots[1]!;
    const [silence, ...others] = new Mix(compiled).silences(end, 15);
    expect(others).toEqual([]);
    expect(silence!.until).toBe(end);
    // There are ten samples in a second.
    expect(Math.abs(silence!.from - start)).toBeLessThanOrEqual(2);
  });
});

describe('sound that does not fit', () => {
  it('says which voice is drowned, by how much and by what', () => {
    const loud = video('V2', { level: () => -20 });
    const talk = video('V1', { lines: [line(1, 'bir iki üç dört beş')] });
    const plan = planOf([{ source: 'V2', out: 8, volume: 2 }], {
      sounds: [{ id: 'voice', source: 'V1', in: 0.8, seconds: 3, start: { shot: 's1', second: 2 } }],
    });
    expect(remarksOf(plan, mapOf(talk, loud))).toMatch(/voice: the voice is .* the rest, mostly s1, so it is hard to understand/);
    const fixed = { ...plan, shots: [{ ...plan.shots[0]!, duck: 0.1 }] };
    expect(remarksOf(fixed, mapOf(talk, loud))).not.toMatch(/hard to understand/);
  });

  it('names cuts at which the sound jumps', () => {
    const plan = planOf([
      { source: 'V1', in: 1, out: 4 },
      { source: 'V2', in: 1, out: 4, volume: 2 },
    ]);
    const sources = mapOf(video('V1', { level: () => -55 }), video('V2', { level: () => -14 }));
    expect(remarksOf(plan, sources)).toMatch(/s2: the sound gets \d+ dB louder at this cut/);
  });
});

describe('pictures that do not fill the frame', () => {
  const half = { x: 0, y: 0, width: 1, height: 0.5 };
  const other = { x: 0, y: 0.5, width: 1, height: 0.5 };
  const split = (change: object): Plan =>
    planOf([{ source: 'V1', out: 4, box: half }], {
      format: { aspect: '9:16', fps: 25 },
      background: '#F5A31A',
      overlays: [{ id: 'low', source: 'V2', in: 1, start: { shot: 's1' }, why: '', box: other, ...change }],
    });
  const sources = mapOf(video('V1'), video('V2'));

  it('are fine while the frame is covered', () => {
    expect(remarksOf(split({ until: { shot: 's1' } }), sources)).not.toMatch(/background/);
  });

  it('let the background flash up while a neighbour fades in or is over', () => {
    expect(remarksOf(split({ until: { shot: 's1' }, fadeIn: 0.2 }), sources)).toMatch(/s1: the background can be seen from 0\.00 to 0\.20, because low is still fading in/);
    expect(remarksOf(split({ out: 4.6 }), sources)).toMatch(/s1: the background can be seen from 3\.60 to 4\.00, because low is over/);
  });

  it('may leave a frame around them, when it is always there', () => {
    const plan = planOf([{ source: 'V1', out: 4, box: { x: 0.1, y: 0.3, width: 0.8, height: 0.3 } }]);
    expect(remarksOf(plan, sources)).not.toMatch(/background/);
  });

  it('are named once when they are enlarged too much', () => {
    const small = mapOf(video('V1', { width: 640, height: 360 }));
    const plan = planOf([{ source: 'V1', out: 2 }, { source: 'V1', in: 4, out: 6, zoom: 2 }]);
    const remarks = remarksOf(plan, small);
    expect(remarks.match(/enlarged/g)).toHaveLength(1);
    expect(remarks).toMatch(/most pictures: enlarged more than 2\.5 times, so soft\. The most is 6 times in s2/);
  });
});

describe('titles', () => {
  const sources = mapOf(video('V1'));
  const withTitles = (...titles: Array<{ text: string } & Record<string, unknown>>) =>
    planOf([{ source: 'V1', out: 10 }], { titles: titles.map((title, index) => ({ id: `t${index + 1}`, start: { shot: 's1' }, ...title })) as Plan['titles'] });

  it('stay until the end, or clearly go before it', () => {
    expect(remarksOf(withTitles({ text: 'Son', start: { shot: 's1', second: 7 }, seconds: 2.8 }), sources)).toMatch(/t1: goes 0\.20 s before the film ends/);
    expect(remarksOf(withTitles({ text: 'Son', start: { shot: 's1', second: 7 }, until: { shot: 's1' } }), sources)).not.toMatch(/t1/);
  });

  it('overlap only when their letters do', () => {
    const above = { text: 'Üstteki başlık', y: 0.4, size: 0.1, seconds: 3 };
    expect(remarksOf(withTitles(above, { text: 'Alttaki', y: 0.45, size: 0.1, seconds: 3 }), sources)).toMatch(/are on screen together and probably overlap/);
    expect(remarksOf(withTitles(above, { text: 'Alttaki', y: 0.6, size: 0.1, seconds: 3 }), sources)).not.toMatch(/overlap/);
    // One takes the place of the other.
    const after = { text: 'Alttaki', y: 0.4, size: 0.1, seconds: 3, start: { shot: 's1', second: 2.9 } };
    expect(remarksOf(withTitles(above, after), sources)).not.toMatch(/overlap/);
  });

  it('count words and not signs', () => {
    expect(remarksOf(withTitles({ text: '3 – 2', seconds: 1 }), sources)).not.toMatch(/too short/);
    expect(remarksOf(withTitles({ text: 'Bunu bir saniyede kimse okuyamaz', seconds: 1 }), sources)).toMatch(/too short to read 5 words/);
  });
});

describe('remarks that were made before', () => {
  it('are only named again', () => {
    const plan = planOf([{ source: 'V1', out: 4 }, { source: 'V1', in: 2, out: 5 }]);
    const compiled = compile(plan, mapOf(video('V1')));
    const first = filmReport(plan, compiled);
    expect(first.text).toMatch(/Worth a look:\n- s2 repeats 2 s of V1/);
    const second = filmReport(plan, compiled, { known: new Set(first.remarks) });
    expect(second.text).not.toMatch(/Worth a look/);
    expect(second.text).toMatch(/Said before and still so: s2 repeats 2 s of V1/);
  });
});

describe('loudness of the footage', () => {
  const sound = video('V1', { level: (second) => (second < 0.3 ? -8 : second > 6 && second < 6.6 ? -15 : second > 12 && second < 13 ? -20 : -40) }).analysis!.sound!;

  it('has its loud moments where something happens, and not at the click of the button', () => {
    expect(loudMoments(sound, 0, 20).map(Math.round)).toEqual([6, 12]);
    expect(loudMoments(sound, 8, 20)).toHaveLength(1);
    expect(loudMoments(sound, 14, 20)).toEqual([]);
  });

  it('is written down by the second', () => {
    expect(describeLoudness(sound, 5, 8)).toBe('loudness in dB from 5.0 on, one value for every second: -40 -17 -40');
    expect(describeLoudness(sound, 0, 20).split(' ')).toHaveLength(20 + 11);
  });

  it('is not taken for silence when nobody could listen', () => {
    const source = video('V1');
    expect(hearingNote({ ...source, listening: null }).join()).toMatch(/not known what can be heard/);
    expect(hearingNote(video('V1', { hasAudio: false }))).toEqual(['It has no sound.']);
    const mumbled = { ...source, listening: { ...source.listening!, events: [{ name: 'Speech', start: 1, end: 4, certainty: 0.6 }] } };
    expect(hearingNote(mumbled).join()).toMatch(/words could not be understood/);
    expect(hearingNote(video('V1', { lines: [line(1, 'merhaba')] }))).toEqual([]);
  });
});

describe('the second pair of eyes', () => {
  const sources = mapOf(video('V1', { lines: [line(1, 'merhaba dünya')], room: -30 }), video('V2', { room: -30 }), music('S1'));
  const plan = planOf([{ source: 'V1', out: 4 }, { source: 'V2', out: 3 }, { source: 'V2', in: 5, out: 8, volume: 0 }], {
    music: [{ id: 'song', source: 'S1', start: { shot: 's2' } }],
    sounds: [{ id: 'fx', source: 'impact', start: { shot: 's2' } }],
  });
  const compiled = compile(plan, sources);

  it('reads what it cannot hear', () => {
    expect(soundtrack(compiled)).toEqual([
      'The original sound of the pictures can be heard at 0.0–7.0',
      '0.0–4.0 is said: "merhaba dünya"',
      '4.0–10.0 music: "S1.mp3"',
      '4.0 sound effect: impact',
    ]);
  });

  it('speaks in seconds, and the director hears about shots', () => {
    const text = describeReview({ impression: 'A greeting.', problems: [{ second: 5.2, problem: 'It drags.', weight: 'minor' }] }, compiled);
    expect(text).toMatch(/A greeting\./);
    expect(text).toMatch(/- 5\.2 s \(s2\), minor: It drags\./);
  });
});

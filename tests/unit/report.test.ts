import { describe, expect, it } from 'vitest';
import { compilePlan, type Compiled } from '../../src/director/compile.ts';
import { describeLoudness, describePicture, hearingNote, loudMoments, pictureFacts, uprightShare } from '../../src/director/facts.ts';
import { Mix } from '../../src/director/mix.ts';
import { planSchema, type Plan } from '../../src/director/plan.ts';
import { filmReport } from '../../src/director/report.ts';
import { cutsOf, describeReview, soundtrack } from '../../src/director/review.ts';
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

  it('are only called soft when it was somebody who chose to come closer', () => {
    const small = mapOf(video('V1', { width: 640, height: 360 }));
    const plan = planOf([{ source: 'V1', out: 2 }, { source: 'V1', in: 4, out: 6, zoom: 2 }, { source: 'V1', in: 8, out: 10, zoom: 1.5 }]);
    expect(remarksOf(plan, small)).toMatch(/soft because of the zoom, which enlarges the recorded picture this many times: s2 6, s3 4\.5$/m);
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

describe('where everything lands', () => {
  const sources = mapOf(video('V1', { lines: [line(1, 'bir iki üç'), line(6.5, 'dört beş')] }), video('V2'), music('S1'));
  const plan = planOf([{ source: 'V1', out: 4 }, { source: 'V1', in: 6, out: 9.08 }, { source: 'V2', in: 3, out: 5 }], {
    overlays: [{ id: 'o1', source: 'V2', in: 1, out: 2, start: { shot: 's1', second: 3.6 }, why: '' }],
    titles: [{ id: 't1', text: 'Göç\nyolu', start: { shot: 's1', second: 1 }, seconds: 2 }],
    ...{ music: [{ id: 'song', source: 'S1' }], sounds: [{ id: 'fx', source: 'riser', start: { shot: 's2' } }], captions: {} },
  });
  const linesOf = (one: Plan) => filmReport(one, compile(one, sources)).text.split('\n');

  it('is told of all that is not a shot, too', () => {
    const lines = linesOf(plan);
    const others = lines.slice(lines.indexOf('Everything else, as film seconds:') + 1);
    expect(others.slice(0, 5)).toEqual([
      'song: 0–9.08 | S1',
      't1: 1–3 | "Göç / yolu"',
      // To the frame.
      expect.stringMatching(/^fx: [\d.]+–[\d.]+ \| riser, hits at (3\.98|4)$/),
      'o1: 3.6–4.6 | V2 1.00–2.00 | in front of s1, s2',
      'captions: 1 "bir iki üç" | 4.52 "dört beş"',
    ]);
  });

  it('only counts captions that come word by word', () => {
    expect(linesOf({ ...plan, captions: { style: { wordsAtOnce: 1 } } }).join('\n')).toMatch(/^captions: 5 of them from 1 to [\d.]+$/m);
  });

  it('says how far a cut is beside the beat, when somebody would hear it', () => {
    const lines = linesOf(plan);
    // A beat lasts half a second.
    expect(lines.find((text) => text.startsWith('s2:'))).toMatch(/starts on bar 3 beat 1/);
    expect(lines.find((text) => text.startsWith('s3:'))).toMatch(/starts 0\.08 s after bar 4 beat 3/);
    const third = (change: Record<string, unknown>) =>
      linesOf({ ...plan, shots: plan.shots.map((shot) => (shot.id === 's2' ? { ...shot, ...change } : shot)) }).find((text) => text.startsWith('s3:'));
    expect(third({ out: 9.36 })).not.toMatch(/starts/);
    expect(third({ out: 9.24 })).toMatch(/starts half a beat after bar 4 beat 3/);
    expect(third({ out: undefined, beats: 6.25 })).toMatch(/starts 0\.25 beats after bar 4 beat 3/);
  });
});

describe('fades', () => {
  const sources = mapOf(video('V1'), video('V2'));

  it('are pointed out where only one side of a cut goes dark', () => {
    expect(remarksOf(planOf([{ source: 'V1', out: 3 }, { source: 'V2', out: 3, fadeIn: 0.5 }]), sources)).toMatch(/s2: fadeIn lets the picture come out of the dark, not only the sound/);
    expect(remarksOf(planOf([{ source: 'V1', out: 3, fadeOut: 0.5 }, { source: 'V2', out: 3 }]), sources)).toMatch(/s1: fadeOut makes the picture go dark/);
    // Out of black at the start, into black at the end, and through black in between.
    const usual = planOf([{ source: 'V1', out: 3, fadeIn: 1, fadeOut: 0.4 }, { source: 'V2', out: 3, fadeIn: 0.4, fadeOut: 1 }]);
    expect(remarksOf(usual, sources)).not.toMatch(/fade/);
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

  it('is not taken for silence where words are missing', () => {
    const talk = video('V1', { duration: 40, lines: [line(35, 'bir iki üç')] });
    const events = [...talk.listening!.events, { name: 'Speech', start: 0, end: 33, certainty: 0.8 }];
    expect(hearingNote({ ...talk, listening: { ...talk.listening!, events } })).toEqual(['Somebody also seems to speak at 0–33, but the words could not be understood.']);
  });
});

describe('measured facts', () => {
  it('know the light of a stage from the light of a cellar', () => {
    const facts = pictureFacts(video('V1').analysis!.picture!, 0, 5);
    expect(describePicture({ ...facts, light: 30, bright: 200 })).toMatch(/light 30 \(dark around bright parts\)/);
    expect(describePicture({ ...facts, light: 40, bright: 90 })).toMatch(/light 40 \(dark\)/);
    expect(describePicture({ ...facts, light: 20, bright: 60 })).toMatch(/light 20 \(very dark\)/);
  });

  it('say how much of a picture an upright film shows', () => {
    expect(uprightShare({ width: 1920, height: 1080 })).toEqual(['an upright 9:16 crop shows 32% of the width']);
    expect(uprightShare({ width: 1080, height: 1920 })).toEqual([]);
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

  it('is told what sounds are when they are known', () => {
    const party = video('V2', { room: -30 });
    const events = [{ name: 'Applause', start: 0, end: 20, certainty: 0.8 }, { name: 'Horse', start: 0, end: 20, certainty: 0.45 }];
    const named = mapOf(video('V1', { room: -30 }), { ...party, listening: { ...party.listening!, events } });
    const both = planOf([{ source: 'V2', out: 3 }, { source: 'V1', out: 6 }], {
      sounds: [{ id: 'clap', source: 'V2', in: 8, seconds: 2, start: { shot: 's2', second: 1 } }, { id: 'air', source: 'V1', in: 8, seconds: 1, start: { shot: 's2', second: 4 } }],
    });
    expect(soundtrack(compile(both, named))).toEqual([
      'The original sound of the pictures can be heard at 0.0–9.0',
      '0.0–3.0 in the original sound: Applause',
      '4.0–6.0 Applause from other footage',
      '7.0–8.0 a sound from other footage',
    ]);
  });

  it('knows every change of picture, also of those in front of a shot', () => {
    const overlays: Plan['overlays'] = [
      { id: 'o1', source: 'V2', in: 1, out: 2, start: { shot: 's1', second: 1 }, why: '' },
      { id: 'o2', source: 'V2', in: 1, out: 2, start: { shot: 's1', second: 2.5 }, why: '', box: { x: 0.6, y: 0.1, width: 0.3, height: 0.3 } },
    ];
    expect(cutsOf(compile({ ...plan, overlays }, sources)).map((frame) => frame / 25)).toEqual([1, 2, 4, 7]);
  });

  it('speaks in seconds, and the director hears about shots', () => {
    const text = describeReview({ impression: 'A greeting.', problems: [{ second: 5.2, problem: 'It drags.', weight: 'minor' }] }, compiled);
    expect(text).toMatch(/A greeting\./);
    expect(text).toMatch(/- 5\.2 s \(s2\), minor: It drags\./);
  });
});

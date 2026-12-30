import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { captionCues } from '../../src/core/captions.ts';
import { clipEnd, documentDuration, documentSchema, type AudioClip, type TextClip, type VideoClip } from '../../src/core/document.ts';
import { compilePlan, PlanProblems, type Compiled } from '../../src/director/compile.ts';
import { planSchema, withoutNulls, type Plan } from '../../src/director/plan.ts';
import { filmReport } from '../../src/director/report.ts';
import { soundtrack } from '../../src/director/review.ts';
import type { SourceMap } from '../../src/director/source.ts';
import { snapIn, snapOut, tighten } from '../../src/director/speech-cuts.ts';
import { line, mapOf, music, photo, planOf, video } from '../support/director.ts';

const V1 = video('V1');
const V2 = video('V2', { width: 1080, height: 1920 });

function compile(plan: Plan, sources: SourceMap = mapOf(V1, V2)): Compiled {
  // Everything the director may write has to survive its own schema.
  return compilePlan(planSchema.parse(plan), { sources });
}

function problemsOf(plan: Plan, sources: SourceMap = mapOf(V1, V2)): string[] {
  try {
    compile(plan, sources);
  } catch (error) {
    if (error instanceof PlanProblems) return error.problems;
    throw error;
  }
  return [];
}

const mainOf = ({ document }: Compiled) => document.tracks.findLast((track) => track.kind === 'video')!.clips as VideoClip[];
const audioOf = ({ document }: Compiled) =>
  document.tracks.filter((track) => track.kind === 'audio').flatMap((track) => track.clips as AudioClip[]);

describe('laying shots', () => {
  it('puts them back to back in whole frames', () => {
    const compiled = compile(
      planOf([
        { source: 'V1', in: 1, out: 3 },
        { source: 'V2', in: 0.5, out: 2.1, speed: 2 },
        { source: 'blank', out: 1 },
      ]),
    );
    const main = mainOf(compiled);
    expect(main.map(({ start, duration }) => [start, duration])).toEqual([[0, 50], [50, 20], [70, 25]]);
    expect(main[0]!.sourceStart).toBe(25);
    expect(main[1]!.sourceStart).toBe(12.5);
    expect(main[2]!.kind).toBe('text');
    expect(documentDuration(compiled.document)).toBe(95);
    expect(Object.values(compiled.items)).toEqual(expect.arrayContaining(['s1', 's2', 's3']));
  });

  it('gives the same document for the same plan', () => {
    const plan = planOf([{ source: 'V1', out: 3 }, { source: 'V2', in: 2, out: 4 }]);
    expect(compile(plan).document).toEqual(compile(plan).document);
  });

  it('never plays past the last frame of a source', () => {
    const short = video('V3', { duration: 2.03 });
    const [clip] = mainOf(compile(planOf([{ source: 'V3', in: 1, out: 2.4 }]), mapOf(short)));
    expect(clip!.sourceStart + clip!.duration).toBeLessThanOrEqual(50);
  });

  it('names every problem at once, with the shot it is about', () => {
    const problems = problemsOf(
      planOf([
        { id: 'a', source: 'V1', in: 5, out: 4 },
        { id: 'b', source: 'V7', out: 2 },
        { id: 'c', source: 'V1', in: 18, out: 25 },
        { id: 'd', source: 'V1', in: 2 },
        { id: 'd', source: 'V1', beats: 4 },
      ]),
    );
    expect(problems).toHaveLength(6);
    expect(problems.join('\n')).toMatch(/a: out .*b: there is no source "V7".*c: ends at 25\.00, but V1 is only 20\.00 s long/s);
    expect(problems.join('\n')).toMatch(/d: this id is used twice/);
    expect(problems.join('\n')).toMatch(/d: no music with a steady beat/);
  });
});

describe('cutting to music', () => {
  const song = music('S1', { tempo: 128, first: 0.31 });

  it('ends every shot on a beat and never drifts', () => {
    const plan = planOf(
      Array.from({ length: 24 }, () => ({ source: 'V1', in: 2, beats: 4 })),
      { music: [{ id: 'song', source: 'S1', in: 0.31 }] },
    );
    const main = mainOf(compile(plan, mapOf(V1, song)));
    for (const [index, clip] of main.entries()) {
      expect(Math.abs(clip.start - index * 4 * (60 / 128) * 25)).toBeLessThanOrEqual(0.51);
    }
  });

  it('gets back to the beat after a shot with a length of its own', () => {
    const plan = planOf(
      [
        { source: 'V1', out: 1.1 },
        { source: 'V1', in: 3, beats: 4 },
      ],
      { music: [{ id: 'song', source: 'S1' }] },
    );
    const steady = music('S1', { tempo: 120 });
    const main = mainOf(compile(plan, mapOf(V1, steady)));
    // 1.1 s is nearest to beat 2, so four beats later is 3 s.
    expect(clipEnd(main[1]!)).toBe(75);
  });

  it('starts counting where music starts that is tied to a shot', () => {
    const plan = planOf(
      [
        { source: 'V1', out: 1.3 },
        { source: 'V1', in: 3, beats: 2 },
      ],
      { music: [{ id: 'song', source: 'S1', start: { shot: 's2' } }] },
    );
    const compiled = compile(plan, mapOf(V1, music('S1', { tempo: 120 })));
    const main = mainOf(compiled);
    expect([main[1]!.start, main[1]!.duration]).toEqual([33, 25]);
    expect(audioOf(compiled)[0]!.start).toBe(33);
  });

  it('refuses beats that nobody can rely on', () => {
    const plan = planOf([{ source: 'V1', beats: 4 }], { music: [{ id: 'song', source: 'S1' }] });
    expect(problemsOf(plan, mapOf(V1, music('S1', { confidence: 0.1 }))).join()).toMatch(/no music with a steady beat/);
  });
});

describe('footage of people who talk', () => {
  const talk = video('V3', {
    lines: [line(2, 'bir iki üç dört beş'), line(6, 'altı yedi sekiz'), line(12, 'dokuz on', 0.4)],
    speech: -32,
  });
  const { words } = talk.listening!.lines[0]!;

  it('moves cuts out of words, to the nearest edge', () => {
    expect(snapIn(words, 2.05)).toBeCloseTo(1.9);
    expect(snapIn(words, 2.25)).toBeCloseTo(2.35);
    expect(snapIn(words, 1)).toBe(1);
    expect(snapOut(words, 3.85)).toBeCloseTo(4.06);
    expect(snapOut(words, 3.66)).toBeCloseTo(3.55);
    expect(snapOut(words, 5)).toBe(5);
  });

  it('does so for shots that can be heard, and says it', () => {
    const plan = planOf([
      { source: 'V3', in: 2.05, out: 3.85 },
      { source: 'V3', in: 6.1, out: 7, exact: true },
      { source: 'V3', in: 2.05, out: 3.85, volume: 0 },
    ]);
    const { shots } = compile(plan, mapOf(talk));
    expect(shots[0]!.pieces[0]).toMatchObject({ from: expect.closeTo(1.9), to: expect.closeTo(4.06) });
    expect(shots[0]!.notes.join()).toMatch(/in moved from 2\.05 to 1\.90/);
    expect(shots[1]!.pieces[0]).toMatchObject({ from: 6.1, to: 7 });
    expect(shots[2]!.pieces[0]).toMatchObject({ from: 2.05, to: 3.85 });
  });

  it('leaves a cut alone when the source plays on', () => {
    const plan = planOf([
      { source: 'V3', in: 1, out: 2.65 },
      { source: 'V3', in: 2.65, out: 5, zoom: 1.2 },
    ]);
    const main = mainOf(compile(plan, mapOf(talk)));
    expect(main[1]!.sourceStart).toBe(main[0]!.sourceStart + main[0]!.duration);
  });

  it('takes pauses out, but nothing that may be speech', () => {
    expect(tighten(talk, [1, 8], 0.2)).toEqual([
      [expect.closeTo(1.9), expect.closeTo(4)],
      [expect.closeTo(5.9), expect.closeTo(7.2)],
    ]);
    // The last line is uncertain. It stays, because it may matter.
    expect(tighten(talk, [6, 13], 0.2).at(-1)).toEqual([expect.closeTo(11.9), expect.closeTo(12.8)]);
  });

  it('hides jumps by moving closer, and keeps titles on their word', () => {
    const plan = planOf([{ source: 'V3', in: 1, out: 8, tighten: 0.2, punch: 0.15 }], {
      titles: [{ id: 't1', text: 'altı', start: { shot: 's1', second: 6 }, seconds: 1 }],
    });
    const compiled = compile(plan, mapOf(talk));
    const main = mainOf(compiled);
    expect(main.map(({ layout }) => layout.scale)).toEqual([1, 1.15]);
    const title = compiled.document.tracks[0]!.clips[0] as TextClip;
    // 0.1 s after the start of the second piece.
    expect(title.start - main[1]!.start).toBeCloseTo(2, -1);
  });

  it('brings a quiet voice to the usual level, and keeps what is silent silent', () => {
    const plan = planOf([{ source: 'V3', in: 1.9, out: 4 }, { source: 'V3', in: 5.9, out: 7.2, volume: 0 }]);
    const [heard, silent] = mainOf(compile(plan, mapOf(talk)));
    expect(heard!.volume).toBeCloseTo(10 ** (12 / 20), 1);
    expect(silent).toMatchObject({ muted: true });
  });

  it('lets sound start before its picture and go on after it', () => {
    const plan = planOf([
      { source: 'V1', out: 3 },
      { source: 'V3', in: 6, out: 6.7, soundLead: 0.8, soundTail: 0.6 },
      { source: 'V1', in: 5, out: 8 },
    ]);
    const compiled = compile(plan, mapOf(V1, talk));
    const [lead, tail] = audioOf(compiled);
    const shot = mainOf(compiled)[1]!;
    expect(clipEnd(lead!)).toBe(shot.start);
    expect(lead!.sourceStart + lead!.duration).toBe(shot.sourceStart);
    expect(tail!.start).toBe(clipEnd(shot));
    expect(tail!.sourceStart).toBe(shot.sourceStart + shot.duration);
  });
});

describe('pictures in front of the shots', () => {
  it('uses as few tracks as possible, with titles on top', () => {
    const plan = planOf([{ source: 'V1', out: 10 }], {
      overlays: [
        { id: 'o1', source: 'V2', in: 1, out: 4, start: { shot: 's1', second: 1 }, why: 'Deneme.' },
        { id: 'o2', source: 'V2', in: 6, out: 8, start: { shot: 's1', second: 5 }, why: 'Deneme.' },
        { id: 'o3', source: 'P1', out: 4, start: { shot: 's1', second: 3 }, why: 'Deneme.' },
      ],
      titles: [{ id: 't1', text: 'Başlık', start: { shot: 's1' }, seconds: 3, y: 0.8 }],
    });
    const compiled = compile(plan, mapOf(V1, V2, photo('P1')));
    const tracks = compiled.document.tracks.filter((track) => track.kind === 'video');
    expect(tracks.map((track) => track.clips.map((clip) => compiled.items[clip.id]))).toEqual([['t1'], ['o3'], ['o1', 'o2'], ['s1']]);
    expect(tracks[2]!.clips[0]).toMatchObject({ kind: 'video', muted: true, start: 25, duration: 75 });
    expect((tracks[0]!.clips[0] as TextClip).layout.y).toBeCloseTo(0.3);
  });

  it('places titles in the visible picture, not on the bars', () => {
    const plan = planOf([{ source: 'V1', out: 5 }], {
      titles: [{ id: 't1', text: 'Üst', start: { shot: 's1' }, seconds: 3, y: 0 }],
      look: { letterbox: 2.39 },
    });
    const title = compile(plan).document.tracks[0]!.clips[0] as TextClip;
    expect((title.layout.y + 0.5) * 1080).toBeCloseTo((1080 - 1920 / 2.39) / 2, 0);
  });

  it('shortens what would outlast the film, and refuses what starts after it', () => {
    const plan = planOf([{ source: 'V1', out: 4 }], {
      titles: [{ id: 't1', text: 'Son', start: { shot: 's1', second: 3 }, seconds: 5 }],
    });
    const compiled = compile(plan);
    expect(clipEnd(compiled.document.tracks[0]!.clips[0]!)).toBe(100);
    expect(compiled.notes.join()).toMatch(/t1: is 4\.00 s shorter than planned/);
    expect(problemsOf({ ...plan, titles: [{ ...plan.titles![0]!, start: { shot: 's9' } }] }).join()).toMatch(/no shot "s9"/);
  });
});

describe('music and sounds', () => {
  it('goes down under speech, fades away with the film, and is as loud as usual', () => {
    const plan = planOf([{ source: 'V1', out: 10 }], {
      music: [{ id: 'song', source: 'S1' }],
      sounds: [{ id: 'voice', source: 'V2', in: 2, seconds: 3, start: { shot: 's1', second: 4 } }],
    });
    const [voice, song] = audioOf(compile(plan, mapOf(V1, V2, music('S1'))));
    expect(song).toMatchObject({ duck: 0.3, duration: 250, fadeOut: 38 });
    expect(song!.volume).toBeCloseTo(10 ** (-8 / 20), 1);
    // What is cut off in the middle ends softly.
    expect(voice).toMatchObject({ start: 100, duration: 75, duck: 1, fadeOut: 2, sourceStart: 50 });
  });
});

describe('what is tied to the end of a shot', () => {
  const three = [
    { source: 'V1', out: 2 },
    { source: 'V1', in: 5, out: 8 },
    { source: 'V2', out: 4 },
  ];

  it('stays exactly that long, whatever happens to the shots', () => {
    const plan = planOf(three, {
      titles: [{ id: 't1', text: 'Kalır', start: { shot: 's1', second: 1 }, until: { shot: 's2' } }],
      overlays: [{ id: 'o1', source: 'V2', in: 1, start: { shot: 's2' }, until: { shot: 's2' }, why: '', box: { x: 0, y: 0.5, width: 1, height: 0.5 } }],
      sounds: [{ id: 'x1', source: 'V2', in: 1, start: { shot: 's1' }, until: { shot: 's2', second: 6 } }],
    });
    const lengthOf = (compiled: Compiled, id: string) => {
      const clip = compiled.document.tracks.flatMap((track) => track.clips).find((one) => compiled.items[one.id] === id)!;
      return [clip.start, clipEnd(clip)];
    };
    const compiled = compile(plan);
    expect([lengthOf(compiled, 't1'), lengthOf(compiled, 'o1'), lengthOf(compiled, 'x1')]).toEqual([[25, 125], [50, 125], [0, 75]]);
    expect(compiled.overlays).toMatchObject([{ from: 1, to: 4, start: 50, end: 125 }]);
    const longer = compile({ ...plan, shots: plan.shots.map((shot) => (shot.id === 's2' ? { ...shot, out: 9 } : shot)) });
    expect([lengthOf(longer, 't1'), lengthOf(longer, 'o1'), lengthOf(longer, 'x1')]).toEqual([[25, 150], [50, 150], [0, 75]]);
  });

  it('needs footage that is long enough, and only one kind of end', () => {
    const overlay = { id: 'o1', source: 'V2', in: 18.5, start: { shot: 's2' }, until: { shot: 's2' }, why: '' };
    expect(problemsOf(planOf(three, { overlays: [overlay] })).join()).toMatch(/o1: needs 3\.00 s of V2 from 18\.50 on to stay until then, but it ends at 20\.00/);
    expect(problemsOf(planOf(three, { overlays: [{ ...overlay, in: 1, out: 3 }] })).join()).toMatch(/o1: give either out or until/);
    const title = { id: 't1', text: 'Yazı', start: { shot: 's2' } };
    expect(problemsOf(planOf(three, { titles: [title] })).join()).toMatch(/t1: give either seconds or until/);
    expect(problemsOf(planOf(three, { titles: [{ ...title, until: { shot: 's1' } }] })).join()).toMatch(/t1: ends before it starts/);
    expect(problemsOf(planOf(three, { titles: [{ ...title, until: { shot: 's7' } }] })).join()).toMatch(/t1: there is no shot "s7" to end with/);
    const sound = { id: 'x1', source: 'V2', start: { shot: 's2' }, until: { shot: 's1' } };
    expect(problemsOf(planOf(three, { sounds: [sound] })).join()).toMatch(/x1: ends before it starts/);
  });

  it('lets titles go softly, except where they change in place or the film ends', () => {
    const titles = [
      { id: 't1', text: '1 – 0', start: { shot: 's1' }, until: { shot: 's1' }, animation: 'none' as const },
      { id: 't2', text: 'Ortada', start: { shot: 's2' }, seconds: 2 },
      { id: 't3', text: 'Son', start: { shot: 's3' }, until: { shot: 's3' } },
    ];
    const plan = planOf(three, { titles });
    const fadesOf = (compiled: Compiled) =>
      Object.fromEntries(compiled.document.tracks.flatMap((track) => track.clips).flatMap((clip) => (clip.kind === 'text' ? [[compiled.items[clip.id], clip.fadeOut]] : [])));
    expect(fadesOf(compile(plan))).toEqual({ t1: 0, t2: 8, t3: 0 });
    // Together with the last picture.
    const fading = { ...plan, shots: plan.shots.map((shot) => (shot.id === 's3' ? { ...shot, fadeOut: 1 } : shot)) };
    expect(fadesOf(compile(fading))).toMatchObject({ t3: 25 });
  });
});

describe('sound effects', () => {
  it('hit on the moment they belong to', () => {
    const plan = planOf([{ source: 'V1', out: 3 }, { source: 'V1', in: 6, out: 9 }], {
      sounds: [
        { id: 'up', source: 'riser', start: { shot: 's2' } },
        { id: 'late', source: 'riser', start: { shot: 's1', second: 1 } },
        { id: 'hit', source: 'impact', start: { shot: 's2' } },
      ],
    });
    const compiled = compile(plan);
    const at = (id: string) => audioOf(compiled).find((clip) => compiled.items[clip.id] === id)!;
    const { hit } = compiled.sources.get('riser')!;
    expect(at('up').start).toBe(75 - Math.round(hit! * 25));
    // There is not enough film before it, so its beginning is skipped.
    expect(at('late').start).toBe(0);
    expect(Math.abs(at('late').sourceStart - (hit! - 1) * 25)).toBeLessThanOrEqual(1);
    expect(at('hit')).toMatchObject({ start: 75, volume: 1 });
    expect(compiled.sources.get('riser')!.assetId).toBe(at('up').assetId);
  });

  it('are known by name only', () => {
    expect(problemsOf(planOf([{ source: 'V1', out: 3 }], { sounds: [{ id: 'x', source: 'explosion' }] })).join()).toMatch(/x: there is no source "explosion"/);
    expect(problemsOf(planOf([{ source: 'whoosh', out: 1 }])).join()).toMatch(/s1: whoosh has no picture/);
  });
});

describe('sound of pictures at another speed', () => {
  const plain = [{ source: 'V1', in: 2, out: 4, speed: 0.5 }, { source: 'V1', in: 6, out: 9 }];

  it('plays at its own pace, around the middle of the moment', () => {
    const compiled = compile(planOf(plain));
    const [slow, normal] = mainOf(compiled);
    expect([slow!.muted, normal!.muted]).toEqual([true, false]);
    // Four seconds on the timeline, around second 3 of the source.
    expect(audioOf(compiled)).toMatchObject([{ start: 0, duration: 100, sourceStart: 25, speed: 1, muted: false }]);
  });

  it('stays with the picture where somebody speaks, or where the plan says so', () => {
    const talk = video('V1', { lines: [line(2.2, 'bir iki üç dört')] });
    expect(audioOf(compile(planOf(plain), mapOf(talk)))).toEqual([]);
    expect(audioOf(compile(planOf([{ ...plain[0]!, naturalSound: false }])))).toEqual([]);
    expect(audioOf(compile(planOf([{ ...plain[1]!, speed: 0.9, naturalSound: true }])))).toHaveLength(1);
  });

  it('never needs more sound than there is', () => {
    const short = video('V1', { duration: 1.5 });
    const [clip] = audioOf(compile(planOf([{ source: 'V1', out: 1.5, speed: 0.25 }]), mapOf(short)));
    expect(clip!.sourceStart + clip!.duration).toBeLessThanOrEqual(37);
  });
});

describe('captions', () => {
  const talk = video('V3', {
    lines: [
      line(1, 'Bugün buraya geldik, çünkü bu yolun sonunda bizi bekleyen küçük bir köy var ve orada herkes birbirini tanıyor.'),
      line(12, 'Belirsiz bir cümle.', 0.4),
      line(15, 'Kısa.'),
    ],
  });
  const whole = planOf([{ source: 'V3', out: 20 }], { captions: {} });

  it('splits long lines at the best places and leaves out what is not certain', () => {
    const compiled = compile(whole, mapOf(talk));
    const texts = captionCues(compiled.document).map((cue) => cue.words.map((word) => word.text).join(' '));
    expect(texts.join(' ')).toBe(`${talk.listening!.lines[0]!.words.map((word) => word.text).join(' ')} Kısa.`);
    expect(Math.max(...texts.map((text) => text.length))).toBeLessThanOrEqual(84);
    expect(compiled.notes.join()).toMatch(/not certain what was said: V3 line 2/);
  });

  it('takes the wording of the plan, and only that for translations', () => {
    const corrected = compile({ ...whole, captions: { lines: [{ source: 'V3', line: 2, text: 'Belirli bir cümle.' }] } }, mapOf(talk));
    expect(corrected.document.captions!.lines.map(({ text }) => text)).toContain('Belirli bir cümle.');
    const translated = compile(
      { ...whole, captions: { translated: true, lines: [{ source: 'V3', line: 3, text: 'A short one.' }] } },
      mapOf(talk),
    );
    expect(translated.document.captions!.lines).toMatchObject([{ text: 'A short one.', times: [] }]);
    expect(translated.notes.join()).toMatch(/no translation for V3 line 1/);
    expect(problemsOf({ ...whole, captions: { lines: [{ source: 'V3', line: 9, text: 'x' }] } }, mapOf(talk)).join()).toMatch(/there is no line 9/);
  });
});

describe('the report', () => {
  it('says where everything lies and what does not look intended', () => {
    const talk = video('V3', { duration: 8, lines: [line(1, 'merhaba dünya nasılsın')], cuts: [5] });
    const plan = planOf(
      [
        { source: 'V3', out: 3 },
        { source: 'V3', in: 2, out: 8, transition: { kind: 'dissolve', seconds: 1 } },
        { source: 'V1', in: 0, out: 2, transition: { kind: 'dissolve', seconds: 1 } },
        { source: 'V1', in: 4, out: 6, speed: 0.25 },
        { source: 'blank', out: 2 },
      ],
      { titles: [{ id: 't1', text: 'Bu yazıyı bu kadar kısa sürede kimse okuyamaz', start: { shot: 's1' }, seconds: 1 }] },
    );
    const sources = mapOf(V1, talk);
    const report = filmReport(plan, compile(plan, sources), { wanted: 30 }).text;
    expect(report).toMatch(/^The film is 20\.9 s long, asked for: 30 s\. 5 shots/);
    expect(report).toMatch(/s1: 0–3 \| V3 0\.00–3\.00 \| light 110, sharp 60, steady/);
    expect(report).toMatch(/says: "merhaba dünya nasılsın"/);
    expect(report).toMatch(/the source itself cuts at 5\.00/);
    expect(report).toMatch(/in moved from 2\.00 to 2\.10/);
    expect(report).toMatch(/s2 repeats 0\.9 s of V3 that s1 shows already/);
    expect(report).toMatch(/s3: the dissolve is not possible here/);
    expect(report).toMatch(/s4: V1 was recorded with 30 pictures per second, so speed 0\.25 leaves 7\.5 and stutters/);
    expect(report).toMatch(/t1: 1 s are too short to read 8 words/);
    expect(report).toMatch(/nothing can be heard from 18\.9 to 20\.9/);
  });
});

describe('any plan', () => {
  const sources = mapOf(
    video('V1', { lines: [line(2, 'bir iki üç'), line(9, 'dört beş')], cuts: [1.5, 3.21] }),
    video('V2', { width: 720, height: 1280, duration: 7, hasAudio: false }),
    photo('P1'),
    music('S1'),
  );
  const optional = <T,>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined });
  const unit = fc.double({ min: 0, max: 1, noNaN: true });
  const point = fc.record({ x: unit, y: unit });
  const moment = fc.double({ min: 0, max: 7, noNaN: true });
  const sighting = fc.record({ second: moment, x: unit, y: unit, width: unit, height: unit, main: point });
  /** Mostly things that exist, so most plans are possible. */
  const rarely = <T,>(value: T) => fc.oneof({ weight: 8, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.constant(value) });
  const anchor = fc.record({ shot: fc.constantFrom('s1', 's1', 's1', 's2'), second: rarely(0.5) });
  const ending = fc.record({ shot: fc.constantFrom('s2', 's2', 's2', 's1'), second: rarely(3) });
  const overlay = fc
    .record({
      source: fc.constantFrom('V1', 'V2', 'P1'),
      in: optional(fc.constantFrom(0, 1.3)),
      out: optional(fc.constantFrom(2, 5)),
      until: optional(ending),
      start: anchor,
      fadeIn: optional(fc.constantFrom(0.2, 4)),
      box: optional(fc.constant({ x: 0, y: 0.5, width: 1, height: 0.5 })),
      speed: optional(fc.constantFrom(0.5, 2)),
    })
    .map(({ out, until, ...rest }) => ({ ...rest, ...(until ? { until } : { out: out ?? 3 }) }));
  const sound = fc.record({ source: fc.constantFrom('V1', 'whoosh', 'riser', 'ding'), start: optional(anchor), until: optional(ending), in: rarely(0.2) });
  const shot = fc
    .record({
      source: fc.oneof({ weight: 30, arbitrary: fc.constantFrom('V1', 'V2', 'P1', 'blank') }, { weight: 1, arbitrary: fc.constant('V9') }),
      in: fc.double({ min: 0, max: 5, noNaN: true }),
      length: fc.double({ min: 0.05, max: 4, noNaN: true }),
      beats: optional(fc.integer({ min: 1, max: 6 })),
      speed: optional(fc.constantFrom(0.5, 1, 1.7)),
      tighten: optional(fc.constantFrom(0.1, 0.5)),
      punch: optional(fc.constantFrom(0, 0.2)),
      transition: optional(fc.record({ kind: fc.constantFrom('dissolve', 'black', 'whip') })),
      soundLead: optional(fc.constantFrom(0.5, 3)),
      soundTail: optional(fc.constantFrom(0.5, 3)),
      fadeIn: optional(fc.constantFrom(0.2, 9)),
      fadeOut: optional(fc.constantFrom(0.2, 9)),
      fit: optional(fc.constantFrom('fill', 'whole', 'blur')),
      zoom: optional(fc.constantFrom(1, 1.4)),
      move: optional(fc.record({ kind: fc.constantFrom('in', 'out', 'left', 'right', 'up', 'down') })),
      focus: optional(point),
      path: optional(fc.array(fc.record({ second: moment, x: unit, y: unit, zoom: optional(fc.constantFrom(1, 2)) }), { minLength: 1, maxLength: 4 })),
      naturalSound: optional(fc.boolean()),
      box: optional(fc.constant({ x: 0, y: 0, width: 1, height: 0.5 })),
    })
    .map(({ length, beats, tighten: longest, ...rest }) => ({
      ...rest,
      ...(beats === undefined ? { out: Math.min(7, rest.in + length), tighten: longest } : { beats }),
    }));
  const title = fc.record({
    text: fc.constantFrom('Bir', 'İki satır\nolan başlık'),
    start: fc.record({ shot: fc.constantFrom('s1', 's1', 's2') }),
    seconds: fc.double({ min: 0.2, max: 9, noNaN: true }),
  });

  it('becomes a valid document or a list of problems', () => {
    let documents = 0;
    const parts = fc.record({
      shots: fc.array(shot, { minLength: 2, maxLength: 6 }),
      titles: fc.array(title, { maxLength: 3 }),
      overlays: fc.array(overlay, { maxLength: 2 }),
      sounds: fc.array(sound, { maxLength: 2 }),
      hasMusic: fc.oneof({ weight: 4, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
      seen: fc.array(sighting, { maxLength: 6 }),
    });
    fc.assert(
      fc.property(parts, ({ shots, titles, overlays, sounds, hasMusic, seen }) => {
        const named = <T extends object>(letter: string, items: T[]) => items.map((one, index) => ({ id: `${letter}${index}`, ...one }));
        const plan = planSchema.parse(
          withoutNulls({
            ...planOf(shots as Array<{ source: string }>, { format: { aspect: '9:16', fps: 25 } }),
            ...{ titles: named('t', titles), overlays: named('o', overlays).map((one) => ({ ...one, why: '' })), sounds: named('x', sounds) },
            music: hasMusic ? [{ id: 'song', source: 'S1' }] : [],
            captions: {},
          }),
        );
        try {
          const compiled = compilePlan(plan, { sources, sightings: new Map([['s1', seen], ['s2', seen], ['o0', seen], ['s3', []]]) });
          documents += 1;
          documentSchema.parse(compiled.document);
          const main = mainOf(compiled);
          for (const [index, clip] of main.entries()) expect(clip.start).toBe(index === 0 ? 0 : clipEnd(main[index - 1]!));
          expect(documentDuration(compiled.document)).toBe(clipEnd(main.at(-1)!));
          filmReport(plan, compiled);
          soundtrack(compiled);
        } catch (error) {
          if (!(error instanceof PlanProblems)) throw error;
        }
      }),
      { numRuns: 1500 },
    );
    expect(documents).toBeGreaterThan(400);
  });
});

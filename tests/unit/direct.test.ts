import { beforeAll, describe, expect, it } from 'vitest';
import type { Brief } from '../../src/core/edit.ts';
import type { Claude, Content, Message } from '../../src/director/claude.ts';
import { direct, type DirectOptions } from '../../src/director/direct.ts';
import { Exhausted, Unreachable } from '../../src/director/errors.ts';
import type { Footage } from '../../src/director/footage.ts';
import type { SubjectFinder } from '../../src/director/follow.ts';
import type { Plan } from '../../src/director/plan.ts';
import type { Review } from '../../src/director/review.ts';
import type { Source } from '../../src/director/source.ts';
import type { Composition } from '../../src/music/compose.ts';
import type { Score } from '../../src/music/score.ts';
import { sharp } from '../../src/server/sharp.ts';
import { music, planOf, video } from '../support/director.ts';

/** The conversation with the model, with somebody in its place who follows a script. */

type Call = readonly [tool: string, input: Record<string, unknown>];
type Say = Call[] | { cut: Call[] } | string | Error;

const brief: Brief = { request: 'Kısa bir film yap.', aspect: null, seconds: null, captions: null, music: null };
const footageOf = (source: Source): Footage => ({ ...source, directory: '', file: null, recordedAt: null, turn: 0, observation: null });
const footage = [footageOf(video('V1')), footageOf(video('V2'))];
const SCORE = {
  ...{ title: 'Deneme', tempo: 120, meter: '4/4' },
  parts: [{ name: 'theme', instrument: 'piano' }],
  sections: [{ name: 'all', bars: 8, chords: 'C | G', play: [{ part: 'theme', notes: 'c' }] }],
};

const plan = planOf([{ source: 'V1', out: 4 }, { source: 'V2', out: 4 }]);
const withMusic: Plan = { ...plan, music: [{ id: 'song', source: 'M1' }] };
const note = 'Deneme.';
const submit = (one: unknown): Call => ['submit_plan', { note, plan: one }];
const change = (id: string, fields: object): Call => ['change_plan', { note, changes: [{ action: 'set', id, fields }] }];
const compose = (replaces?: string): Call => ['compose_music', { note, score: SCORE, ...(replaces && { replaces }) }];
const finish: Call = ['finish', { summary: 'Bitti.', decisions: ['Kısa tuttum.'] }];

let picture: Buffer;
beforeAll(async () => {
  picture = await sharp({ create: { width: 160, height: 90, channels: 3, background: '#808080' } }).jpeg().toBuffer();
});

interface Trial {
  script: Say[];
  review?: Review;
  options?: Partial<DirectOptions>;
}

/** Plays a script to its end, and tells what came back for every message of it. */
async function play({ script, review = { impression: 'Güzel.', problems: [] }, options }: Trial) {
  const answers: Array<{ text: string; hasFailed: boolean[]; pictures: number }> = [];
  const versions: Plan[] = [];
  const pieces: Composition[] = [];
  let [turn, reviews] = [0, 0];
  const claude = {
    turn: ({ messages }: { messages: Message[] }) => {
      if (turn > 0) answers.push(read(messages.at(-1)!));
      const say = script[turn++] ?? '';
      if (say instanceof Error) return Promise.reject(say);
      const calls = Array.isArray(say) ? say : typeof say === 'string' ? [] : say.cut;
      const content = [
        ...(typeof say === 'string' && say !== '' ? [{ type: 'text', text: say }] : []),
        ...calls.map(([name, input], index) => ({ type: 'tool_use', id: `call_${turn}_${index}`, name, input })),
      ];
      return Promise.resolve({ content, stop_reason: Array.isArray(say) ? 'tool_use' : typeof say === 'string' ? 'end_turn' : 'max_tokens' });
    },
    ask: () => {
      reviews += 1;
      return Promise.resolve(review);
    },
  } as unknown as Claude;
  const edit = await direct({
    ...{ claude, effort: 'low', language: 'Turkish', footage, brief, earlier: null, compositions: [], tools: { name: 'custom', ffmpeg: '', ffprobe: '', env: process.env }, signal: new AbortController().signal },
    finder: { find: () => Promise.resolve(new Map()) } as unknown as SubjectFinder,
    drawStills: (_, frames) => Promise.resolve(frames.map(() => picture)),
    compose: (score: Score, label: string) => {
      const piece = { ...music(label, { duration: 16 }), assetId: `piece${String(pieces.length + 1).padStart(7, '0')}`, directory: '', score, report: 'lasts 16 s.' };
      pieces.push(piece);
      return Promise.resolve(piece);
    },
    onNote: () => undefined,
    onWriting: () => undefined,
    onVersion: (one) => versions.push(one),
    onReview: () => undefined,
    ...options,
  });
  return { edit, answers, versions: versions.length, pieces, reviews };
}

function read({ content = [] }: Message): { text: string; hasFailed: boolean[]; pictures: number } {
  const blocks: Content[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const texts: string[] = [];
  const hasFailed: boolean[] = [];
  let pictures = 0;
  for (const block of blocks) {
    if (block.type === 'tool_result') hasFailed.push(block.is_error === true);
    const parts = block.type !== 'tool_result' ? [block] : typeof block.content === 'string' ? [{ type: 'text' as const, text: block.content }] : (block.content ?? []);
    for (const part of parts) {
      if (part.type === 'text') texts.push(part.text);
      else if (part.type === 'image') pictures += 1;
    }
  }
  return { text: texts.join('\n'), hasFailed, pictures };
}

const assetsOf = (edit: { compiled: { sounds: Array<{ source: Source }> } }) => edit.compiled.sounds.map(({ source }) => source.assetId);

describe('the conversation with the director', () => {
  it('ends with the film that was finished', async () => {
    const { edit, answers, versions, reviews } = await play({ script: [[submit(plan)], [finish]] });
    expect(answers[0]!.text).toMatch(/The film is 8 s long.*9 more versions can be built\./s);
    expect(answers[0]!.pictures).toBe(1);
    expect(edit).toMatchObject({ summary: 'Bitti.', decisions: ['Kısa tuttum.'], missing: null, compositions: [], effects: [] });
    expect([versions, reviews]).toEqual([1, 1]);
  });

  it('hands over what there is when nothing may be spent any more', async () => {
    const { edit, versions } = await play({ script: [[submit(plan)], [change('s1', { in: 30, out: 32 })], new Exhausted('Bütçe doldu.')] });
    expect(edit).toMatchObject({ plan: { shots: [{ out: 4 }, { out: 4 }] }, missing: expect.stringContaining('bütçe doldu') as string });
    expect(versions).toBe(1);

    await expect(play({ script: [new Exhausted('Bütçe doldu.')] })).rejects.toThrow('Bütçe doldu.');
    // The film from before is not what was asked for now.
    const earlier = { plan, requests: ['Kısa bir film yap.'], byHand: { changed: [], removed: [], isReordered: false, tail: null } };
    await expect(play({ script: [new Exhausted('Bütçe doldu.')], options: { earlier } })).rejects.toThrow('Bütçe doldu.');
    await expect(play({ script: [[submit(plan)], new Unreachable('Bağlantı yok.')] })).rejects.toThrow('Bağlantı yok.');
  });

  it('keeps a plan with mistakes, so only those have to be corrected', async () => {
    const wrong = { ...plan, shots: [{ ...plan.shots[0], zoom: 99 }, plan.shots[1]] };
    const { edit, answers, versions } = await play({ script: [[submit(wrong)], [change('s1', { zoom: 2 })], [finish]] });
    expect(answers[0]!.text).toMatch(/Correct them with change_plan.*shots\[s1\]\.zoom/s);
    expect(answers[0]!.hasFailed).toEqual([true]);
    expect(edit.plan.shots[0]).toMatchObject({ out: 4, zoom: 2 });
    expect(versions).toBe(1);
  });

  it('does not hand over a film that lacks the last changes', async () => {
    const { answers, edit } = await play({ script: [[submit(plan)], [change('s1', { in: 30, out: 32 })], [finish], [change('s1', { in: 1, out: 3 })], [finish]] });
    expect(answers[1]!.text).toMatch(/cannot be built from this plan yet/);
    expect(answers[2]!.text).toMatch(/Fix or undo them before you finish/);
    expect(edit.plan.shots[0]).toMatchObject({ in: 1, out: 3 });
  });

  it('comes back once with what somebody noticed', async () => {
    const review: Review = { impression: 'Bir gezi.', problems: [{ second: 5, problem: 'It drags.', weight: 'serious' }] };
    const { answers, reviews, versions } = await play({ script: [[submit(plan)], [finish], [change('s2', { out: 2 })], [finish]], review });
    expect(answers[1]!.text).toMatch(/5\.0 s \(s2\), serious: It drags\./);
    expect([reviews, versions]).toEqual([1, 2]);
  });

  it('does not run calls that arrived incomplete', async () => {
    const { answers, versions } = await play({ script: [{ cut: [submit(plan)] }, [submit(plan)], [finish]] });
    expect(answers[0]!.text).toMatch(/cut off because the message became too long/);
    expect(answers[0]!.hasFailed).toEqual([true]);
    expect(versions).toBe(1);
  });

  it('reminds somebody who only talks, but not forever', async () => {
    const { edit, answers } = await play({ script: [[submit(plan)], 'Bence güzel oldu.', 'Evet.', 'Kesinlikle.'] });
    expect(answers[1]!.text).toMatch(/Go on with the tools, or call finish/);
    // Without a word about it, the story of the plan has to do.
    expect(edit).toMatchObject({ summary: 'Bir deneme.', decisions: [] });
    await expect(play({ script: ['Merhaba.', 'Ne yapayım?', 'Hım.'] })).rejects.toThrow(/kurgu çıkaramadı/);
  });
});

describe('music that is written on the way', () => {
  it('brings itself into a film that plays the old piece', async () => {
    const { edit, answers, versions, pieces } = await play({ script: [[compose()], [submit(withMusic)], [compose('M1')], [finish]] });
    expect(answers[0]!.text).toMatch(/The piece is ready\. M1 lasts 16 s\..*"source": "M1"/s);
    expect(answers[2]!.text).toMatch(/The piece is ready.*The film is 8 s long.*8 more versions/s);
    expect(assetsOf(edit)).toEqual([pieces[1]!.assetId]);
    expect(edit.compositions).toEqual([pieces[1]]);
    expect(versions).toBe(2);
  });

  it('is built only once together with other changes', async () => {
    const { edit, answers, versions, pieces } = await play({ script: [[compose()], [submit(withMusic)], [compose('M1'), change('s2', { out: 3 })], [finish]] });
    expect(answers[2]!.text.match(/The film is/g)).toHaveLength(1);
    expect(answers[2]!.text).toMatch(/The film is 7 s long/);
    expect(assetsOf(edit)).toEqual([pieces[1]!.assetId]);
    expect(versions).toBe(2);
  });

  it('gets into the film although the change beside it is refused', async () => {
    const { edit, answers, versions, pieces } = await play({ script: [[compose()], [submit(withMusic)], [compose('M1'), change('s9', { out: 3 })], [finish]] });
    expect(answers[2]!.hasFailed).toEqual([false, true]);
    expect(answers[2]!.text).toMatch(/there is no item "s9".*built again with the new music:.*The film is 8 s long/s);
    expect(assetsOf(edit)).toEqual([pieces[1]!.assetId]);
    expect(versions).toBe(2);
  });

  it('comes too late after the last version, so the film keeps what it has', async () => {
    const changes = Array.from({ length: 9 }, (_, index): Say => [change('s2', { out: 2 + index / 10 })]);
    const { edit, answers, versions, pieces, reviews } = await play({
      script: [[compose()], [submit(withMusic)], ...changes, [compose('M1')], [change('s2', { out: 4 })], [finish]],
    });
    expect(answers[9]!.text).toMatch(/1 more version can be built\./);
    expect(answers[10]!.text).toMatch(/This was the last version that can be built\./);
    expect(answers[11]!.text).toMatch(/no more versions can be built, so the film keeps the one from before/);
    expect(answers[12]!.text).toMatch(/No more versions can be built\. Call finish/);
    expect(edit.plan.shots[1]).toMatchObject({ out: 2.8 });
    // The film and the music that is handed over with it belong together.
    expect(assetsOf(edit)).toEqual([pieces[0]!.assetId]);
    expect(edit.compositions).toEqual([pieces[0]]);
    expect([versions, reviews]).toEqual([10, 0]);
  });

  it('is only handed over when it plays', async () => {
    const { edit } = await play({ script: [[compose(), compose()], [submit({ ...withMusic, sounds: [{ id: 'fx', source: 'impact', start: { shot: 's2' } }] })], [finish]] });
    expect(edit.compositions.map(({ label }) => label)).toEqual(['M1']);
    expect(edit.effects).toEqual(['impact']);
  });
});

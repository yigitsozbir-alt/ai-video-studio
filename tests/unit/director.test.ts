import Anthropic from '@anthropic-ai/sdk';
import { WorkloadIdentityError } from '@anthropic-ai/sdk/lib/credentials/types';
import { describe, expect, it } from 'vitest';
import { captionCues } from '../../src/core/captions.ts';
import { changedItems, changePlan } from '../../src/director/changes.ts';
import { ClaudeError, echoOf, explain } from '../../src/director/claude.ts';
import { CostMeter } from '../../src/director/cost.ts';
import { compilePlan } from '../../src/director/compile.ts';
import { describeFootage, overviewFrames } from '../../src/director/dossier.ts';
import { describeSounds } from '../../src/director/facts.ts';
import { labelAll, type Footage } from '../../src/director/footage.ts';
import { groupCells, sizeWithin } from '../../src/director/frames.ts';
import { joinNotes, partsOf, type Moment, type Observation } from '../../src/director/observe.ts';
import { describeIssues, planSchema, withoutNulls, type Plan } from '../../src/director/plan.ts';
import { chooseSeconds } from '../../src/director/sampling.ts';
import { drawSheet, type RawPicture } from '../../src/director/sheet.ts';
import type { Source } from '../../src/director/source.ts';
import { cutFrames, drawStory, onScreen, regularFrames, storyFrames } from '../../src/director/storyboard.ts';
import { drawSoundEffect, isSoundEffect, SOUND_EFFECTS, soundEffectSource } from '../../src/music/sound-effects.ts';
import { sharp } from '../../src/server/sharp.ts';
import { line, mapOf, music, photo, planOf, video } from '../support/director.ts';

const moment = (start: number, end: number, change: Partial<Moment> = {}): Moment => ({
  ...{ start, end, what: `Something from ${start} to ${end}.`, shot: 'wide', subject: 'the dog', upright: 'tight', events: [] },
  ...{ quality: 3, interest: 3, problems: '', best: { start, end }, peak: null },
  ...change,
});

const footageOf = (source: Source, moments: Moment[] | null): Footage => {
  const { duration, width, height } = source.media;
  const observation: Observation | null = moments && { version: 2, summary: `Özet ${source.label}.`, cast: ['the dog'], moments };
  const file = source.kind === 'audio' ? null : { kind: source.kind, file: `/${source.label}`, duration, width, height };
  return { ...source, directory: '', file, recordedAt: null, turn: 0, observation };
};

describe('changes to a plan', () => {
  const plan = planOf([{ source: 'V1', out: 2, color: { exposure: 0.3, tint: 0.1 } }, { source: 'V2', out: 3 }, { source: 'V3', out: 4 }], {
    titles: [{ id: 't1', text: 'Bir', start: { shot: 's1' }, seconds: 1 }],
  });
  const idsOf = (value: unknown) => (value as Plan).shots.map(({ id }) => id);

  it('touch only what they name', () => {
    const { plan: changed, problems } = changePlan(plan, [
      { action: 'set', id: 's1', fields: { out: 2.5, color: { exposure: 0.1 } } },
      { action: 'move', ids: ['s3'], before: 's2' },
      { action: 'insert', list: 'shots', item: { id: 'new', source: 'V4', out: 1, why: '' }, after: 's1' },
      { action: 'insert', list: 'sounds', item: { id: 'x', source: 'whoosh' } },
      { action: 'remove', ids: ['t1'] },
      { action: 'plan', fields: { look: { grain: 0.2 } } },
    ]);
    expect(problems).toEqual([]);
    expect(idsOf(changed)).toEqual(['s1', 'new', 's3', 's2']);
    expect((changed as Plan).shots[0]).toMatchObject({ source: 'V1', out: 2.5, color: { exposure: 0.1 } });
    expect((changed as Plan).shots[0]!.color).not.toHaveProperty('tint');
    expect(changed).toMatchObject({ titles: [], sounds: [{ id: 'x' }], look: { grain: 0.2 } });
    // The plan that was given is still the old one.
    expect(plan.shots[0]!.out).toBe(2);
    expect([...changedItems(planSchema.parse(plan), planSchema.parse(changed))]).toEqual(['s1', 'new', 'x']);
  });

  it('keep the settings beside the ones they name', () => {
    const before = {
      ...plan,
      look: { grain: 0.2, contrast: 0.1 },
      captions: { style: { font: 'oswald', size: 0.06 }, lines: [{ source: 'V1', line: 1, text: 'Bir' }, { source: 'V1', line: 2, text: 'İki' }] },
    };
    const fieldsAfter = (fields: Record<string, unknown>) => withoutNulls(changePlan(before, [{ action: 'plan', fields }]).plan) as Plan;
    expect(fieldsAfter({ look: { grain: null, contrast: 0.3 }, format: { aspect: '9:16' } })).toMatchObject({ look: { contrast: 0.3 }, format: { aspect: '9:16', fps: 25 } });
    expect(fieldsAfter({ look: { grain: null } }).look).toEqual({ contrast: 0.1 });
    expect(fieldsAfter({ look: null })).not.toHaveProperty('look');
    expect(fieldsAfter({ captions: { style: { size: 0.08 } } }).captions).toEqual({ ...before.captions, style: { font: 'oswald', size: 0.08 } });
    // One line gets other words, one goes back to what was heard, one is new.
    const lines = [{ source: 'V1', line: 1, text: 'Biir' }, { source: 'V1', line: 2, text: null }, { source: 'V2', line: 2, text: 'Üç' }];
    expect(fieldsAfter({ captions: { lines } }).captions!.lines).toEqual([lines[0], lines[2]]);
    expect(fieldsAfter({ captions: null })).not.toHaveProperty('captions');
    expect(withoutNulls(changePlan(plan, [{ action: 'plan', fields: { captions: { lines } } }]).plan)).toMatchObject({ captions: { lines: [lines[0], lines[2]] } });
  });

  it('say what they could not find', () => {
    const { problems } = changePlan(plan, [
      { action: 'set', id: 's9', fields: {} },
      { action: 'remove', ids: ['s8'] },
      { action: 'move', ids: ['s1', 't1'], after: 's2' },
      { action: 'insert', list: 'titles', item: { id: 't2' }, before: 's1' },
    ]);
    expect(problems).toEqual([
      'there is no item "s9"',
      'there is no item "s8"',
      'there is no "t1" among the shots',
      'there is no "s1" in this list to go before',
    ]);
  });

  it('name the item in which a field is wrong', () => {
    const input = withoutNulls({ ...plan, look: null, shots: [{ ...plan.shots[0], zoom: 9, why: null }] });
    const parsed = planSchema.safeParse(input);
    const issues = describeIssues(parsed.error!, input);
    expect(issues.join('\n')).toMatch(/^shots\[s1\]\.why: /m);
    expect(issues.join('\n')).toMatch(/^shots\[s1\]\.zoom: /m);
    expect(issues).toHaveLength(2);
  });
});

describe('watching footage', () => {
  it('spends its pictures where something happens, within the budget', () => {
    const [calm, busy] = [video('V1', { duration: 60 }), video('V2', { duration: 60, pan: 50 })];
    const watching = [calm, busy].map(({ label, media, analysis }) => ({ id: label, duration: media.duration, picture: analysis!.picture }));
    const chosen = chooseSeconds(watching, 100);
    expect(chosen.get('V2')!.length).toBeGreaterThan(chosen.get('V1')!.length * 1.5);
    expect(chosen.get('V1')!.length + chosen.get('V2')!.length).toBeLessThanOrEqual(104);
    const plenty = chooseSeconds(watching, 1000);
    expect(plenty.get('V1')!.length).toBeLessThan(40);
  });

  it('sees every shot of an edited video, also the shortest ones', () => {
    const edited = video('V1', { duration: 10, cuts: [2, 2.6, 7] });
    const seconds = chooseSeconds([{ id: 'V1', duration: 10, picture: edited.analysis!.picture }], 3).get('V1')!;
    for (const [from, to] of [[0, 2], [2, 2.6], [2.6, 7], [7, 10]] as const) {
      expect(seconds.some((second) => second >= from && second < to)).toBe(true);
    }
  });

  it('watches long videos in parts without a gap', () => {
    const long = footageOf(video('V1', { duration: 300 }), null);
    const seconds = Array.from({ length: 150 }, (_, index) => index * 2 + 1);
    const parts = partsOf(long, seconds);
    expect(parts).toHaveLength(3);
    expect(parts[0]!.from).toBe(0);
    expect(parts.at(-1)!.to).toBe(300);
    for (const [index, part] of parts.slice(1).entries()) expect(part.from).toBe(parts[index]!.to);
    expect(parts.flatMap((part) => part.seconds)).toEqual(seconds);
  });

  it('repairs notes that reach beyond the video or their moment', () => {
    const notes = (moments: Moment[]) => ({ summary: 'Bir.', cast: ['the dog', 'the cat'], moments });
    const joined = joinNotes([
      { part: { from: 0, to: 10 }, notes: notes([moment(4, 12, { peak: 14, best: { start: 9.9, end: 10 }, events: [{ second: 30, what: 'never' }, { second: 9, what: 'b' }, { second: 5.04, what: 'a' }] }), moment(0, 4)]) },
      { part: { from: 10, to: 20 }, notes: notes([moment(10, 20), moment(20, 20)]) },
    ]);
    expect(joined.moments.map(({ start, end }) => [start, end])).toEqual([[0, 4], [4, 10], [10, 20]]);
    expect(joined.moments[1]).toMatchObject({ peak: 10, best: { start: 4, end: 10 }, events: [{ second: 5, what: 'a' }, { second: 9, what: 'b' }] });
    expect(joined).toMatchObject({ summary: 'Bir. Bir.', cast: ['the dog', 'the cat'] });
  });
});

describe('the dossier', () => {
  const dog = footageOf(video('V1', { fps: 50, level: (second) => (second > 7 && second < 8 ? -12 : -40) }), [
    moment(0, 6),
    moment(6, 12, { interest: 5, peak: 7.4, events: [{ second: 7.2, what: 'lands in the water.' }], problems: 'soft' }),
  ]);
  const talk = footageOf(video('V2', { width: 1080, height: 1920, lines: [line(1, 'merhaba dünya')] }), [moment(0, 20)]);

  it('tells what can be done with every source', () => {
    const text = describeFootage([dog, talk, footageOf(photo('P1'), null), footageOf(music('S1'), null)]);
    expect(text).toMatch(/## V1 "V1\.mp4": video, 20\.0 s, 1920×1080, an upright 9:16 crop shows 32% of the width, 50 pictures per second, slow motion down to speed 0\.5/);
    expect(text).toMatch(/6\.0–12\.0, best 6\.0–12\.0, peak 7\.4; quality 3, interest 5; wide; .* Upright crop tight\. Problems: soft\. At 7\.2 lands in the water\. \[.*loudest at 7\./);
    expect(text).toMatch(/## V2 .*30 pictures per second, slow motion down to speed 0\.8/);
    // It is upright already.
    expect(text.split('## V2')[1]!.split('## P1')[0]).not.toMatch(/upright .*crop/i);
    expect(text).toMatch(/Transcript:\n1\. 1\.00–1\.70 "merhaba dünya"/);
    expect(text).toMatch(/## P1 .*photo, 3000×2000, an upright 9:16 crop shows 38% of the width\nNobody watched this one/);
    expect(text).toMatch(/Music at 120 beats per minute\. A bar lasts 2\.00 s/);
  });

  it('warns of footage that is too small to be enlarged, and only names sounds that are likely', () => {
    const small = footageOf(video('V3', { width: 640, height: 360 }), [moment(0, 20)]);
    const events = [['Applause', 0.8], ['Horse', 0.53], ['Mechanical fan', 0.38]].map(([name, certainty]) => ({ name: String(name), start: 2, end: 6, certainty: Number(certainty) }));
    const text = describeFootage([{ ...small, listening: { ...small.listening!, events } }]);
    expect(text).toMatch(/640×360 \(small, so every zoom makes it softer\)/);
    expect(text).toMatch(/heard: Applause, maybe Horse[\];]/);
    expect(describeSounds({ listening: { ...small.listening!, events } }, 0, 20)).toEqual(['Applause 2–6', 'maybe Horse 2–6']);
  });

  it('only mentions what is dull when there is a lot of footage', () => {
    const long = footageOf(video('V1'), Array.from({ length: 160 }, (_, index) => moment(index / 10, index / 10 + 0.1, { interest: index === 5 ? 5 : 2 })));
    const lines = describeFootage([long]).split('\n').filter((text) => text.startsWith('- '));
    expect(lines).toHaveLength(160);
    expect(lines.filter((text) => text.includes('Subject:'))).toHaveLength(1);
  });

  it('shows one picture of every moment, and of every source when there are too many', () => {
    expect(overviewFrames([dog, talk], 10).map(({ label }) => label)).toEqual(['V1 3.0', 'V1 7.4', 'V2 10.0']);
    expect(overviewFrames([dog, talk], 2).map(({ label }) => label)).toEqual(['V1 7.4', 'V2 10.0']);
  });

  it('shows no more of a shape than fits on the sheets that can be seen', () => {
    const moments = (count: number) => Array.from({ length: count }, (_, index) => moment(index, index + 1, { interest: 5 - (index % 5) }));
    const footage = [footageOf(video('V1'), moments(12)), footageOf(video('V2', { width: 1080, height: 1920 }), moments(3))];
    const count = (sheets?: number) => overviewFrames(footage, 100, sheets).reduce((sum, { label }) => ({ ...sum, [label.slice(0, 2)]: (sum[label.slice(0, 2)] ?? 0) + 1 }), {} as Record<string, number>);
    expect(count()).toEqual({ V1: 12, V2: 3 });
    expect(count(2)).toEqual({ V1: 9, V2: 3 });
  });

  it('keeps the names that footage had before', () => {
    const assets = [{ id: 'new', kind: 'video' }, { id: 'old', kind: 'video' }, { id: 'pic', kind: 'image' }] as const;
    expect(labelAll(assets, { old: 'V4' })).toEqual({ new: 'V5', old: 'V4', pic: 'P1' });
  });
});

describe('pictures of the film', () => {
  const sources = mapOf(video('V1'), video('V2'));
  const plan = planOf(
    [
      { source: 'V1', in: 2, out: 4 },
      { source: 'V2', in: 3, out: 9, transition: { kind: 'dissolve', seconds: 0.8 } },
      { source: 'V1', in: 8, out: 10 },
    ],
    { titles: [{ id: 't1', text: 'Başlık', start: { shot: 's1' }, seconds: 1.8 }] },
  );
  const compiled = compilePlan(plan, { sources });

  it('show every shot and title, long shots twice', () => {
    const frames = storyFrames(compiled, 36);
    expect(frames.map(({ label }) => label)).toEqual(['1.1 t1+s1', '3.2 s2', '6.8 s2', '9.0 s3']);
    expect(storyFrames(compiled, 36, new Set(['s3'])).map(({ label }) => label)).toEqual(['9.0 s3']);
    expect(storyFrames(compiled, 3)).toHaveLength(3);
  });

  it('name everything that can be seen in them', () => {
    expect(onScreen(compiled, 10)).toEqual(['s1', 't1']);
    expect(onScreen(compiled, 48)).toEqual(['s1']);
    expect(onScreen(compiled, 9999)).toEqual(['s3']);
  });

  it('show both sides of a cut and the middle of its transition', () => {
    expect(cutFrames(compiled, 's1')).toBeNull();
    expect(cutFrames(compiled, 's9')).toBeNull();
    expect(cutFrames(compiled, 's3')!.map(({ frame }) => frame)).toEqual([199, 200]);
    expect(cutFrames(compiled, 's2')!.map(({ label }) => label)).toEqual(['1.56 s1 ends', '2.00 dissolve', '2.40 s2 begins']);
  });

  it('lie at even distances for somebody new', () => {
    const frames = regularFrames(compiled, 72, 0.5).map(({ frame }) => frame);
    expect(frames).toHaveLength(20);
    expect(frames[0]).toBe(6);
    expect(frames.at(-1)).toBeLessThan(250);
    expect(regularFrames(compiled, 5, 0.5)).toHaveLength(5);
  });

  it('are measured as they are drawn', async () => {
    const draw = (level: number) => sharp({ create: { width: 426, height: 240, channels: 3, background: { r: level, g: level, b: level } } }).jpeg().toBuffer();
    const { sheets, light } = await drawStory(compiled.document, storyFrames(compiled, 36), (_, frames) => Promise.all(frames.map((_frame, index) => draw(index * 60))), 'story');
    expect(sheets).toHaveLength(1);
    for (const [index, value] of light.entries()) expect(Math.abs(value - index * 60)).toBeLessThanOrEqual(1);
  });

  it('never share a sheet with pictures of another shape', async () => {
    const picture = (width: number, height: number): RawPicture => ({ data: Buffer.alloc(width * height * 3, 200), width, height });
    const cells = [...Array.from({ length: 10 }, () => picture(426, 240)), picture(240, 426), picture(320, 240)].map((one, index) => ({ picture: one, label: `V1 ${index}` }));
    const groups = groupCells(cells, 'small');
    expect(groups.map((group) => group.cells.map(({ label }) => label).at(-1))).toEqual(['V1 8', 'V1 11', 'V1 10']);
    const { data, info } = await sharp(await drawSheet(groups[1]!.cells, 3)).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([426 * 2 + 6, 240 + 22]);
    // The narrower one lies in the middle of its place, between two strips of paper.
    const lightAt = (left: number) => data[(100 * info.width + left) * info.channels];
    expect([20, 213, 400].map((left) => lightAt(432 + left))).toEqual([24, 200, 24].map((light) => expect.closeTo(light, -1)));
    expect(sizeWithin({ width: 1080, height: 1920 }, { width: 426, height: 240 })).toEqual({ width: 136, height: 240 });
  });

  it('do not need captions to be on', () => {
    expect(captionCues(compiled.document)).toEqual([]);
  });
});

describe('talking to Claude', () => {
  it('turns errors into what to do about them', () => {
    const failed = (status: number) => explain(Anthropic.APIError.generate(status, { type: 'error', error: { type: 'x', message: 'Because.' } }, undefined, new Headers()), 'some-model');
    expect(failed(401).message).toMatch(/API anahtarını kontrol edin/);
    expect(explain(new Anthropic.CredentialsError(), 'x').message).toMatch(/“ant auth login” .* ANTHROPIC_API_KEY/);
    // An expired sign-in is no problem of the network, and where it is stored is nobody's business.
    const expired = [new WorkloadIdentityError('No refresh for /home/somebody/default.json'), new WorkloadIdentityError('Refresh failed (HTTP 400)', 400)];
    expect(expired.map((error) => explain(error, 'x'))).toMatchObject([
      { message: expect.stringContaining('yeniden giriş yapın'), details: null },
      { details: 'Refresh failed (HTTP 400)' },
    ]);
    expect(failed(404).message).toMatch(/“some-model” modelini kullanamıyor/);
    expect(failed(429).message).toMatch(/kullanım sınırına/);
    expect(failed(529).message).toMatch(/yanıt veremiyor/);
    expect(failed(400)).toBeInstanceOf(ClaudeError);
    expect(explain(new Anthropic.APIConnectionError({ cause: new Error('ECONNREFUSED') }), 'x')).toMatchObject({ details: 'ECONNREFUSED' });
  });

  it('adds up what it costs, and does not guess prices', () => {
    const meter = new CostMeter();
    const usage = { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 10_000 };
    meter.add('claude-opus-5-6', usage);
    expect(meter.total).toMatchObject({ requests: 1, input: 111_000, output: 2000, dollars: expect.closeTo(0.004 + 0.04 + 0.02 + 0.05, 6) });
    meter.add('unknown-model', usage);
    expect(meter.total).toMatchObject({ requests: 2, dollars: null });
  });

  it('knows that a long request to the small model has another price', () => {
    const cost = (read: number) => {
      const meter = new CostMeter();
      meter.add('claude-haiku-5-5', { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: read, cache_creation_input_tokens: 4000 });
      return meter.total.dollars;
    };
    expect(cost(95_000)).toBeCloseTo((1000 * 0.1 + 2000 * 0.5 + 95_000 * 0.01 + 4000 * 0.125) / 1e6, 8);
    expect(cost(95_001)).toBeCloseTo((1000 * 0.5 + 2000 * 2.5 + 95_001 * 0.05 + 4000 * 0.625) / 1e6, 8);
  });

  it('gives back only what the last model said', () => {
    const block = (type: string, change: object = {}) => ({ type, ...change }) as never;
    const content = [block('thinking'), block('text', { text: 'a' }), block('tool_use', { id: '1' }), block('fallback'), block('thinking'), block('tool_use', { id: '2' })];
    expect(echoOf({ content }).map(({ type }) => type)).toEqual(['text', 'fallback', 'thinking', 'tool_use']);
    expect(echoOf({ content: content.slice(0, 3) })).toHaveLength(3);
  });
});

describe('built-in sound effects', () => {
  it('are finite, loud enough, never clipped, and at their loudest around their hit', () => {
    for (const name of SOUND_EFFECTS) {
      expect(isSoundEffect(name)).toBe(true);
      const samples = drawSoundEffect(name);
      let peak = 0;
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      expect(peak, name).toBeGreaterThan(0.1);
      expect(peak, name).toBeLessThanOrEqual(0.95);
      const { hit, media, analysis } = soundEffectSource(name);
      expect(samples.length / 2 / 48_000, name).toBeCloseTo(media.duration, 1);
      expect(hit, name).toBeGreaterThanOrEqual(0);
      expect(hit, name).toBeLessThan(media.duration);
      const { level, step } = analysis!.sound!;
      const near = level.slice(Math.max(0, Math.floor(hit! / step) - 3), Math.floor(hit! / step) + 5);
      expect(Math.max(...near), name).toBeGreaterThan(Math.max(...level) - 4);
    }
    expect(isSoundEffect('V1')).toBe(false);
  });
});

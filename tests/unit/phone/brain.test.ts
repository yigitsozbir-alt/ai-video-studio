import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { changeSchema } from '../../../src/director/changes.ts';
import type { Message, Tool } from '../../../src/director/claude.ts';
import { planSchema } from '../../../src/director/plan.ts';
import { scoreSchema } from '../../../src/music/score.ts';
import { ClaudeError, Refusal, Unreachable } from '../../../src/phone/brain/errors.ts';
import { JsonProblem, readLoosely } from '../../../src/phone/brain/json.ts';
import { keepingAnswers } from '../../../src/phone/brain/kept.ts';
import { shapeOf, type JsonSchema } from '../../../src/phone/brain/shape.ts';
import { callsIn, draftIn, talkOf } from '../../../src/phone/brain/talk.ts';
import { Claude } from '../../../src/phone/instead/director/claude.ts';
import { FORMATS } from '../../../src/phone/instead/director/limits.ts';
import { openInClaude } from '../../support/claude-app.ts';

const app = openInClaude();
beforeEach(() => {
  app.asked = [];
  app.answer = () => 'ready';
});

const jsonShape = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input' }) as JsonSchema;

describe('shapes of tools', () => {
  it('read like types, with everything a schema says', () => {
    const schema = z.strictObject({
      note: z.string().min(1).max(400).describe('For the person.'),
      kind: z.enum(['in', 'out']).optional(),
      fps: z.literal([24, 30]),
      places: z.array(z.strictObject({ x: z.number().min(0).max(1), at: z.number().int().optional() })).max(6).describe('Where it goes.\nThe first one counts.'),
      ids: z.array(z.string().max(8)).optional(),
      names: z.record(z.string(), z.boolean()),
    });
    expect(shapeOf(jsonShape(schema))).toBe(
      [
        '{',
        '  note: string // 1 to 400 letters. For the person.',
        '  kind?: "in" | "out"',
        '  fps: 24 | 30',
        '  // up to 6 items. Where it goes.',
        '  // The first one counts.',
        '  places: Array<{',
        '    x: number // up to 1',
        '    at?: integer // whole number',
        '  }>',
        '  ids?: Array<string> // up to 8 letters',
        '  names: Record<string, boolean>',
        '}',
      ].join('\n'),
    );
  });

  it('are much shorter, and know every field', () => {
    for (const schema of [planSchema, scoreSchema, changeSchema]) {
      const json = jsonShape(schema as z.ZodType);
      const text = shapeOf(json);
      expect(text.length).toBeLessThan(JSON.stringify(json).length * 0.8);
      const names = [...JSON.stringify(json).matchAll(/"required":\[([^\]]*)\]/g)].flatMap(([, list]) => list!.split(',').map((name) => name.slice(1, -1)));
      for (const name of new Set(names.filter(Boolean))) expect(text).toMatch(new RegExp(`\\b${name}\\??:`));
    }
  });
});

describe('JSON that a model has written', () => {
  it('is read like everywhere else', () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.constantFrom(undefined, 2), (value, indent) => {
        const text = JSON.stringify(value, null, indent);
        expect(readLoosely(text)).toEqual(JSON.parse(text));
      }),
      { numRuns: 2000 },
    );
  });

  it('may have small slips', () => {
    expect(readLoosely('{ "a": [1, 2,], // two\n "b": "one\ntwo\t", /* and */ "c": "\\u00e7\\n", }')).toEqual({ a: [1, 2], b: 'one\ntwo\t', c: 'ç\n' });
  });

  it('is refused where it is not clear, with the place', () => {
    const problem = (text: string) => {
      try {
        return readLoosely(text);
      } catch (error) {
        expect(error).toBeInstanceOf(JsonProblem);
        return (error as Error).message;
      }
    };
    expect(problem('{ "why": "the "big" one" }')).toBe('A comma or the end of the object is missing: after "{ \\"why\\": \\"the \\"" stands "big\\" one\\" }"');
    expect(problem('{ "a": 1 "b": 2 }')).toContain('A comma or the end of the object is missing');
    expect(problem('[1, 2')).toBe('A comma or the end of the list is missing: it ends');
    expect(problem('{ "a": , "b": 2 }')).toContain('A value is missing');
    expect(problem("{ 'a': 1 }")).toContain('A text in double quotes is missing');
    expect(problem('"C:\\x"')).toContain('A text without wrong backslashes is missing');
    expect(problem('{} {}')).toContain('The end is missing');
    // Nothing gets the powers of an object by its name.
    expect(Object.keys(readLoosely('{ "__proto__": { "a": 1 } }') as object)).toEqual(['__proto__']);
  });
});

describe('answers that call tools', () => {
  const block = (json: string) => `İkinci çekim daha iyi [V2].\n\n\`\`\`json\n${json}\n\`\`\``;

  it('are taken apart', () => {
    const calls = [{ tool: 'look', input: { from: 1 } }, { tool: 'finish' }];
    const expected = [{ name: 'look', input: { from: 1 } }, { name: 'finish', input: {} }];
    expect(callsIn(block(JSON.stringify(calls, null, 2)))).toEqual({ thoughts: 'İkinci çekim daha iyi [V2].', calls: expected });
    expect(callsIn(`Bakıyorum.\n${JSON.stringify(calls)}\nTamam.`)).toEqual({ thoughts: 'Bakıyorum.', calls: expected });
    expect(callsIn(`\`\`\`json\n${JSON.stringify(calls[0])}`).calls).toEqual(expected.slice(0, 1));
    // The last block that can be read counts. Earlier ones were only thoughts.
    expect(callsIn(`\`\`\`json\n[]\n\`\`\`\n${block(JSON.stringify(calls))}`).calls).toEqual(expected);
    expect(callsIn('Filmi [V2] ile açmak istiyorum.')).toEqual({ thoughts: 'Filmi [V2] ile açmak istiyorum.', calls: [] });
    expect(() => callsIn(block('[{ "tool": "look", "input": { "from": } }]'))).toThrow('A value is missing');
    expect(() => callsIn(block('[{ "name": "look" }]'))).toThrow('Call 1 does not name its tool');
  });

  it('can be followed while they are written', () => {
    expect(draftIn('Önce bakıyorum.')).toBeNull();
    expect(draftIn('```json\n[{ "tool": "look", "input": {} }, { "tool": "submit_plan", "input": { "why": "a", "why')).toEqual({ tool: 'submit_plan', json: ', "input": { "why": "a", "why' });
  });
});

describe('a conversation as text', () => {
  const picture = (name: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(name).toString('base64') } }) as const;
  const text = (words: string) => ({ type: 'text', text: words }) as const;
  const opening: Message = { role: 'user', content: [text('Çekimler:'), picture('o1'), picture('o2'), text('İstek')] };
  const step = (index: number, pictures: number, words = 'sonuç'): Message[] => [
    { role: 'assistant', content: [text(`Düşünce ${index}`), { type: 'tool_use', id: `c${index}`, name: 'look', input: { index } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${index}`, content: [text(words), ...Array.from({ length: pictures }, (_, at) => picture(`p${index}.${at}`))] }] },
  ];
  const shown = (talk: ReturnType<typeof talkOf>) =>
    talk.pictures.map(({ source }) => (source.type === 'base64' ? Buffer.from(source.data, 'base64').toString() : ''));

  it('shows new pictures first, then the overview', () => {
    const talk = talkOf('Yönerge', [opening, ...step(1, 2), ...step(2, 1)], { pictures: 4, text: 262_144 });
    expect(shown(talk)).toEqual(['o1', 'o2', 'p1.0', 'p2.0']);
    expect(talk.turns.map(({ role }) => role)).toEqual(['user', 'user', 'assistant', 'user', 'assistant', 'user']);
    expect(talk.turns[1]!.content).toBe('Çekimler:\n\n[picture 1]\n\n[picture 2]\n\nİstek');
    expect(talk.turns[2]!.content).toBe('Düşünce 1\n\n```json\n[\n  {"tool":"look","input":{"index":1}}\n]\n```');
    expect(talk.turns[3]!.content).toBe('Result of look:\n\nsonuç\n\n[picture 3]\n\n(A picture that you have seen before)');
    expect(talk.turns[5]!.content).toBe('Result of look:\n\nsonuç\n\n[picture 4]');
  });

  it('says so when there are too many new ones', () => {
    const talk = talkOf('Yönerge', [opening, ...step(1, 6)], { pictures: 4, text: 262_144 });
    expect(shown(talk)).toEqual(['p1.0', 'p1.1', 'p1.2', 'p1.3']);
    expect(talk.turns.at(-1)!.content).toContain('[picture 4]\n\n(2 pictures for which there is no room: 4 fit into one message. Ask for fewer at once.)');
    expect(talk.turns[1]!.content).toContain('(2 pictures that you have seen before)');
  });

  it('leaves out what was long ago when it becomes too much', () => {
    const long = 'ş'.repeat(20_000);
    const messages = [opening, ...Array.from({ length: 8 }, (_, index) => step(index, 0, long)).flat()];
    const { turns } = talkOf('Yönerge', messages, { pictures: 4, text: 262_144 });
    const size = turns.reduce((sum, { content }) => sum + Buffer.byteLength(content), 0);
    expect(size).toBeLessThan(262_144 - 40_000);
    const left = turns.map(({ content }) => content.includes(long));
    expect(left.indexOf(true)).toBeGreaterThan(2);
    expect(left.lastIndexOf(false)).toBeLessThan(turns.length - 1);
    // Whatever stays is complete from the first result on that is there.
    expect(left.filter((_, index) => index % 2 === 1).lastIndexOf(false)).toBe(left.filter((_, index) => index % 2 === 1).indexOf(true) - 1);
    expect(turns[3]!.content).toBe('(A result of look that is left out here, because it became too much.)');
    expect(turns[2]!.content).toContain('Düşünce 0');
  });
});

describe('Claude in the page', () => {
  const { signal } = new AbortController();
  const claude = () => new Claude({ model: 'claude', signal });
  const schema = z.object({ videos: z.array(z.object({ label: z.string(), good: z.boolean() })) });
  const ask = (one = claude()) => one.ask({ system: 'Sen izlersin.', content: [{ type: 'text', text: 'V1' }], schema, effort: 'medium' });
  const tools = [{ name: 'look', description: 'Bakar.', input_schema: { type: 'object', properties: { from: { type: 'number' } } } }] as Tool[];
  const messages: Message[] = [{ role: 'user', content: 'Başla.' }];
  const good = '```json\n{ "videos": [{ "label": "V1", "good": true }] }\n```';

  it('answers in the shape that was asked for', async () => {
    app.answer = () => good;
    expect(await ask()).toEqual({ videos: [{ label: 'V1', good: true }] });
    const [{ turns, tier }] = app.asked as [(typeof app.asked)[number]];
    expect(tier).toBe('default');
    expect(turns).toHaveLength(1);
    expect(turns[0]!.content).toMatch(/^Sen izlersin\.\n\nV1\n\nAnswer with one JSON value[\s\S]*videos: Array<\{\n {4}label: string\n {4}good: boolean/);
  });

  it('gets the chance to correct an answer', async () => {
    const one = claude();
    app.answer = () => (app.asked.length === 1 ? '{ "videos": [{ "label": "V1" }] }' : good);
    expect((await ask(one)).videos).toHaveLength(1);
    expect(app.asked[1]!.turns.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
    expect(app.asked[1]!.turns[2]!.content).toContain('videos.0.good: ');
    expect(one.cost.total).toEqual({ requests: 2, input: 0, output: 0, dollars: null });

    app.answer = () => 'Olmaz.';
    app.asked = [];
    await expect(ask()).rejects.toMatchObject({ message: 'Claude beklenen biçimde yanıt vermedi.' });
    expect(app.asked).toHaveLength(3);
  });

  it('calls tools, and may also only talk', async () => {
    const drafts: string[] = [];
    app.answer = (_, { onText }) => {
      onText?.({ text: 'Bakıyorum. [{ "tool": "look", "input": { "from"' });
      return 'Bakıyorum. [{ "tool": "look", "input": { "from": 2 } }]';
    };
    const options = { system: 'Sen yönetirsin.', tools, messages, effort: 'high', maxTokens: 100 } as const;
    const reply = await claude().turn({ ...options, onDraft: (tool, json) => drafts.push(`${tool}${json}`) });
    expect(reply.stop_reason).toBe('tool_use');
    expect(reply.content).toMatchObject([{ type: 'text', text: 'Bakıyorum.' }, { type: 'tool_use', name: 'look', input: { from: 2 } }]);
    expect(drafts).toEqual(['look, "input": { "from"']);
    expect(app.asked[0]!.tier).toBe('complex');
    expect(app.asked[0]!.turns[0]!.content).toContain('## look\n\nBakar.\n\nInput: {\n  from?: number\n}');

    app.answer = () => 'Hazırım.';
    expect(await claude().turn(options)).toMatchObject({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hazırım.' }] });
  });

  it('goes on with an answer that was cut off', async () => {
    app.answer = ({ turns }) => (turns.length === 1 ? { text: good.slice(0, 30), truncated: true } : good.slice(30));
    expect((await ask()).videos).toHaveLength(1);
    expect(app.asked[1]!.turns[1]).toEqual({ role: 'assistant', content: good.slice(0, 30) });
  });

  it('says what to do when it cannot be asked', async () => {
    const reasonFor = (code: string, reason?: string) => {
      app.answer = () => ({ code, ...(reason && { reason }) });
      return ask().catch((error: unknown) => error as ClaudeError);
    };
    expect(await reasonFor('rate_limited', 'usage_limit')).toMatchObject({ message: expect.stringContaining('kullanım sınırı doldu') as string });
    expect(await reasonFor('rate_limited')).toBeInstanceOf(Unreachable);
    expect(await reasonFor('upstream_error')).toMatchObject({ message: expect.stringContaining('kaldığı yerden sürer') as string });
    expect(await reasonFor('refused')).toBeInstanceOf(Refusal);
    expect(await reasonFor('prompt_too_large')).not.toBeInstanceOf(Unreachable);
    // The person decides when it is tried again.
    expect(app.asked).toHaveLength(5);
  });

  it('asks again when the phone was locked in the middle of an answer', async () => {
    app.answer = () => {
      if (app.asked.length > 1) return good;
      app.show(false);
      setTimeout(() => app.show(true), 50);
      return { code: 'upstream_error' };
    };
    expect((await ask()).videos).toHaveLength(1);
    expect(app.asked).toHaveLength(2);

    // A question that is asked while nobody looks waits for somebody.
    app.show(false);
    const answer = ask();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(app.asked).toHaveLength(2);
    app.show(true);
    expect((await answer).videos).toHaveLength(1);
  });
});

describe('answers of an edit', () => {
  let folder: string;
  beforeEach(async () => {
    folder = path.join(await mkdtemp(path.join(tmpdir(), 'answers-')), 'kept');
  });
  afterEach(() => rm(path.dirname(folder), { recursive: true, force: true }));

  const { signal } = new AbortController();
  const ask = async (text: string) => {
    const question = { system: '', content: [{ type: 'text' as const, text }], schema: z.object({ number: z.number() }), effort: 'low' as const };
    return (await new Claude({ model: 'claude', signal }).ask(question)).number;
  };
  const numbered = () => `{ "number": ${app.asked.length} }`;
  /** Asks one thing after the other, as the director does. */
  const work = async (questions: string[]) => {
    const answers: number[] = [];
    for (const question of questions) answers.push(await ask(question));
    return answers;
  };
  const kept = () => readdir(folder).catch(() => []);

  it('are used again when Claude could not be asked for a while', async () => {
    app.answer = () => (app.asked.length === 3 ? { code: 'rate_limited', reason: 'usage_limit' } : numbered());
    await expect(keepingAnswers(folder, () => work(['bir', 'iki', 'üç']))).rejects.toBeInstanceOf(Unreachable);
    expect(await kept()).toHaveLength(2);
    expect(await keepingAnswers(folder, () => work(['bir', 'iki', 'üç']))).toEqual([1, 2, 4]);
    expect(app.asked).toHaveLength(4);
    expect(await kept()).toEqual([]);
  });

  it('are forgotten when they are what is wrong', async () => {
    app.answer = numbered;
    await expect(keepingAnswers(folder, async () => work(['bir']).then(() => Promise.reject(new ClaudeError('Olmadı.'))))).rejects.toThrow('Olmadı.');
    expect(await kept()).toEqual([]);

    const broken = () => keepingAnswers(folder, async () => work(['bir']).then(() => Promise.reject(new Error('Çizilemedi.'))));
    await expect(broken()).rejects.toThrow('Çizilemedi.');
    expect(await kept()).toHaveLength(1);
    // The second time nothing new was said, so the same would happen for ever.
    await expect(broken()).rejects.toThrow('Çizilemedi.');
    expect(await kept()).toEqual([]);
  });

  it('are not kept for anything else', async () => {
    app.answer = numbered;
    expect(await work(['bir', 'bir'])).toEqual([1, 2]);
  });
});

describe('sheets for the page', () => {
  it('are shown by Claude’s app as they are', () => {
    for (const shapes of Object.values(FORMATS)) {
      for (const { cell, columns, rows } of Object.values(shapes)) {
        const width = columns * cell.width + (columns - 1) * 6;
        const height = rows * (cell.height + 22) + (rows - 1) * 6;
        expect(Math.max(width, height)).toBeLessThanOrEqual(1568);
        expect(Math.ceil(width / 28) * Math.ceil(height / 28)).toBeLessThanOrEqual(1568);
      }
    }
  });
});

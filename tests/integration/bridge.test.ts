import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { openBridge, type Bridge } from '../../src/chat/bridge.ts';
import { handIn, readAnswer, type Answer, type Question } from '../../src/chat/questions.ts';
import { Claude, ClaudeError, Refusal, type Content, type Message, type Tool } from '../../src/director/claude.ts';
import { temporaryDirectory } from '../support/media.ts';

/** The real client of the API, answered by files instead of by the API. */

let directory: string;
let remove: () => Promise<void>;
let bridge: Bridge;
let open: Question[] = [];

const openOne = async (film = 'film') => {
  bridge = await openBridge({ directory, film, beat: 30, onChange: (questions) => (open = questions) });
  for (const [name, value] of Object.entries(bridge.env)) vi.stubEnv(name, value);
};
const restart = async (film?: string) => {
  await bridge.close();
  await openOne(film);
};

beforeEach(async () => {
  ({ directory, remove } = await temporaryDirectory('bridge'));
  open = [];
  await openOne();
});
afterEach(async () => {
  await bridge.close();
  await remove();
  vi.unstubAllEnvs();
});

const client = () => new Claude({ model: 'claude-opus-5-6', signal: AbortSignal.timeout(60_000) });
const picture = (text: string) => ({ type: 'base64', media_type: 'image/jpeg', data: Buffer.from(text).toString('base64') }) as const;
const jpeg = (text: string): Content => ({ type: 'image', source: picture(text) });
const schema = z.object({ photos: z.array(z.object({ quality: z.number().int().min(1).max(5) })) });
const ask = (text = 'Photo P1') =>
  client().ask({ system: 'Look closely.', content: [{ type: 'text', text }, jpeg('one'), { type: 'text', text: 'And this:' }, jpeg('two')], schema, effort: 'low' });
const GOOD = { photos: [{ quality: 4 }] };

const tools: Tool[] = [{ name: 'look', description: 'Shows pictures.', input_schema: { type: 'object', properties: { second: { type: 'number' } } } }];
const opening: Message = { role: 'user', content: 'Make a film.' };
const turn = (messages: Message[] = [opening]) => client().turn({ system: 'Direct.', tools, messages, effort: 'low', maxTokens: 1000 });
const look = (second: number) => ({ tool: 'look', input: { second } });

/** Waits until this many questions are open. */
async function questions(count: number): Promise<Question[]> {
  await vi.waitFor(() => expect(open).toHaveLength(count), { timeout: 10_000, interval: 10 });
  return open;
}
async function reply(answer: Answer): Promise<Question> {
  const [question] = await questions(1);
  await handIn(question!, answer);
  // The next one may be open as soon as this one is not.
  await vi.waitFor(() => expect(open).not.toContain(question), { timeout: 10_000, interval: 10 });
  return question!;
}
const numbers = async () => (await readdir(directory)).filter((name) => /^\d+$/.test(name)).toSorted();
const requestOf = (question: Question) => readFile(path.join(question.directory, 'request.md'), 'utf8');

describe('a question', () => {
  it('is written down with its pictures, and its answer goes back to the app', async () => {
    const asked = ask();
    const [question] = await questions(1);
    expect(question).toMatchObject({ number: 1, film: 'film', wants: 'answer', what: 'Look at photos', about: 'Photo P1', pictures: 2, tools: [] });
    const folder = path.join(directory, '001');
    const [, instructions, shape, said] = /^Instructions[^:]*: (.+)\nShape[^:]*: (.+)\n\n([^]*)$/.exec(await requestOf(question!))!;
    expect(said).toBe(`Photo P1\n[picture: ${path.join(folder, '01.jpg')}]\nAnd this:\n[picture: ${path.join(folder, '02.jpg')}]\n`);
    expect(await readFile(path.join(folder, '02.jpg'), 'utf8')).toBe('two');
    expect(await readFile(instructions!, 'utf8')).toBe('Look closely.\n');
    expect(question!.shape).toBe(shape);
    await handIn(question!, await readAnswer(question!, JSON.stringify(GOOD)));
    await expect(asked).resolves.toEqual(GOOD);
    expect(open).toEqual([]);
  });

  it('may be open next to others, which share its instructions', async () => {
    const asked = ['Photo P1', 'Photo P2', 'Photo P3'].map((text) => ask(text));
    const three = await questions(3);
    expect(three.map(({ number }) => number)).toEqual([1, 2, 3]);
    expect((await readdir(directory)).filter((name) => name.startsWith('instructions-'))).toHaveLength(1);
    // Whichever is answered first goes on first.
    await handIn(three[2]!, { answer: { photos: [{ quality: 3 }] } });
    await questions(2);
    await Promise.all(three.slice(0, 2).map((question) => handIn(question, { answer: GOOD })));
    const answers = Object.fromEntries((await Promise.all(asked)).map((answer, index) => [three[index]!.about, answer]));
    expect(answers[three[2]!.about]).toEqual({ photos: [{ quality: 3 }] });
  });

  it('is asked once more when the app cannot use the answer', async () => {
    const asked = ask();
    await reply({ answer: { photos: [{ quality: 9 }] } });
    const again = await reply({ answer: GOOD });
    expect(again.number).toBe(2);
    expect(await requestOf(again)).toContain('This was asked before as question 1, but the app could not use the answer.');
    await expect(asked).resolves.toEqual(GOOD);
  });

  it('can be refused', async () => {
    const asked = ask().catch((error: unknown) => error);
    await reply({ refusal: 'Bunu izlemem.' });
    const error = await asked;
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Refusal).details).toBe('Bunu izlemem.');
  });

  it('can stay open for a long time, because the connection is kept busy', async () => {
    const [asked, turned] = [ask(), turn()];
    const both = await questions(2);
    await sleep(300);
    for (const question of both) await handIn(question, question.wants === 'calls' ? { calls: [look(1)] } : { answer: GOOD });
    await expect(asked).resolves.toEqual(GOOD);
    expect((await turned).content).toHaveLength(1);
  });

  it('is only taken from the app itself', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'guess');
    await expect(ask()).rejects.toThrow(ClaudeError);
    expect(await numbers()).toEqual([]);
    const status = (route: string, init?: RequestInit) => fetch(new URL(route, bridge.address), init).then((response) => response.status);
    expect(await status('/v1/messages', { method: 'POST', body: '{}' })).toBe(401);
    expect(await status('/v1/files', { headers: { authorization: `Bearer ${bridge.env.ANTHROPIC_API_KEY}` } })).toBe(404);
    await expect((await fetch(bridge.address)).json()).resolves.toEqual({ pid: process.pid });
  });
});

describe('a conversation', () => {
  /** What the app says after two calls, one of which failed. */
  const results: Content[] = [
    { type: 'tool_result', tool_use_id: 'toolu_1_0', content: [{ type: 'text', text: 'The film at 1:' }, { type: 'image', source: picture('film') }] },
    { type: 'tool_result', tool_use_id: 'toolu_1_1', content: 'There is no second 99.', is_error: true },
  ];

  it('goes on step by step, and shows only what is new', async () => {
    const first = turn();
    const opened = await reply({ calls: [look(1), look(99)] });
    expect(opened).toMatchObject({ wants: 'calls', shape: null, tools: ['look'], what: 'Direct the film', about: 'Make a film.' });
    const message = await first;
    expect(message.stop_reason).toBe('tool_use');
    expect(message.content).toMatchObject([
      { type: 'tool_use', id: 'toolu_1_0', name: 'look', input: { second: 1 } },
      { type: 'tool_use', id: 'toolu_1_1', name: 'look', input: { second: 99 } },
    ]);

    const second = turn([opening, { role: 'assistant', content: message.content as Content[] }, { role: 'user', content: results }]);
    const next = await reply({ calls: [look(2)] });
    const request = await requestOf(next);
    expect(request).toContain('This goes on from the questions 1.');
    expect(request).toContain(
      `--- result of toolu_1_0\nThe film at 1:\n[picture: ${path.join(next.directory, '01.jpg')}]\n--- result of toolu_1_1, which failed\nThere is no second 99.\n`,
    );
    expect(request).not.toContain('Make a film.');
    expect((await second).content).toMatchObject([{ id: 'toolu_2_0' }]);
  });
});

describe('after a restart', () => {
  it('nobody is asked twice', async () => {
    const [asked, turned] = [ask(), turn()];
    const both = await questions(2);
    for (const question of both) await handIn(question, question.wants === 'calls' ? { calls: [look(1)] } : { answer: GOOD });
    const before = [await asked, (await turned).content];
    await restart();
    expect([await ask(), (await turn()).content]).toEqual(before);
    // The conversation may be cut off again before the app has written down where it was.
    expect((await turn()).content).toEqual(before[1]);
    expect(await numbers()).toEqual(['001', '002']);
  });

  it('a question that was open goes on under its number, also when it was answered in the meantime', async () => {
    void ask('Photo P1').catch(() => {});
    void ask('Photo P2').catch(() => {});
    const [one, two] = await questions(2);
    await bridge.close();
    await handIn(one!, { answer: GOOD });
    await openOne();
    await expect(ask(one!.about)).resolves.toEqual(GOOD);
    const asked = ask(two!.about);
    expect((await reply({ answer: GOOD })).number).toBe(two!.number);
    await asked;
  });

  it('another film from the same footage is directed anew, but the footage is known', async () => {
    const [asked, turned] = [ask(), turn()];
    const both = await questions(2);
    for (const question of both) await handIn(question, question.wants === 'calls' ? { calls: [look(1)] } : { answer: GOOD });
    await Promise.all([asked, turned]);
    await restart('another film');
    await expect(ask()).resolves.toEqual(GOOD);
    const next = turn();
    expect(await reply({ calls: [look(5)] })).toMatchObject({ number: 3, film: 'another film' });
    expect((await next).content).toMatchObject([{ input: { second: 5 } }]);
  });

  it('a refusal can be thought over', async () => {
    const asked = ask().catch(() => {});
    await reply({ refusal: 'Nein.' });
    await asked;
    await restart();
    const again = ask();
    expect((await reply({ answer: GOOD })).number).toBe(2);
    await expect(again).resolves.toEqual(GOOD);
  });
});

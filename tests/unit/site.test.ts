import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readQuestion } from '../../src/site/answer.ts';
import { picturesOf, type Piece, type Progress, type Question, type SiteState } from '../../src/site/protocol.ts';
import { stores } from '../../src/site/stores.ts';
import { sweep } from '../../src/site/sweep.ts';
import { sharp } from '../../src/server/sharp.ts';
import { Failure, FakeClaude, REFUSAL } from '../support/claude.ts';
import { CODE, Site } from '../support/site.ts';

let claude: FakeClaude;
let site: Site;
let cookie = '';

const DAY = 24 * 60 * 60 * 1000;
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

const ask = (path: string, init: RequestInit = {}) => fetch(new URL(`claude${path}`, site.url), { ...init, headers: { cookie } });

async function enter(code = CODE): Promise<Response> {
  const response = await ask('', { method: 'POST', body: code });
  cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
  return response;
}

const picture = async (color: string) =>
  (await sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).jpeg().toBuffer()).toString('base64');

/** A question as the page asks it. */
function questionAbout(text: string, pictures: string[] = [], tools: object[] = [], model = 'claude') {
  const images = pictures.map((base64) => ({ type: 'image', source: { type: 'url', url: `picture:${hashOf(base64)}` } }));
  const schema = { type: 'object', properties: { impression: { type: 'string' }, problems: { type: 'array', items: { type: 'string' } } }, required: ['impression', 'problems'], additionalProperties: false };
  return JSON.stringify({
    betas: ['server-side-fallback-2026-07-01'],
    request: {
      ...{ model, max_tokens: 1000, stream: true, fallbacks: 'default', system: [{ type: 'text', text: 'Help.' }] },
      messages: [{ role: 'user', content: [...images, { type: 'text', text }] }],
      ...(tools.length > 0 ? { tools, output_config: { effort: 'high' } } : { output_config: { effort: 'low', format: { type: 'json_schema', schema } } }),
    },
  });
}

const TOOL = { name: 'submit_plan', description: 'Hands in the plan.', input_schema: { type: 'object', properties: { plan: { type: 'string' } } } };

async function leave(question: string): Promise<string> {
  const response = await ask('/questions', { method: 'POST', body: question });
  expect(response.status).toBe(200);
  return ((await response.json()) as { id: string }).id;
}

const start = (id: string) => ask('/answers', { method: 'POST', body: id });
const look = async (id: string, from = 0) => (await (await ask(`/questions/${id}?from=${from}`)).json()) as Progress;

async function answerTo(id: string): Promise<Progress> {
  for (;;) {
    const progress = await look(id);
    if (progress.state === 'over') return progress;
    await sleep(50);
  }
}

const textOf = (pieces: Piece[]) => pieces.map((piece) => (piece.type === 'content_block_delta' && piece.delta.type === 'text_delta' ? piece.delta.text : '')).join('');
const spentNow = async () => ((await (await ask('')).json()) as SiteState).spent;

beforeEach(async () => {
  claude = await FakeClaude.start({ turn: () => [{ tool: 'submit_plan', input: { plan: 'x'.repeat(900) } }] });
  claude.isNetlify = true;
  site = await Site.start(claude.env);
  cookie = '';
});

afterEach(async () => {
  await site.stop();
  await claude.stop();
});

describe('the door of the site', () => {
  it('opens for whoever knows the code, however they write it', async () => {
    const locked = await ask('');
    expect([locked.status, await locked.json()]).toEqual([401, { error: { code: 'locked', message: 'Erişim kodu gerekiyor.' } }]);
    expect((await enter('abcd-efgh-jkmx')).status).toBe(401);
    expect(cookie).toBe('');

    const opened = await enter(' ABCD efgh JKMN ');
    expect(opened.status).toBe(204);
    expect(opened.headers.get('set-cookie')).toMatch(/^studio=[0-9a-f]{64}; Path=\/claude; Max-Age=34560000; HttpOnly; SameSite=Strict$/);
    expect(cookie).not.toContain('abcd');
    const state = await ask('');
    expect(state.headers.get('set-cookie')).toContain(cookie);
    expect(await state.json()).toEqual({ model: 'claude-opus-5-6', spent: 0, limit: 1.2, traffic: expect.any(Number), problem: null, mayPass: false });
  });

  it('is closed for everybody when there is no code, or another one', async () => {
    await enter();
    process.env.APP_CODE = 'another-code';
    expect((await ask('')).status).toBe(401);
    process.env.APP_CODE = '';
    expect((await ask('')).status).toBe(403);
    expect((await enter('')).status).toBe(403);
  });

  it('lets nobody else ask, read or start anything', async () => {
    await enter();
    const id = await leave(questionAbout('Secret?'));
    cookie = 'studio=00';
    const base64 = await picture('red');
    const tries = [
      ask('/questions', { method: 'POST', body: questionAbout('Free?') }),
      ask(`/questions/${id}`),
      ask(`/questions/${id}`, { method: 'DELETE' }),
      ask(`/pictures/${hashOf(base64)}`, { method: 'PUT', body: base64 }),
    ];
    expect((await Promise.all(tries)).map(({ status }) => status)).toEqual([401, 401, 401, 401]);
    expect((await ask(`/pictures/${hashOf(base64)}`)).status).toBe(404);
    await start(id);
    await site.rest();
    expect(claude.requests).toBe(0);
  });
});

describe('a question', () => {
  it('waits for its pictures, and is answered in the background', async () => {
    await enter();
    const base64 = await picture('blue');
    const question = questionAbout('What is this?', [base64, base64]);
    const early = await ask('/questions', { method: 'POST', body: question });
    expect([early.status, await early.json()]).toEqual([409, { missing: [hashOf(base64)] }]);
    expect((await ask(`/pictures/${hashOf(base64)}`, { method: 'PUT', body: 'no picture' })).status).toBe(400);
    expect((await ask(`/pictures/${hashOf(base64)}`, { method: 'PUT', body: base64 })).status).toBe(204);

    const id = await leave(question);
    expect(id).toBe(hashOf(question));
    expect(await look(id)).toMatchObject({ state: 'waiting', pieces: [], problem: null });
    expect((await start(id)).status).toBe(202);
    const { pieces, problem } = await answerTo(id);
    expect(problem).toBeNull();
    expect(JSON.parse(textOf(pieces))).toEqual({ impression: 'Çubuklar.', problems: [] });
    expect(pieces.map(({ type }) => type)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    expect((await look(id, 4)).pieces).toEqual(pieces.slice(4));
    expect(claude.questions).toMatchObject([{ text: 'What is this?', pictures: 2 }]);
    expect(claude.wanted).toEqual([{ model: 'claude-opus-5-6', effort: 'low' }]);
    // 100 tokens in, 50 out, 1000 from the cache and 10 into it.
    await site.rest();
    expect(await spentNow()).toBeCloseTo((100 * 4 + 50 * 20 + 1000 * 0.2 + 10 * 5) / 1e6, 6);
    expect(await stores.questions().get(id)).toBeNull();
  });

  it('shows Claude more pictures than Netlify would take at once', async () => {
    await enter();
    const noise = () => sharp(randomBytes(420 * 420 * 3), { raw: { width: 420, height: 420, channels: 3 } }).jpeg({ quality: 100 }).toBuffer();
    const pictures = await Promise.all([1, 2, 3, 4].map(noise));
    const texts = pictures.map((bytes) => bytes.toString('base64'));
    expect(texts.join('').length).toBeGreaterThan(1e6);
    for (const base64 of texts) await ask(`/pictures/${hashOf(base64)}`, { method: 'PUT', body: base64 });
    const id = await leave(questionAbout('What are these?', texts));
    await start(id);
    expect((await answerTo(id)).problem).toBeNull();
    expect(claude.questions[0]!.images).toEqual(pictures);

    // Whoever has a key of their own may send all of it, and the site need not be open for everybody.
    const address = process.env.ANTHROPIC_BASE_URL!;
    delete process.env.ANTHROPIC_BASE_URL;
    try {
      const question = await readQuestion(await leave(questionAbout('And these?', texts)), site.url);
      expect(picturesOf(question.request).map(({ source }) => source.type === 'base64' && source.data)).toEqual(texts);
    } finally {
      process.env.ANTHROPIC_BASE_URL = address;
    }
  });

  it('is asked again when a picture got lost on its way to Claude', async () => {
    await enter();
    const base64 = await picture('green');
    await ask(`/pictures/${hashOf(base64)}`, { method: 'PUT', body: base64 });
    const id = await leave(questionAbout('What is this?', [base64]));
    await stores.pictures().delete(hashOf(base64));
    await start(id);
    await vi.waitUntil(() => site.requests.some((request) => request.startsWith('GET /claude/pictures/')));
    expect((await ask(`/pictures/${hashOf(base64)}`, { method: 'PUT', body: base64 })).status).toBe(204);
    expect((await answerTo(id)).problem).toBeNull();
    expect(claude.questions).toMatchObject([{ pictures: 1 }]);
  });

  it('is asked only once, however often the page comes back', async () => {
    await enter();
    const question = questionAbout('Once?');
    const id = await leave(question);
    await start(id);
    await vi.waitFor(async () => expect((await look(id)).state).not.toBe('waiting'));
    await start(id);
    await answerTo(id);
    expect(await leave(question)).toBe(id);
    await start(id);
    await site.rest();
    expect(claude.requests).toBe(1);

    expect((await ask(`/questions/${id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await ask(`/questions/${id}`)).status).toBe(404);
    expect(await leave(question)).toBe(id);
    await start(id);
    await answerTo(id);
    expect(claude.requests).toBe(2);
  });

  it('is asked with the model and the effort that the owner has chosen', async () => {
    vi.stubEnv('AI_MODEL', 'claude-sonnet-5-6');
    vi.stubEnv('AI_EFFORT', 'medium');
    await enter();
    const ids = [await leave(questionAbout('A film?', [], [TOOL])), await leave(questionAbout('What is this?'))];
    await Promise.all(ids.map(start));
    const [film] = await Promise.all(ids.map(answerTo));
    vi.unstubAllEnvs();
    expect(claude.wanted.toSorted((a, b) => a.effort.localeCompare(b.effort))).toEqual([
      { model: 'claude-sonnet-5-6', effort: 'low' },
      { model: 'claude-sonnet-5-6', effort: 'medium' },
    ]);
    // Five pieces of the plan came at once, and are one here.
    const drafts = film!.pieces.filter((piece) => piece.type === 'content_block_delta' && piece.delta.type === 'input_json_delta');
    expect(drafts).toHaveLength(1);
  });

  it('is dropped when nobody wants the answer any more', async () => {
    await enter();
    claude.script.pause = () => new Promise(() => {});
    const id = await leave(questionAbout('Never mind?'));
    await start(id);
    await vi.waitFor(async () => expect(textOf((await look(id)).pieces)).toContain('impression'), 10_000);
    await ask(`/questions/${id}`, { method: 'DELETE' });
    await site.rest();
    expect(await stores.answers().get(id)).toBeNull();
    expect(await spentNow()).toBeGreaterThan(0);
  });

  it('tells what the API says when it does not work', async () => {
    await enter();
    claude.script.ask = () => {
      throw new Failure(400, 'invalid_request_error', 'Too many pictures.');
    };
    const id = await leave(questionAbout('Broken?'));
    await start(id);
    expect(await answerTo(id)).toMatchObject({ pieces: [], problem: { status: 400, type: 'invalid_request_error', message: 'Too many pictures.' } });
    await site.rest();
    expect(await spentNow()).toBe(0);
  });
});

describe('a refusal', () => {
  const typesIn = (pieces: Piece[]) => pieces.map((piece) => (piece.type === 'content_block_start' ? `${piece.index} ${piece.content_block.type}` : piece.type)).filter((type) => !/delta|stop/.test(type));

  it('makes another model answer, because Netlify does not do that', async () => {
    await enter();
    claude.script.ask = (_, model) => (model === 'claude-opus-5-6' ? REFUSAL : undefined);
    const id = await leave(questionAbout('Is this allowed?'));
    await start(id);
    const { pieces, problem } = await answerTo(id);
    expect(problem).toBeNull();
    expect(claude.wanted.map(({ model }) => model)).toEqual(['claude-opus-5-6', 'claude-opus-4-8']);
    expect(typesIn(pieces)).toEqual(['message_start', '0 fallback', '1 text']);
    expect(pieces.at(-2)).toMatchObject({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
    await site.rest();
    const [first, second] = [4, 5].map((price) => (100 * price + 50 * price * 5 + 1000 * (price === 4 ? 0.2 : 0.5) + 10 * price * 1.25) / 1e6) as [number, number];
    expect(await spentNow()).toBeCloseTo(first + second, 5);
  });

  it('is told when the other model refuses as well, or is not there', async () => {
    await enter();
    claude.script.ask = () => REFUSAL;
    const both = await leave(questionAbout('Is this allowed?'));
    await start(both);
    expect((await answerTo(both)).pieces.at(-2)).toMatchObject({ delta: { stop_reason: 'refusal', stop_details: { explanation: 'No.' } } });
    claude.script.ask = (_, model) => {
      if (model === 'claude-opus-5-6') return REFUSAL;
      throw new Failure(404, 'not_found_error', 'model: claude-opus-4-8');
    };
    const alone = await leave(questionAbout('And this?'));
    await start(alone);
    const { pieces, problem } = await answerTo(alone);
    expect(problem).toBeNull();
    expect(pieces.at(-2)).toMatchObject({ delta: { stop_reason: 'refusal' } });
  });

  it('is left to the servers of Claude when the site has a key of its own', async () => {
    const { settings } = await import('../../src/site/settings.ts');
    const own = vi.spyOn(settings, 'isThroughNetlify', 'get').mockReturnValue(false);
    claude.isNetlify = false;
    await enter();
    expect(await (await ask('')).json()).toMatchObject({ limit: null });
    // The fake API only takes this request with its beta header.
    const id = await leave(questionAbout('With my key?'));
    await start(id);
    expect((await answerTo(id)).problem).toBeNull();
    own.mockRestore();
  });
});

describe('the cheaper model', () => {
  const thrifty = (text: string, tools: object[] = []) => questionAbout(text, [], tools, 'claude-thrifty');

  it('thinks as much as the page asks for, at its own price', async () => {
    await enter();
    const dear = await leave(questionAbout('What is this?'));
    await start(dear);
    await answerTo(dear);
    await site.rest();
    const before = await spentNow();
    for (const question of [thrifty('What is this?'), thrifty('A film?', [TOOL])]) {
      const id = await leave(question);
      await start(id);
      expect((await answerTo(id)).problem).toBeNull();
    }
    await site.rest();
    expect(claude.wanted).toEqual([
      { model: 'claude-opus-5-6', effort: 'low' },
      { model: 'claude-haiku-5-5', effort: 'low' },
      { model: 'claude-haiku-5-5', effort: 'high' },
    ]);
    expect(await spentNow()).toBeLessThan(before * 1.1);
  });

  it('hands over to another one when it refuses, also where the API would not', async () => {
    const { settings } = await import('../../src/site/settings.ts');
    await enter();
    claude.script.ask = (_, model) => (model === 'claude-haiku-5-5' ? REFUSAL : { impression: 'Çubuklar.', problems: [] });
    for (const isThroughNetlify of [true, false]) {
      const way = vi.spyOn(settings, 'isThroughNetlify', 'get').mockReturnValue(isThroughNetlify);
      claude.isNetlify = isThroughNetlify;
      claude.wanted.length = 0;
      const id = await leave(thrifty(`Is this allowed? ${isThroughNetlify}`));
      await start(id);
      expect(textOf((await answerTo(id)).pieces)).toContain('Çubuklar.');
      expect(claude.wanted.map(({ model }) => model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5']);
      way.mockRestore();
    }
  });
});

describe('a request that comes without access to Claude', () => {
  it('still tells how the site is, and leaves the work to the next one', async () => {
    await enter();
    const id = await leave(questionAbout('Anybody?'));
    const { ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL } = process.env;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;
    const state = await ask('');
    expect([state.status, await state.json()]).toMatchObject([200, { limit: 1.2, problem: expect.stringContaining('Biraz sonra yeniden deneyin'), mayPass: true }]);
    await start(id);
    await site.rest();
    expect(await look(id)).toMatchObject({ state: 'waiting', pieces: [], problem: null });

    Object.assign(process.env, { ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL });
    expect(await (await ask('')).json()).toMatchObject({ problem: null, mayPass: false });
    await start(id);
    expect((await answerTo(id)).problem).toBeNull();
  });
});

describe('the budget', () => {
  const spend = (daysAgo: number, dollars: number) => stores.spending().set(`${Date.now() - daysAgo * DAY}-${dollars * 1e6}-test${daysAgo}`, '1');

  it('stops new films before it is used up, and questions when it is', async () => {
    await enter();
    await spend(40, 5);
    await spend(20, 0.5);
    await spend(3, 0.3);
    expect(await (await ask('')).json()).toMatchObject({ spent: expect.closeTo(0.8), problem: null });
    await spend(1, 0.35);
    const { spent, problem } = (await (await ask('')).json()) as SiteState;
    expect(spent).toBeCloseTo(1.15);
    // What was spent 20 days ago does not count any more after another 11 days. A day more is on the safe side.
    const day = new Date(Date.now() + 12 * DAY).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', timeZone: 'Europe/Istanbul' });
    expect(problem).toContain(`bütçe (1,20 $) doldu. En erken ${day} tarihinde`);
    // A film that was started may go on.
    await leave(questionAbout('Still?'));
    await spend(0, 0.05);
    const refused = await ask('/questions', { method: 'POST', body: questionAbout('More?') });
    expect([refused.status, await refused.json()]).toMatchObject([402, { error: { code: 'budget', message: expect.stringContaining('kaldığı yerden sürer') } }]);
  });

  const film = (wish: string, ...more: string[]) => filmWith('claude', wish, ...more);
  const filmWith = (model: string, wish: string, ...more: string[]) => {
    const { betas, request } = JSON.parse(questionAbout(wish, [], [TOOL], model)) as Question;
    for (const text of more) request.messages.push({ role: 'assistant', content: 'Go on.' }, { role: 'user', content: text });
    return JSON.stringify({ betas, request: { ...request, max_tokens: 64_000 } });
  };
  const answered = async (question: string) => {
    const id = await leave(question);
    await start(id);
    await answerTo(id);
    return { effort: claude.wanted.at(-1)!.effort, room: claude.rooms.at(-1)! };
  };

  it('is never left behind by a single answer', async () => {
    await enter();
    const rich = await answered(film('A film?'));
    expect(rich.room).toBeGreaterThan(50_000);
    await spend(1, 1);
    const poor = await answered(film('Another film?'));
    // What is left of 1.2 dollars, at 20 dollars for a million tokens.
    expect(poor.room).toBeGreaterThan(8000);
    expect(poor.room).toBeLessThan(10_000);
    // The plan of a whole film would not fit any more, but a few words still do.
    await spend(0, 0.07);
    const refused = await ask('/questions', { method: 'POST', body: film('One more?') });
    expect([refused.status, await refused.json()]).toMatchObject([402, { error: { code: 'budget', message: expect.stringMatching(/kalan 0,1[23] \$ “En iyi” için yetmiyor.*“Ekonomik”.*kaldığı yerden sürer/) } }]);
    await leave(questionAbout('A word?'));
    // The cheaper model has room for it.
    expect((await answered(filmWith('claude-thrifty', 'One more?'))).room).toBe(64_000);
    // The same words weigh more when a picture or a long story comes with them.
    expect((await ask('/questions', { method: 'POST', body: questionAbout(`A word? ${'And so on. '.repeat(10_000)}`) })).status).toBe(402);
  });

  it('decides how much Claude thinks, once for every film', async () => {
    await enter();
    expect(await answered(film('A long one?'))).toMatchObject({ effort: 'medium' });
    await spend(1, 0.6);
    expect(await answered(film('A short one?'))).toMatchObject({ effort: 'low' });
    // Another amount would make everything that was said before cost as much as the first time.
    expect(await answered(film('A long one?', 'Shorter, please.'))).toMatchObject({ effort: 'medium' });
    expect(await answered(questionAbout('What is this?'))).toMatchObject({ effort: 'low' });
  });

  it('only counts what its owner pays with the same money', async () => {
    const { settings } = await import('../../src/site/settings.ts');
    await enter();
    await spend(1, 0.5);
    const { traffic } = (await (await ask('')).json()) as SiteState;
    const own = vi.spyOn(settings, 'isThroughNetlify', 'get').mockReturnValue(false);
    claude.isNetlify = false;
    expect(await (await ask('')).json()).toMatchObject({ spent: 0, limit: null });
    expect(await answered(film('With my key?'))).toMatchObject({ effort: 'high', room: 64_000 });
    const mine = (await (await ask('')).json()) as SiteState;
    expect(mine.spent).toBeGreaterThan(0);
    // The credits that are gone do not come back with the key.
    expect(mine.traffic * (21 / 180 / 1e9)).toBeCloseTo(0.7, 3);
    own.mockRestore();
    expect(((await (await ask('')).json()) as SiteState).traffic).toBe(traffic);
  });

  it('is what the owner says', async () => {
    await enter();
    vi.stubEnv('AI_MONTHLY_DOLLARS', '3.5');
    expect(await (await ask('')).json()).toMatchObject({ limit: 3.5 });
    vi.unstubAllEnvs();
  });
});

it('the cleaning at night takes away what is old', async () => {
  const old = { metadata: { at: Date.now() - 1.1 * DAY } };
  const young = { metadata: { at: Date.now() - 0.9 * DAY } };
  await Promise.all([
    ...[stores.pictures(), stores.questions(), stores.answers()].flatMap((store) => [store.set('old', 'x', old), store.set('young', 'x', young), store.set('nameless', 'x')]),
    stores.spending().set(`${Date.now() - 32 * DAY}-1000-a`, '1'),
    stores.spending().set(`${Date.now() - 30 * DAY}-1000-b`, '1'),
  ]);
  await sweep();
  for (const store of [stores.pictures(), stores.questions(), stores.answers()]) expect((await store.list()).blobs.map(({ key }) => key)).toEqual(['young']);
  expect((await stores.spending().list()).blobs).toHaveLength(1);
});

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Content, Message, Tool } from '../../../src/director/claude.ts';
import { ClaudeError, Exhausted, Unreachable } from '../../../src/phone/brain/errors.ts';
import { keepingAnswers } from '../../../src/phone/brain/kept.ts';
import { Claude } from '../../../src/phone/instead/director/claude.ts';
import { config } from '../../../src/phone/instead/server/config.ts';
import { requireRoom } from '../../../src/phone/instead/server/claude.ts';
import { chooseModel } from '../../../src/phone/site/model.ts';
import { enter, problemOnSite, useVisit } from '../../../src/phone/site/visit.ts';
import { sharp } from '../../../src/server/sharp.ts';
import { BEST, THRIFTY } from '../../../src/site/protocol.ts';
import { stores } from '../../../src/site/stores.ts';
import { Failure, FakeClaude } from '../../support/claude.ts';
import { door } from '../../support/page.ts';
import { CODE, Site } from '../../support/site.ts';

/** The page, the functions of its site and something that is as strict as Claude's API, one behind the other. */

let claude: FakeClaude;
let site: Site;

beforeEach(async () => {
  claude = await FakeClaude.start({ turn: () => [] });
  claude.isNetlify = true;
  site = await Site.start(claude.env);
  // What a browser does by itself.
  const usual = fetch;
  let cookie = '';
  vi.stubGlobal('fetch', async (input: URL, init: RequestInit = {}) => {
    if (!String(input).startsWith(site.url)) return usual(input, init);
    const response = await usual(input, { ...init, headers: { cookie } });
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return response;
  });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { baseURI: site.url, visibilityState: 'visible' }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await site.stop();
  await claude.stop();
});

const { signal } = new AbortController();
const schema = z.object({ impression: z.string(), problems: z.array(z.string()) });

const picture = async (color: string): Promise<Content> => {
  const data = (await sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).jpeg().toBuffer()).toString('base64');
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } };
};

const ask = (one: Claude, text: string, pictures: Content[] = []) =>
  one.ask({ system: 'Help.', content: [...pictures, { type: 'text', text }], schema, effort: 'low' });

const started = () => new Claude({ model: 'claude', signal });
const count = (what: string) => site.requests.filter((request) => request.startsWith(what)).length;

describe('the page and its site', () => {
  it('get to know each other with the code', async () => {
    expect(await problemOnSite()).toMatchObject({ message: 'Erişim kodu gerekiyor.' });
    expect(await enter('abcd-efgh-jkmx')).toBe('Kod doğru değil.');
    expect(useVisit.getState().visit).toEqual({ state: 'locked' });
    expect(await enter(CODE)).toBeNull();
    expect(useVisit.getState().visit).toMatchObject({ state: 'open', site: { model: 'claude-opus-5-6', spent: 0, problem: null } });
    expect(await problemOnSite()).toBeNull();
  });

  it('wait a moment when Netlify leaves out the access to Claude', async () => {
    const { ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL } = process.env;
    const usual = setTimeout;
    vi.stubGlobal('setTimeout', (work: (...given: unknown[]) => void, milliseconds: number, ...given: unknown[]) => usual(work, milliseconds / 50, ...given));
    try {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.ANTHROPIC_BASE_URL;
      // The door opens all the same, and the numbers are right.
      expect(await enter(CODE)).toBeNull();
      expect(count('GET /claude')).toBe(1);
      expect(useVisit.getState().visit).toMatchObject({ state: 'open', site: { model: 'claude-opus-5-6', limit: 1.2, mayPass: true } });
      expect((await problemOnSite())?.message).toContain('Site şu an Claude’a ulaşamıyor.');
      expect(count('GET /claude')).toBe(6);

      // From the second request on it is there again.
      const stop = useVisit.subscribe(() => Object.assign(process.env, { ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL }));
      expect(await problemOnSite()).toBeNull();
      stop();
      expect(count('GET /claude')).toBe(8);
    } finally {
      Object.assign(process.env, { ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL });
    }
  });

  it('send every picture once, however often Claude looks at it', async () => {
    await enter(CODE);
    const one = started();
    const [red, blue] = [await picture('red'), await picture('blue')];
    expect(await ask(one, 'What is this?', [red, blue])).toEqual({ impression: 'Çubuklar.', problems: [] });
    await ask(one, 'And now?', [blue, red]);
    expect(claude.questions.map(({ pictures }) => pictures)).toEqual([2, 2]);
    expect(count('PUT')).toBe(2);
    expect(one.cost.total).toMatchObject({ requests: 2 });
    expect(one.cost.total.dollars).toBeGreaterThan(0);
  });

  it('carry a whole conversation, with the pictures in it', async () => {
    await enter(CODE);
    claude.script = { turn: ({ number }) => (number === 1 ? [{ tool: 'look', input: { at: 1 } }] : []) };
    const one = started();
    const tools: Tool[] = [{ name: 'look', description: 'Shows a moment.', input_schema: { type: 'object', properties: { at: { type: 'number' } } } }];
    const messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: 'Make a film.' }, await picture('red')] }];
    const turn = () => one.turn({ system: 'Help.', tools, messages, effort: 'high', maxTokens: 2000 });
    const first = await turn();
    const use = first.content.find((block) => block.type === 'tool_use')!;
    expect(use).toMatchObject({ name: 'look', input: { at: 1 } });
    messages.push({ role: 'assistant', content: first.content as Content[] });
    const shown = [{ type: 'text', text: 'Here.' }, await picture('green')] as Content[];
    messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: shown }] as Content[] });
    // The test complains when anything before the thoughts of the first answer has changed.
    expect((await turn()).stop_reason).toBe('end_turn');
    expect(claude.turns.map(({ pictures }) => pictures)).toEqual([1, 1]);
  });

  it('do not mind when the phone is away while Claude thinks', async () => {
    await enter(CODE);
    const thinking = door();
    claude.script = { turn: () => [], ask: () => thinking.opened.then(() => ({ impression: 'Uzun.', problems: [] })) };
    const answer = ask(started(), 'What is this?');
    await vi.waitUntil(() => claude.questions.length === 1);
    site.isUnreachable = true;
    thinking.open();
    await site.rest();
    site.isUnreachable = false;
    expect(await answer).toEqual({ impression: 'Uzun.', problems: [] });
    expect(claude.requests).toBe(1);
  });

  it('say what is wrong in words that help', async () => {
    await enter(CODE);
    const failing = (failure: Failure) => {
      claude.script = {
        turn: () => [],
        ask: () => {
          throw failure;
        },
      };
      return ask(started(), 'What is this?').then(() => null, (error: unknown) => error);
    };
    const busy = await failing(new Failure(529, 'overloaded_error', 'Overloaded'));
    expect(busy).toBeInstanceOf(Unreachable);
    expect(busy).toMatchObject({ message: 'Claude şu anda yanıt veremiyor. Biraz sonra “Yeniden dene”ye basın, kurgu kaldığı yerden sürer.' });
    const refused = await failing(new Failure(400, 'invalid_request_error', 'messages: too odd'));
    expect(refused).toBeInstanceOf(ClaudeError);
    expect(refused).not.toBeInstanceOf(Unreachable);
    expect(refused).toMatchObject({ details: 'messages: too odd' });
  });

  it('stop when the money for the month is spent, and go on later where they were', async () => {
    await enter(CODE);
    const folder = await mkdtemp(path.join(tmpdir(), 'kept-'));
    const work = () =>
      keepingAnswers(path.join(folder, 'answers'), async () => {
        const one = started();
        await ask(one, 'First?');
        process.env.AI_MONTHLY_DOLLARS ??= '0.0001';
        await ask(one, 'Second?');
      });
    try {
      const spent = await work().then(() => null, (error: unknown) => error);
      expect(spent).toBeInstanceOf(Exhausted);
      expect((spent as Error).message).toContain('kurgu kaldığı yerden sürer');
      expect(await problemOnSite()).toMatchObject({ message: expect.stringContaining('ANTHROPIC_API_KEY') });
      process.env.AI_MONTHLY_DOLLARS = '5';
      await work();
      expect(claude.questions.map(({ text }) => text)).toEqual(['First?', 'Second?']);
      expect(await readdir(folder)).toEqual([]);
    } finally {
      delete process.env.AI_MONTHLY_DOLLARS;
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('tell before a film begins that there is not enough money for it', async () => {
    const footage = (videos: number, images = 0) => [...Array<'video'>(videos).fill('video'), ...Array<'image'>(images).fill('image')];
    const spend = async (dollars: number) => {
      await stores.spending().set(`${Date.now()}-${dollars * 1e6}-test${dollars}`, '1');
      await problemOnSite();
    };
    try {
      await enter(CODE);
      expect(config.claudeModel).toBe(BEST);
      await requireRoom(footage(40, 20));
      await expect(requireRoom(footage(60))).rejects.toThrow('Aylık bütçede 1,20 $ kaldı, bu film ise en az 1,50 $ tutar. Yapay zekâyı “Ekonomik” yapın');
      // What was watched before costs nothing any more.
      await requireRoom([]);
      await spend(0.85);
      await expect(requireRoom(footage(10))).rejects.toThrow('“Ekonomik” yapın');
      chooseModel(THRIFTY);
      expect(config.claudeModel).toBe(THRIFTY);
      await requireRoom(footage(200, 200));
      await spend(0.2);
      await expect(requireRoom(footage(200))).rejects.toThrow(/Daha az dosya kullanın\.$/);
      await requireRoom(footage(30));
    } finally {
      chooseModel(BEST);
    }
  });
});

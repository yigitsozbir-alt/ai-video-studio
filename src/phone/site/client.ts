import Anthropic from '@anthropic-ai/sdk';
import type { Content, Message } from '../../director/claude.ts';
import { mapLimited } from '../../server/parallel.ts';
import { hashOf, isLost, linkTo, ROOT, SITE_ERROR, type Piece, type Problem, type Progress } from '../../site/protocol.ts';
import { ClaudeError, Exhausted, Unreachable } from '../brain/errors.ts';
import { keepAnswer, keptAnswer } from '../brain/kept.ts';
import { setTimeout as sleep } from '../node/timers.ts';
import { call, complaintIn, NoConnection, type Reply } from './calls.ts';
import { lockOut } from './visit.ts';

/**
 * Questions to Claude through the site that the page comes from. The site asks
 * Claude itself and keeps the answer, so the phone may be locked in the meantime,
 * and even the page may be closed.
 */

/** Milliseconds between two looks at an answer. */
const PACE = 1500;
/** Milliseconds after which a question that nobody works on is handed over again. */
const TOO_LONG = 15_000;
/** Milliseconds without a sign of life after which an answer is given up. */
const SILENCE = 75_000;
/** Times that the site may ask for pictures. */
const ROUNDS = 5;
/** The largest number that a timer takes, which is 25 days. */
const FOREVER = 2 ** 31 - 1;

/** Pictures by the hash of their base64. The site only gets those that it does not know yet. */
export type Pictures = Map<string, string>;

/** The SDK reads the answers like those of the API. Only the way to them is another one. */
export const siteClient = (pictures: Pictures): Anthropic =>
  new Anthropic({
    ...{ apiKey: 'on-the-site', baseURL: 'https://site.invalid', dangerouslyAllowBrowser: true },
    // What is worth another try is known here.
    ...{ maxRetries: 0, timeout: FOREVER, streamIdleTimeout: null },
    fetch: (_, init) => ask(init!, pictures),
  });

const hashes = new WeakMap<object, string>();

/** The same content, with links in the place of its pictures. */
export function withLinks(content: readonly Content[], pictures: Pictures): Content[] {
  return content.map((block): Content => {
    if (block.type === 'tool_result' && Array.isArray(block.content)) {
      return { ...block, content: withLinks(block.content as Content[], pictures) as typeof block.content };
    }
    if (block.type !== 'image' || block.source.type !== 'base64') return block;
    const { source } = block;
    const hash = hashes.get(source) ?? hashOf(source.data);
    hashes.set(source, hash);
    pictures.set(hash, source.data);
    return { ...block, source: linkTo(hash) };
  });
}

export const messagesWithLinks = (messages: readonly Message[], pictures: Pictures): Message[] =>
  messages.map((message) => (Array.isArray(message.content) ? ({ ...message, content: withLinks(message.content as Content[], pictures) } as Message) : message));

/** Stands where the SDK would send a request to the API. */
async function ask({ headers, body, signal }: RequestInit, pictures: Pictures): Promise<Response> {
  const betas = new Headers(headers).get('anthropic-beta')?.split(',') ?? [];
  const { stream: _, ...request } = JSON.parse(String(body)) as Record<string, unknown>;
  const pieces = answerTo(JSON.stringify({ betas, request }), pictures, signal!);
  const encoder = new TextEncoder();
  const next = async (controller: ReadableStreamDefaultController<Uint8Array>, piece: IteratorResult<Piece, void>) => {
    if (piece.done) controller.close();
    else controller.enqueue(encoder.encode(`event: ${piece.value.type}\ndata: ${JSON.stringify(piece.value)}\n\n`));
  };

  // What goes wrong before the first word gets the status that the API gave it.
  const first = await pieces.next().catch((error: unknown) => {
    if (error instanceof Failed) return error;
    throw error;
  });
  if (first instanceof Failed) {
    const { status, type, message } = first.problem;
    return new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status, headers: { 'content-type': 'application/json' } });
  }
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => next(controller, first),
    async pull(controller) {
      try {
        await next(controller, await pieces.next());
      } catch (error) {
        if (!(error instanceof Failed)) throw error;
        const { type, message } = error.problem;
        controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type, message } })}\n\n`));
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

/** There is no answer, or no whole one. */
class Failed extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.message);
    this.problem = problem;
  }
}

async function* answerTo(question: string, pictures: Pictures, signal: AbortSignal): AsyncGenerator<Piece, void> {
  const kept = await keptAnswer<Piece[]>(question);
  if (kept) {
    yield* kept;
    return;
  }
  const id = await leave(question, pictures, signal);
  const pieces: Piece[] = [];
  const stop = () => void forget(id);
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (let begun = Number.NEGATIVE_INFINITY; ; await sleep(PACE, undefined, { signal })) {
      const { state, silence, pieces: news, problem } = await look(id, pieces.length, signal);
      pieces.push(...news);
      yield* news;
      if (problem) throw new Failed(problem);
      if (state === 'over') break;
      if (state === 'answering' && silence > SILENCE) throw new Failed({ status: 500, type: 'api_error', message: 'The answer broke off.' });
      if (state === 'waiting' && performance.now() - begun > TOO_LONG) {
        accept(await call(`${ROOT}/answers`, { method: 'POST', body: id }, signal));
        begun = performance.now();
      }
    }
    if (isWhole(pieces)) await keepAnswer(question, pieces);
    await forget(id);
  } catch (error) {
    // The next one who asks the same gets a new answer. Without a connection it goes on later.
    if (error instanceof Failed && error.problem.type !== SITE_ERROR) await forget(id);
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** Whoever asked can do something with it, so it is worth keeping. */
const isWhole = (pieces: readonly Piece[]) => pieces.some((piece) => piece.type === 'message_delta' && ['end_turn', 'tool_use'].includes(piece.delta.stop_reason ?? ''));

/** Leaves a question with the site, with all pictures that it needs. Returns the name of it. */
async function leave(question: string, pictures: Pictures, signal: AbortSignal): Promise<string> {
  for (let round = 1; ; round += 1) {
    const reply = await call(`${ROOT}/questions`, { method: 'POST', body: question }, signal);
    if (reply.status !== 409 || round === ROUNDS) return (accept(reply) as { id: string }).id;
    const { missing } = reply.data as { missing: string[] };
    await mapLimited(missing, 4, async (hash) => {
      const base64 = pictures.get(hash);
      if (!base64) throw new Error(`Nobody knows the picture ${hash}`);
      accept(await call(`${ROOT}/pictures/${hash}`, { method: 'PUT', body: base64 }, signal));
    });
  }
}

async function look(id: string, from: number, signal: AbortSignal): Promise<Progress> {
  const reply = await call(`${ROOT}/questions/${id}?from=${from}`, { cache: 'no-store' }, signal);
  // The answer of yesterday is gone, for example.
  if (reply.status === 404 && reply.data !== null) throw new Failed({ status: 500, type: 'api_error', message: 'The answer is gone.' });
  return accept(reply) as Progress;
}

/** What the site has answered, unless it complains. */
function accept(reply: Reply): unknown {
  if (reply.status < 400) return reply.data;
  const { code, message } = complaintIn(reply);
  if (code === 'locked') lockOut();
  throw new Failed({ status: reply.status, type: SITE_ERROR, message });
}

/** Tells the site that nobody needs an answer any more. If it does not hear that, the answer is gone after a day. */
const forget = (id: string): Promise<unknown> =>
  fetch(new URL(`${ROOT}/questions/${id}`, document.baseURI), { method: 'DELETE', keepalive: true, signal: AbortSignal.timeout(10_000) }).catch(() => {});

const LATER = '“Yeniden dene”ye basın, kurgu kaldığı yerden sürer.';

/** Turns what went wrong into something that tells what to do about it. */
export function explainSite(error: unknown): Error {
  if (error instanceof ClaudeError) return error;
  if (error instanceof Anthropic.APIConnectionError) {
    if (error.cause instanceof NoConnection) return new Unreachable(`Siteye ulaşılamadı. İnternet bağlantınızı kontrol edip ${LATER}`, error.cause.message);
    return error.cause instanceof Error ? error.cause : error;
  }
  if (!(error instanceof Anthropic.APIError)) return error instanceof Error ? error : new Error(String(error));
  const { status, type, apiMessage } = error;
  const details = apiMessage ?? error.message;
  if ((type as string) === SITE_ERROR) return status === 402 ? new Exhausted(details) : new Unreachable(details);
  if (status === 401) return new Unreachable('Claude anahtarı geçersiz. Netlify’daki ANTHROPIC_API_KEY ayarını kontrol edin.', details);
  if (status === 402 || /credit/i.test(details)) return new Exhausted(`Claude için ayrılan bakiye bitti. Bakiye yüklenince ${LATER}`, details);
  if (status === 403) return new Unreachable('Bu sitenin Claude’u kullanma izni yok.', details);
  if (status === 404) return new Unreachable('Bu site seçilen Claude modelini kullanamıyor. Netlify’daki AI_MODEL ayarını değiştirin.', details);
  if (isLost(details)) return new Unreachable(`Claude çekimlerden seçilen kareleri siteden alamadı. Biraz sonra ${LATER}`, details);
  if (status === 413 || /request size/i.test(details)) return new ClaudeError('Bu kadar çok çekim Claude’a bir seferde anlatılamıyor. Birkaçını çıkarıp yeniden deneyin.', details);
  if (status === 429) return new Unreachable(`Claude’a kısa sürede çok soru soruldu. Birkaç dakika sonra ${LATER}`, details);
  if (status === undefined || status >= 500) return new Unreachable(`Claude şu anda yanıt veremiyor. Biraz sonra ${LATER}`, details);
  return new ClaudeError('Claude isteği kabul etmedi.', details);
}

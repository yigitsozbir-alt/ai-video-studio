import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError } from '../server/errors.ts';
import { mapLimited } from '../server/parallel.ts';
import { ask } from './ask.ts';
import { effortFor, noteSpending, roomFor } from './budget.ts';
import { hashIn, picturesOf, ROOT, SITE_ERROR, type Piece, type Problem, type Question } from './protocol.ts';
import { settings } from './settings.ts';
import { readAnswer, stamp, stores, type Answer } from './stores.ts';

/** Milliseconds between two looks at what is new. */
const PACE = 1500;
/** Milliseconds after which an answer gives a sign of life, even without news. */
const BEAT = 6000;
/** Times that an answer is written before it is given up. */
const WRITES = 4;

/**
 * Lets Claude answer a question that the page has left here, and writes the answer
 * down while it comes. It never throws, because Netlify would do it again then.
 * `address` is where Claude finds the site.
 */
export async function answerQuestion(id: string, address: string): Promise<void> {
  let dollars = 0;
  try {
    const report = await Report.on(id);
    if (!report) return;
    try {
      const question = await readQuestion(id, address);
      for await (const piece of ask(question, report.signal, (cost) => (dollars += cost))) report.add(piece);
      await report.finish(null);
    } catch (error) {
      await report.finish(problemOf(error));
    }
  } catch (error) {
    console.error(`The question ${id} could not be answered:`, error);
  } finally {
    if (dollars > 0) await noteSpending(id, dollars).catch((error: unknown) => console.error(`${dollars} dollars could not be written down:`, error));
  }
}

export async function readQuestion(id: string, address: string): Promise<Question> {
  const question = (await stores.questions().get(id, { type: 'json' })) as Question | null;
  if (!question) throw new Error('The question is gone');
  const { request } = question;
  // How much Claude thinks about a film is what the owner of the site can change. Small questions stay as they are then.
  const effort = settings.effort ? (request.tools?.length ? settings.effort : null) : settings.isThroughNetlify ? await effortFor(request) : null;
  if (effort) request.output_config = { ...request.output_config, effort };
  request.max_tokens = await roomFor(request);
  const pictures = picturesOf(request);
  if (settings.isThroughNetlify) {
    // A free account may send 0.8 MB at once, which is not even one look at the footage. So Claude fetches the pictures.
    for (const picture of pictures) picture.source = { type: 'url', url: new URL(`/${ROOT}/pictures/${hashIn(picture)}`, address).href };
  } else {
    const hashes = [...new Set(pictures.map(hashIn))];
    const found = await mapLimited(hashes, 8, async (hash) => [hash, hash && (await stores.pictures().get(hash, { type: 'text' }))] as const);
    const data = new Map(found);
    for (const picture of pictures) {
      const base64 = data.get(hashIn(picture));
      if (!base64) throw new Error('A picture is gone');
      picture.source = { type: 'base64', media_type: 'image/jpeg', data: base64 };
    }
  }
  return question;
}

function problemOf(error: unknown): Problem {
  if (error instanceof HttpError) return { status: error.status, type: SITE_ERROR, message: error.message };
  if (error instanceof Anthropic.APIError && !(error instanceof Anthropic.APIConnectionError)) {
    // Without a status the answer broke off, and only its type tells why.
    return { status: error.status ?? 500, type: error.type ?? 'api_error', message: error.apiMessage ?? error.message };
  }
  return { status: 500, type: 'api_error', message: error instanceof Error ? error.message : String(error) };
}

/** The stored answer, which only one of us may write. */
class Report {
  readonly #id: string;
  readonly #by = randomUUID();
  readonly #pieces: Piece[] = [];
  readonly #unwanted = new AbortController();
  readonly #end = new AbortController();
  #etag: string;
  #writing: Promise<void> = Promise.resolve();
  /** Pieces that were written down. They do not change any more, because the page may have read them. */
  #fixed = 0;
  #at = 0;

  private constructor(id: string, etag: string) {
    this.#id = id;
    this.#etag = etag;
  }

  /** Null when somebody else does it, or nobody wants it any more. */
  static async on(id: string): Promise<Report | null> {
    const found = await readAnswer(id);
    if (found?.answer.state !== 'waiting') return null;
    const report = new Report(id, found.etag);
    if (!(await report.#write('answering', null))) return null;
    report.#writing = report.#keepWriting();
    return report;
  }

  /** Aborted when nobody wants the answer any more. */
  get signal(): AbortSignal {
    return this.#unwanted.signal;
  }

  add(piece: Piece): void {
    const last = this.#pieces.length > this.#fixed ? this.#pieces.at(-1)! : null;
    if (!last || !join(last, piece)) this.#pieces.push(piece);
  }

  async finish(problem: Problem | null): Promise<void> {
    this.#end.abort();
    await this.#writing;
    if (this.signal.aborted) return;
    await this.#write('over', problem);
    await stores.questions().delete(this.#id);
  }

  async #keepWriting(): Promise<void> {
    while (!this.#end.signal.aborted) {
      await sleep(PACE, undefined, { signal: this.#end.signal }).catch(() => {});
      const hasNews = this.#pieces.length > this.#fixed || Date.now() - this.#at > BEAT;
      if (!hasNews || this.#end.signal.aborted) continue;
      if (!(await this.#write('answering', null))) return this.#unwanted.abort();
    }
  }

  /** False when it is not ours any more. */
  async #write(state: Answer['state'], problem: Problem | null): Promise<boolean> {
    this.#fixed = this.#pieces.length;
    this.#at = Date.now();
    const answer: Answer = { state, at: this.#at, by: this.#by, pieces: this.#pieces, problem };
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { modified, etag } = await stores.answers().setJSON(this.#id, answer, { ...stamp(), onlyIfMatch: this.#etag });
        if (modified) {
          this.#etag = etag!;
          return true;
        }
        const found = await readAnswer(this.#id);
        if (found?.answer.by !== this.#by) return false;
        this.#etag = found.etag;
        // It had arrived, and only the reply was lost.
        if (found.answer.at === answer.at) return true;
      } catch (error) {
        if (attempt === WRITES) {
          console.warn(`The answer ${this.#id} could not be written down:`, error);
          return false;
        }
      }
      await sleep(300 * attempt);
    }
  }
}

const TEXTS = { text_delta: 'text', thinking_delta: 'thinking', input_json_delta: 'partial_json' } as const;

/** Puts a piece of text behind the one before it. False when it is something else. */
function join(before: Piece, piece: Piece): boolean {
  if (before.type !== 'content_block_delta' || piece.type !== 'content_block_delta') return false;
  const field = TEXTS[piece.delta.type as keyof typeof TEXTS];
  if (!field || before.index !== piece.index || before.delta.type !== piece.delta.type) return false;
  const [target, more] = [before.delta, piece.delta] as unknown as [Record<string, string>, Record<string, string>];
  target[field] = target[field]! + more[field]!;
  return true;
}

import Anthropic from '@anthropic-ai/sdk';
import type { BetaRawMessageDeltaEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEAREST, dollarsFor, type Usage } from '../director/cost.ts';
import { isLost, type Piece, type Question } from './protocol.ts';
import { settings } from './settings.ts';

/** Who is asked when a safety check stops the model. */
const SECOND: Record<string, string | undefined> = {
  'claude-fable-5-2': 'claude-opus-4-8',
  'claude-opus-5-6': 'claude-opus-4-8',
  'claude-opus-5-5': 'claude-opus-4-8',
  'claude-sonnet-5-6': 'claude-sonnet-5',
  'claude-sonnet-5-5': 'claude-sonnet-5',
  'claude-haiku-5-5': 'claude-sonnet-5',
};
/** For these the API itself asks nobody else. */
const ALONE = /^claude-haiku-/;

/** Repeats while Claude is busy. They last for more than a minute, which is how Netlify counts what an account may use. */
const REPEATS = 14;
/** Times that Claude may try to fetch the pictures. */
const FETCHES = 4;
/** Tokens that a model writes in a second, about. */
const PACE = 80;

/** Lets Claude answer. `onCost` hears what that has cost, even when nobody waits for the end. */
export async function* ask({ betas, request }: Question, signal: AbortSignal, onCost: (dollars: number) => void): AsyncGenerator<Piece> {
  const client = new Anthropic({ maxRetries: REPEATS });
  const model = settings.modelFor(request.model);
  const send = async function* (body: object) {
    const params = { ...request, model, ...body, stream: true as const };
    yield* metered(await untilSeen(() => client.beta.messages.create(params, { signal }), signal), onCost);
  };
  if (!settings.isThroughNetlify && !ALONE.test(model)) {
    yield* send({ betas });
    return;
  }
  // Netlify passes no beta features on either. The change to another model is one of them, so it is made here.
  const refusal = yield* until(isRefusal, send({ fallbacks: undefined }));
  if (!refusal) return;
  const second = SECOND[model];
  if (second) {
    try {
      const { shift } = refusal;
      const block = { type: 'fallback' as const, from: { model }, to: { model: second }, trigger: { type: 'refusal' as const, category: null } };
      yield { type: 'content_block_start', index: shift, content_block: block };
      yield { type: 'content_block_stop', index: shift };
      for await (const piece of send({ fallbacks: undefined, model: second })) {
        if (piece.type !== 'message_start') yield 'index' in piece ? { ...piece, index: piece.index + shift + 1 } : piece;
      }
      return;
    } catch (error) {
      signal.throwIfAborted();
      console.warn(`${second} could not take over:`, error);
    }
  }
  yield refusal.piece;
  yield { type: 'message_stop' };
}

/** Pictures that are links can get lost like every other download. An answer without them costs nothing. */
async function untilSeen<Answer>(send: () => Promise<Answer>, signal: AbortSignal): Promise<Answer> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await send();
    } catch (error) {
      if (attempt === FETCHES || !(error instanceof Anthropic.BadRequestError) || !isLost(error.message)) throw error;
      await sleep(attempt * 1000, undefined, { signal });
    }
  }
}

const isRefusal = (piece: Piece): piece is BetaRawMessageDeltaEvent => piece.type === 'message_delta' && piece.delta.stop_reason === 'refusal';

/** Hands the pieces on until one of a kind comes. Returns it, with the number that the next block would have. */
async function* until<Kind extends Piece>(isIt: (piece: Piece) => piece is Kind, pieces: AsyncIterable<Piece>): AsyncGenerator<Piece, { piece: Kind; shift: number } | null> {
  let shift = 0;
  let isOpen = false;
  for await (const piece of pieces) {
    if (isIt(piece)) {
      if (isOpen) yield { type: 'content_block_stop', index: shift - 1 };
      return { piece, shift };
    }
    if (piece.type === 'content_block_start') [shift, isOpen] = [piece.index + 1, true];
    if (piece.type === 'content_block_stop') isOpen = false;
    yield piece;
  }
  return null;
}

async function* metered(pieces: AsyncIterable<Piece>, onCost: (dollars: number) => void): AsyncGenerator<Piece> {
  let message: { model: string; usage: Usage; since: number; isWhole: boolean } | null = null;
  try {
    for await (const piece of pieces) {
      if (piece.type === 'message_start') message = { model: piece.message.model, usage: piece.message.usage, since: Date.now(), isWhole: false };
      if (piece.type === 'message_delta' && message) {
        const known = Object.entries(piece.usage).filter(([, count]) => count !== null);
        message = { ...message, usage: { ...message.usage, ...Object.fromEntries(known) }, isWhole: true };
      }
      yield piece;
    }
  } finally {
    if (message) {
      const { model, usage, since, isWhole } = message;
      // Nobody says how much was written when an answer ends in the middle.
      const all = isWhole ? usage : { ...usage, output_tokens: Math.ceil(((Date.now() - since) / 1000) * PACE) };
      onCost(dollarsFor(model, all) ?? dollarsFor(DEAREST, { ...all, iterations: null })!);
    }
  }
}

import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { WorkloadIdentityError } from '@anthropic-ai/sdk/lib/credentials/types';
import type {
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaMessageStreamParams,
  BetaRawMessageStreamEvent,
  BetaTool,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { setTimeout as sleep } from 'node:timers/promises';
import type { z } from 'zod';
import type { Effort } from '../core/edit.ts';
import { config } from '../server/config.ts';
import { CostMeter } from './cost.ts';
import { ClaudeError, Refusal } from './errors.ts';

export { ClaudeError, Refusal };

/** Everything that is said to Claude goes through here: repeats, refusals, errors and what it costs. */

export type Content = BetaContentBlockParam;
export type Message = BetaMessageParam;
export type Tool = BetaTool;

/**
 * When a safety check stops an answer by mistake, another model of Anthropic
 * answers the same request, instead of the whole edit failing.
 */
const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as const;

/** Answers of a fixed shape are never longer than this. */
const MOST_TOKENS = 20_000;
/** Repeats in a row of an answer that arrived broken. */
const REPEATS = 2;

interface AskOptions<Schema extends z.ZodType> {
  system: string;
  content: Content[];
  schema: Schema;
  effort: Effort;
  maxTokens?: number;
}

interface TurnOptions {
  system: string;
  tools: Tool[];
  messages: Message[];
  effort: Effort;
  maxTokens: number;
  /** The input of a tool while it is being written: the JSON so far. */
  onDraft?: (tool: string, json: string) => void;
}

interface ClaudeOptions {
  model: string;
  signal: AbortSignal;
  client?: Anthropic;
  /** Turns an error of the API into one that says what to do about it. */
  explain?: (error: unknown, model: string) => Error;
}

export class Claude {
  readonly model: string;
  readonly cost = new CostMeter();
  readonly #client: Anthropic;
  readonly #signal: AbortSignal;
  readonly #explain: NonNullable<ClaudeOptions['explain']>;

  constructor({ model, signal, client, explain: words = explain }: ClaudeOptions) {
    this.model = model;
    this.#signal = signal;
    this.#explain = words;
    // Busy moments and rate limits are waited out by the client itself.
    this.#client = client ?? new Anthropic({ maxRetries: 6, timeout: config.claudeTimeout });
  }

  /** Costs nothing. Finds out whether there is a key, and whether it may use the model. */
  async check(): Promise<void> {
    try {
      await this.#client.models.retrieve(this.model, {}, { signal: this.#signal, maxRetries: 2 });
    } catch (error) {
      this.#signal.throwIfAborted();
      throw this.#explain(error, this.model);
    }
  }

  /** A question with an answer of a fixed shape. */
  async ask<Schema extends z.ZodType>({ system, content, schema, effort, maxTokens = MOST_TOKENS }: AskOptions<Schema>): Promise<z.infer<Schema>> {
    const { type, schema: shape } = betaZodOutputFormat(schema);
    for (let attempt = 0; ; attempt += 1) {
      const message = await this.#message(system, {
        max_tokens: maxTokens,
        messages: [{ role: 'user', content }],
        output_config: { effort, format: { type, schema: shape } },
      });
      const answer = message.stop_reason === 'end_turn' ? schema.safeParse(jsonOf(message)) : null;
      if (answer?.success) return answer.data;
      if (attempt === REPEATS) {
        const reason = answer?.error.issues.slice(0, 3).map(({ path, message: text }) => `${path.join('.')}: ${text}`).join('; ');
        throw new ClaudeError('Claude beklenen biçimde yanıt vermedi.', reason ?? `stop_reason: ${message.stop_reason}`);
      }
    }
  }

  /** The next message of a conversation with tools. The caller adds it to the conversation. */
  turn({ system, tools, messages, effort, maxTokens, onDraft }: TurnOptions): Promise<BetaMessage> {
    let [tool, json] = ['', ''];
    return this.#message(
      system,
      {
        ...{ max_tokens: maxTokens, tools, messages, output_config: { effort } },
        // Everything so far is read from the cache with the next message.
        cache_control: { type: 'ephemeral' },
      },
      (event) => {
        if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
          [tool, json] = [event.content_block.name, ''];
        } else if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
          json += event.delta.partial_json;
          onDraft?.(tool, json);
        }
      },
    );
  }

  /** Asks, and waits until all of the answer has arrived. */
  async #message(
    system: string,
    request: Omit<BetaMessageStreamParams, 'model' | 'system' | 'betas' | 'fallbacks'>,
    onEvent?: (event: BetaRawMessageStreamEvent) => void,
  ): Promise<BetaMessage> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const stream = this.#client.beta.messages.stream(
          {
            ...FALLBACK,
            ...request,
            betas: [...FALLBACK.betas],
            model: this.model,
            system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          },
          { signal: this.#signal },
        );
        if (onEvent) stream.on('streamEvent', onEvent);
        const message = await stream.finalMessage();
        this.cost.add(message.model, message.usage);
        if (message.stop_reason === 'refusal') throw refusal(message);
        if (message.stop_reason !== 'schema_enforcement_failed') return message;
        if (attempt === REPEATS) throw new ClaudeError('Claude yanıtını tamamlayamadı.', 'schema_enforcement_failed');
      } catch (error) {
        this.#signal.throwIfAborted();
        // The failed answer was never added to a conversation, so asking again is safe.
        if (attempt === REPEATS || !isBroken(error)) throw this.#explain(error, this.model);
        await sleep(2000 * (attempt + 1), undefined, { signal: this.#signal });
      }
    }
  }
}

/** The connection dropped, the servers were busy halfway through, or a tool input was no JSON. */
function isBroken(error: unknown): boolean {
  if (error instanceof ClaudeError || error instanceof Anthropic.CredentialsError) return false;
  if (!(error instanceof Anthropic.APIError)) return true;
  if (error instanceof Anthropic.APIConnectionError) return true;
  return error.type === 'overloaded_error' || error.type === 'api_error';
}

/**
 * The part of a message that may be sent back. After another model took over in
 * the middle of an answer, the thoughts and calls of the first one have to go.
 */
export function echoOf({ content }: Pick<BetaMessage, 'content'>): Content[] {
  const last = content.findLastIndex((block) => block.type === 'fallback');
  const isPrivate = (type: string) => type === 'thinking' || type === 'redacted_thinking' || type === 'tool_use';
  return content.filter((block, index) => index > last || !isPrivate(block.type)) as Content[];
}

function jsonOf({ content }: BetaMessage): unknown {
  const last = content.findLastIndex((block) => block.type === 'fallback');
  const text = content
    .slice(last + 1)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('');
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const refusal = ({ stop_details: details }: BetaMessage) =>
  new Refusal(
    'Claude bu içerik üzerinde çalışmayı reddetti.',
    details?.type === 'refusal' ? (details.explanation ?? details.category ?? null) : null,
  );

/** Turns an error of the API into one that says what to do about it. */
export function explain(error: unknown, model: string): Error {
  if (error instanceof ClaudeError) return error;
  if (error instanceof Anthropic.CredentialsError) {
    return new ClaudeError(
      'Claude hesabı bağlı değil. Sunucuda “ant auth login” çalıştırın ya da ANTHROPIC_API_KEY ayarını verip yeniden başlatın. README’deki “Claude” bölümü ikisini de anlatır.',
    );
  }
  if (error instanceof WorkloadIdentityError) {
    // Without a status the reason names files of this server.
    const reason = error.statusCode === null ? null : error.message;
    return new ClaudeError('Claude oturumunun süresi dolmuş. Sunucuda “ant auth login” ile yeniden giriş yapın.', reason);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    const cause = error.cause instanceof Error ? error.cause.message : null;
    return new ClaudeError('Claude’a ulaşılamadı. Sunucunun internet bağlantısını kontrol edin.', cause ?? error.message);
  }
  if (!(error instanceof Anthropic.APIError)) return error instanceof Error ? error : new Error(String(error));
  const { status, apiMessage } = error;
  const details = apiMessage ?? error.message;
  if (status === 401) return new ClaudeError('Claude girişi geçersiz. API anahtarını kontrol edin ya da yeniden giriş yapın.', details);
  if (status === 402) return new ClaudeError('Claude hesabının bakiyesi yetmiyor ya da ödemesinde bir sorun var.', details);
  if (status === 403) return new ClaudeError('Bu Claude girişinin modeli kullanma izni yok.', details);
  if (status === 404) return new ClaudeError(`Bu Claude hesabı “${model}” modelini kullanamıyor.`, details);
  if (status === 413) return new ClaudeError('Claude’a gönderilen istek çok büyük oldu.', details);
  if (status === 429) return new ClaudeError('Claude hesabının kullanım sınırına ulaşıldı. Biraz bekleyip yeniden deneyin.', details);
  if (status === undefined || status >= 500) return new ClaudeError('Claude şu anda yanıt veremiyor. Biraz sonra yeniden deneyin.', details);
  return new ClaudeError('Claude isteği kabul etmedi.', details);
}

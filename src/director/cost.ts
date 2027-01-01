import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Cost } from '../core/edit.ts';

type Counts = Pick<BetaUsage, 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'>;
/** The counts are those of the model that gave the answer. When another one refused before, `iterations` lists both. */
export type Usage = Counts & Partial<Pick<BetaUsage, 'iterations'>>;

interface Price {
  input: number;
  output: number;
  read: number;
  write: number;
}

/** Dollars for a million tokens. Models that are missing here are counted, but not priced. `long` is for requests with more than `LONG` tokens. */
const PRICES: Record<string, (Price & { long?: Price }) | undefined> = {
  'claude-fable-5-2': { input: 8, output: 40, read: 0.2, write: 10 },
  'claude-opus-5-6': { input: 4, output: 20, read: 0.2, write: 5 },
  'claude-opus-5-5': { input: 4, output: 20, read: 0.2, write: 5 },
  'claude-opus-4-8': { input: 5, output: 25, read: 0.5, write: 6.25 },
  'claude-sonnet-5-6': { input: 2, output: 10, read: 0.1, write: 2.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, read: 0.1, write: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, read: 0.2, write: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, read: 0.01, write: 0.125, long: { input: 0.5, output: 2.5, read: 0.05, write: 0.625 } },
};
const LONG = 100_000;

/** For whoever has to be on the safe side with a model that is missing. */
export const DEAREST = 'claude-fable-5-2';

/** What a model costs when this many tokens are sent to it. */
export function priceOf(model: string, tokens: number): Price | null {
  const price = PRICES[model];
  return (tokens > LONG && price?.long) || price || null;
}

/** Null when the price of a model is unknown. */
export function dollarsFor(model: string, usage: Usage): number | null {
  const attempts: Array<Counts & { model?: string | null }> = usage.iterations?.length ? usage.iterations : [usage];
  let dollars = 0;
  for (const attempt of attempts) {
    const { input_tokens: fresh, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: written } = attempt;
    const price = priceOf(attempt.model ?? model, fresh + (read ?? 0) + (written ?? 0));
    if (!price) return null;
    dollars += (fresh * price.input + output * price.output + (read ?? 0) * price.read + (written ?? 0) * price.write) / 1e6;
  }
  return dollars;
}

export class CostMeter {
  #cost: Cost = { requests: 0, input: 0, output: 0, dollars: 0 };

  add(model: string, usage: Usage): void {
    const { requests, input, output, dollars } = this.#cost;
    const added = dollarsFor(model, usage);
    this.#cost = {
      requests: requests + 1,
      input: input + usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
      output: output + usage.output_tokens,
      dollars: dollars === null || added === null ? null : dollars + added,
    };
  }

  get total(): Cost {
    return { ...this.#cost };
  }
}

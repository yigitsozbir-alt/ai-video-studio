import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Cost } from '../core/edit.ts';

type Counts = Pick<BetaUsage, 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'>;
/** The counts are those of the model that gave the answer. When another one refused before, `iterations` lists both. */
export type Usage = Counts & Partial<Pick<BetaUsage, 'iterations'>>;

/** Dollars for a million tokens. Models that are missing here are counted, but not priced. */
export const PRICES: Record<string, { input: number; output: number; read: number; write: number } | undefined> = {
  'claude-fable-5-2': { input: 8, output: 40, read: 0.2, write: 10 },
  'claude-opus-5-6': { input: 4, output: 20, read: 0.2, write: 5 },
  'claude-opus-5-5': { input: 4, output: 20, read: 0.2, write: 5 },
  'claude-opus-4-8': { input: 5, output: 25, read: 0.5, write: 6.25 },
  'claude-sonnet-5-6': { input: 2, output: 10, read: 0.1, write: 2.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, read: 0.1, write: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, read: 0.2, write: 2.5 },
};

/** Null when the price of a model is unknown. */
export function dollarsFor(model: string, usage: Usage): number | null {
  const attempts: Array<Counts & { model?: string | null }> = usage.iterations?.length ? usage.iterations : [usage];
  let dollars = 0;
  for (const attempt of attempts) {
    const price = PRICES[attempt.model ?? model];
    if (!price) return null;
    const { input_tokens: fresh, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: written } = attempt;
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

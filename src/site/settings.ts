import { EFFORTS, type Effort } from '../core/edit.ts';

/** What the owner of the site has set on Netlify. Read on use, so tests can change it. */

/**
 * Dollars for Claude in 31 days when Netlify pays for it with the credits of the
 * account. A free account has 300 of them, and a dollar takes 180. The rest is
 * for everything else, because without credits all sites of the account stop.
 */
const CREDITS_IN_DOLLARS = 1.2;

export const settings = {
  /** Lets people in. Without it nobody gets in, because every question costs something. */
  get code() {
    return process.env.APP_CODE || null;
  },
  get model() {
    return process.env.AI_MODEL || 'claude-opus-5-6';
  },
  /** Null leaves it to the page. */
  get effort(): Effort | null {
    return EFFORTS.find((effort) => effort === process.env.AI_EFFORT) ?? null;
  },
  get hasKey() {
    return Boolean(process.env.ANTHROPIC_API_KEY);
  },
  /** Netlify sets this address, but not for somebody who brings a key of their own. */
  get isThroughNetlify() {
    return Boolean(process.env.ANTHROPIC_BASE_URL);
  },
  /** Where everybody finds the site. Netlify sets it, also for versions of the site that only its owner sees. */
  get address(): string | null {
    return process.env.URL || null;
  },
  /** Dollars for Claude in 31 days. Null is no limit. */
  get limit(): number | null {
    const text = process.env.AI_MONTHLY_DOLLARS;
    const value = Number(text);
    if (text && Number.isFinite(value) && value >= 0) return value;
    return settings.isThroughNetlify ? CREDITS_IN_DOLLARS : null;
  },
};

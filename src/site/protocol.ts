import type { BetaImageBlockParam, BetaMessageStreamParams, BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createHash } from 'node:crypto';

/**
 * What the page and its site on Netlify say to each other. An answer of Claude
 * takes minutes, and a phone is put away in the meantime. So the page leaves its
 * question with the site and comes back for the answer, as often as it wants.
 */

/** Where the site is found, next to the page. */
export const ROOT = 'claude';

/** What the page asks for in the place of a model: the best one, or one that costs a fraction of it. */
export const BEST = 'claude';
export const THRIFTY = 'claude-thrifty';

/** What the site is like at the moment. */
export interface SiteState {
  model: string;
  /** Dollars in the last 31 days: for Claude, and for files from Drive where both are paid with the same credits. */
  spent: number;
  /** Null when nobody has set one. */
  limit: number | null;
  /** Bytes that may still come from Drive. */
  traffic: number;
  /** Why no film can be started. */
  problem: string | null;
  /** Whether that may be over in a moment. */
  mayPass: boolean;
}

/** Bytes of a file from Drive in one answer. Netlify gives a function 20 MB and a minute for it. */
export const DRIVE_PART = 5 * 1024 * 1024;

export interface Question {
  /** Features of the API that have to be asked for. */
  betas: string[];
  request: BetaMessageStreamParams;
}

/** A piece of an answer, as Claude's API sends it. */
export type Piece = BetaRawMessageStreamEvent;

/** Why an answer did not come, in the words of the API. */
export interface Problem {
  status: number;
  type: string;
  message: string;
}

export interface Progress {
  state: 'waiting' | 'answering' | 'over';
  /** Milliseconds since the last sign of life. */
  silence: number;
  /** What has come since the last time. */
  pieces: Piece[];
  problem: Problem | null;
}

/** Problems of the site itself. Their messages are written for people. */
export const SITE_ERROR = 'site_error';

/** Pictures and questions are named after their text, so the same one is never sent, asked or paid twice. */
export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Every picture goes to the site once. In a question this stands in its place, with the hash of its base64 behind it. */
const PICTURE = 'picture:';

export const linkTo = (hash: string): BetaImageBlockParam['source'] => ({ type: 'url', url: `${PICTURE}${hash}` });

/** The hash of a picture that was sent before. */
export const hashIn = ({ source }: BetaImageBlockParam): string | null => (source.type === 'url' && source.url.startsWith(PICTURE) ? source.url.slice(PICTURE.length) : null);

/** Whether the API complains that it could not fetch a picture. */
export const isLost = (complaint: string): boolean => /unable to download/i.test(complaint);

/** Every picture of a request, wherever it stands. */
export function picturesOf({ messages }: Pick<BetaMessageStreamParams, 'messages'>): BetaImageBlockParam[] {
  const pictures: BetaImageBlockParam[] = [];
  for (const { content } of messages) {
    for (const block of Array.isArray(content) ? content : []) {
      const parts = block.type === 'tool_result' && Array.isArray(block.content) ? block.content : [block];
      for (const part of parts) if (part.type === 'image') pictures.push(part);
    }
  }
  return pictures;
}

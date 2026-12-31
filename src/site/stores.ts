import { getStore } from '@netlify/blobs';
import type { Problem, Progress, Piece } from './protocol.ts';

/** Everything that the site remembers. Netlify keeps it, and a daily cleaning takes away what is old. */

export interface Answer {
  state: Progress['state'];
  /** When it was written. */
  at: number;
  /** Who works on it. */
  by: string | null;
  pieces: Piece[];
  problem: Problem | null;
}

const open = (name: string) => getStore({ name, consistency: 'strong' });

export const stores = {
  /** The base64 of pictures, by its hash. */
  pictures: () => open('pictures'),
  /** Questions that wait, by the hash of their text. */
  questions: () => open('questions'),
  /** Answers, by the hash of their question. */
  answers: () => open('answers'),
  /** What Claude has cost. All of it stands in the names. */
  spending: () => open('spending'),
};

export const isHash = (text: string | undefined): text is string => /^[0-9a-f]{64}$/.test(text ?? '');

/** For the cleaning, which has to know how old something is. */
export const stamp = () => ({ metadata: { at: Date.now() } });

export async function readAnswer(id: string): Promise<{ answer: Answer; etag: string } | null> {
  const found = await stores.answers().getWithMetadata(id, { type: 'json' });
  return found?.data ? { answer: found.data as Answer, etag: found.etag! } : null;
}

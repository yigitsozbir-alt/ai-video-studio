import type * as server from '../../../music/compose.ts';
import { perform } from '../../../music/perform.ts';
import { inWorker } from '../../in-worker.ts';

export { loadComposition } from '../../../music/compose.ts';
export type { Composition } from '../../../music/compose.ts';

/** Playing a piece takes seconds in which the page could not answer. */
export const compose: typeof server.compose = async (score, { label, into, signal }) => {
  // What is wrong with a score is said here. A thread can only pass on a text.
  perform(score);
  return inWorker('compose', { score, label, into }, { signal });
};

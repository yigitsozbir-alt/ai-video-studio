import type * as server from '../../../worker/mixdown.ts';
import { inWorker } from '../../in-worker.ts';

export { master } from '../../../worker/mixdown.ts';
export type { Mix, MixJob, SoundSource } from '../../../worker/mixdown.ts';

/** Mixing takes a while in which the page could not answer. */
export const mixSound: typeof server.mixSound = ({ document, sources, signal }, file, onProgress) =>
  inWorker('mix', { document, sources, file }, { signal, onReport: onProgress });

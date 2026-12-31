import type * as server from '../../../analysis/speech.ts';

export type { SpeechSource, Transcription } from '../../../analysis/speech.ts';

/** Nobody listens without the models, see models.ts. */
export const transcribe: typeof server.transcribe = async () => new Map();

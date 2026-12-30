import type { ProjectDocument } from '../core/document.ts';
import type { ExportStage } from '../core/export.ts';
import type { SoundSource } from './mixdown.ts';

/** What the server and the render process tell each other. */

export interface RenderJob {
  document: ProjectDocument;
  /** Files on disk, and what is known about them, for every asset the document uses. */
  files: Record<string, SoundSource & { picture: string | null }>;
  output: string;
  shortSide: number;
  /** x264 quality: lower is better and larger. */
  crf: number;
  concurrency: number | null;
  browserExecutable: string | null;
  licenseKey: string | null;
}

export type ToWorker = { type: 'render'; job: RenderJob } | { type: 'cancel' };

export type FromWorker =
  | { type: 'progress'; stage: ExportStage; fraction: number }
  | { type: 'done' }
  | { type: 'failed'; message: string };

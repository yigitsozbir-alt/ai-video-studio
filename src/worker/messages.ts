import type { Transcriber } from '../core/analysis.ts';
import type { AssetKind, MediaInfo } from '../core/asset.ts';
import type { ProjectDocument } from '../core/document.ts';
import type { ExportStage } from '../core/export.ts';
import type { SpeechRange } from '../core/sound.ts';
import type { SoundSource } from './mixdown.ts';

/** What the server and its worker processes tell each other. */

export type ToWorker<Job> = { type: 'start'; job: Job } | { type: 'cancel' };

export type FromWorker<Report> =
  | { type: 'report'; report: Report }
  | { type: 'done' }
  | { type: 'failed'; message: string };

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

export interface RenderReport {
  stage: ExportStage;
  fraction: number;
}

/** A source to analyse. The results are written into its folder. */
export interface AnalysisSource {
  id: string;
  kind: AssetKind;
  directory: string;
  media: MediaInfo;
  hasPicture: boolean;
  hasSound: boolean;
  /** Parts that are missing. */
  measure: boolean;
  listen: boolean;
}

export interface AnalysisJob {
  sources: AnalysisSource[];
  /** Folder of the models that listen. */
  models: string;
  /** Null when there is nothing to listen to. */
  transcriber: Transcriber | null;
}

export const ANALYSIS_STAGES = ['measuring', 'fetching', 'listening', 'transcribing'] as const;
export type AnalysisStage = (typeof ANALYSIS_STAGES)[number];

export type AnalysisReport =
  /** `id` is the source that is being worked on, when there is a single one. */
  | { type: 'progress'; stage: AnalysisStage; fraction: number; id: string | null }
  | { type: 'measured'; id: string; problem: string | null }
  | { type: 'heard'; id: string; problem: string | null; speech: SpeechRange[] };

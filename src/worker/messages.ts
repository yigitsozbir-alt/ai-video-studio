import type { Transcriber } from '../core/analysis.ts';
import type { AssetKind, MediaInfo, QuarterTurns } from '../core/asset.ts';
import type { ProjectDocument } from '../core/document.ts';
import type { Brief, Cost, EditError, EditMoment, EditNews, EditResult, Effort } from '../core/edit.ts';
import type { ExportStage } from '../core/export.ts';
import type { SpeechRange } from '../core/sound.ts';
import type { MadeVersion } from '../director/describe.ts';
import type { FootageRecord } from '../director/footage.ts';
import type { NewSound } from '../server/assets.ts';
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
  files: Record<string, SoundSource & { picture: string | null; turn: QuarterTurns }>;
  output: string;
  /** Folder of the parts that are drawn already. It outlives an export that was interrupted. */
  parts: string;
  /** Folders of finished videos that may show some of it. */
  earlier: string[];
  shortSide: number;
  /** x264 quality: lower is better and larger. */
  crf: number;
  /** Browsers that draw at the same time. Null chooses by the size of the machine. */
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
  /** How its picture is turned. */
  turn: QuarterTurns;
  /** Files to look at and to listen to. */
  picture: string | null;
  sound: string | null;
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

export interface DirectJob {
  /** Folder of the edit. The film is written there. */
  directory: string;
  brief: Brief;
  /** Name of the language that the person reads, in English. */
  language: string;
  footage: FootageRecord[];
  /** Music that was written for the film before. */
  music: FootageRecord[];
  /** The film that is to be changed. Null for a new one. */
  earlier: { document: ProjectDocument; version: MadeVersion | null; requests: string[] } | null;
  model: string;
  effort: Effort;
  /** Pictures of all footage together that are watched. */
  pictures: number;
  /** Requests to Claude at the same time. */
  parallel: number;
  browserExecutable: string | null;
}

/** What the director hands over, as film.json. */
export interface Film extends MadeVersion {
  result: EditResult;
  /** Everything that was made for it and plays in it. */
  sounds: NewSound[];
  /** Names of the composed music in the plan, by asset. */
  music: Record<string, string>;
}
export const FILM_FILE = 'film.json';

export type DirectReport =
  | { type: 'moment'; moment: EditMoment }
  | { type: 'news'; news: EditNews }
  /** Something the person should know about the result. */
  | { type: 'warning'; text: string }
  | { type: 'cost'; cost: Cost }
  /** Why there will be no film, in words for the person. */
  | { type: 'problem'; error: EditError };

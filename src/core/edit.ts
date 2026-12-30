import type { AspectRatio } from './document.ts';
import type { ExportJob } from './export.ts';

/** A film that the AI makes from the footage of a project, from the wish to the finished video. */

/** What the person wants. Null leaves a decision to the AI. */
export interface Brief {
  /** In their own words. */
  request: string;
  aspect: AspectRatio | null;
  seconds: number | null;
  captions: boolean | null;
  music: boolean | null;
}

export const MOST_REQUEST = 4000;
export const FILM_SECONDS = { least: 3, most: 3600 } as const;

/** How thoroughly the model thinks. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export type EditStatus = 'queued' | 'working' | 'done' | 'failed';

export const EDIT_STAGES = ['preparing', 'analysing', 'watching', 'directing', 'rendering'] as const;
export type EditStage = (typeof EDIT_STAGES)[number];

/** What is being done within a stage. `waiting`: other work on the server comes first. */
export type EditStep =
  | 'waiting'
  | 'measuring'
  | 'fetching'
  | 'listening'
  | 'transcribing'
  | 'opening'
  | 'writing'
  | 'reviewing'
  | 'preparing'
  | 'rendering'
  | 'finishing';

/** Where the work is right now. */
export interface EditMoment {
  stage: EditStage;
  step: EditStep | null;
  /** 0 to 1 of the step, or of the stage without one. Null where nobody can know. */
  fraction: number | null;
  /** Shots of the plan that is being written. */
  shots: number | null;
}

/** Something that happens on the way, for the person who is waiting. */
export type EditNews =
  | { kind: 'watched'; assetId: string; name: string; summary: string }
  /** What the director is doing, in its own words. */
  | { kind: 'note'; text: string }
  | { kind: 'version'; shots: number; seconds: number }
  | { kind: 'review' };
export type EditEvent = { at: string } & EditNews;

export interface EditShot {
  id: string;
  /** Null for an empty screen. */
  assetId: string | null;
  /** Seconds in the source. */
  from: number;
  to: number;
  /** Seconds in the film. */
  start: number;
  seconds: number;
  why: string;
}

/** The film in words. */
export interface EditResult {
  title: string;
  summary: string;
  decisions: string[];
  /** What of the request could not be done. */
  missing: string | null;
  aspect: AspectRatio;
  seconds: number;
  shots: EditShot[];
}

export interface Cost {
  requests: number;
  /** Tokens that were read, from the cache or not. */
  input: number;
  output: number;
  /** Null when the price of a model is unknown. */
  dollars: number | null;
}

export interface EditError {
  message: string;
  /** The original words of a service, such as Claude's API. */
  detail: string | null;
}

/** One edit as the browser sees it. */
export interface EditJob {
  id: string;
  /** Counts the edits of a project from 1. */
  number: number;
  status: EditStatus;
  brief: Brief;
  /** True when it changes a film that was there, instead of making a new one. */
  isChange: boolean;
  createdAt: string;
  finishedAt: string | null;
  /** Null when nothing is being done. For a failed edit, where it stopped. */
  moment: EditMoment | null;
  events: EditEvent[];
  /** What could not be used or kept, in sentences. */
  warnings: string[];
  error: EditError | null;
  result: EditResult | null;
  /** Null until it is rendered, and after somebody deleted it. */
  video: ExportJob | null;
  cost: Cost | null;
}

/** A timeline that was changed by hand and then made way for another one. */
export interface KeptTimeline {
  id: string;
  at: string;
  /** The edit that it grew from. Null when it was made by hand from the start. */
  editId: string | null;
  seconds: number;
}

/** Everything about the films of a project. */
export interface EditList {
  /** Newest first. */
  edits: EditJob[];
  kept: KeptTimeline[];
  /** What is on the timeline now. */
  current: {
    /** The edit that it comes from. */
    editId: string | null;
    /** True when it was changed by hand since, or made by hand. */
    isByHand: boolean;
    isEmpty: boolean;
  };
}

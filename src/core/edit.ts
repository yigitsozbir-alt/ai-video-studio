import { z } from 'zod';
import { ASPECT_RATIO_IDS, documentDuration, isMediaClip, isPlayingClip, type AspectRatio, type ProjectDocument } from './document.ts';
import type { ExportJob } from './export.ts';
import { sourceRange } from './source-time.ts';
import { mainTrack } from './tracks.ts';

/** A film that the AI makes from the footage of a project, from the wish to the finished video. */

export const MOST_REQUEST = 4000;
export const FILM_SECONDS = { least: 3, most: 3600 } as const;

/** What the person wants. Null leaves a decision to the AI. */
export const briefSchema = z.object({
  /** In their own words. */
  request: z.string().max(MOST_REQUEST),
  aspect: z.enum(ASPECT_RATIO_IDS).nullable(),
  seconds: z.number().min(FILM_SECONDS.least).max(FILM_SECONDS.most).nullable(),
  captions: z.boolean().nullable(),
  music: z.boolean().nullable(),
});
export type Brief = z.infer<typeof briefSchema>;

/** How thoroughly the model thinks. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export type EditStatus = 'queued' | 'working' | 'done' | 'failed';

export const EDIT_STAGES = ['preparing', 'analysing', 'watching', 'directing', 'rendering'] as const;
export type EditStage = (typeof EDIT_STAGES)[number];

/** What is being done within a stage. `waiting`: other work on the server comes first. `orienting`: finding out which way is up. */
export type EditStep =
  | 'waiting'
  | 'orienting'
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
  /** Footage that was recorded on its side, and is the right way up now. */
  | { kind: 'turned'; assetIds: string[] }
  | { kind: 'watched'; assetId: string; name: string; summary: string }
  /** What the director is doing, in its own words. */
  | { kind: 'note'; text: string }
  | { kind: 'version'; seconds: number; shots: DraftShot[] }
  | { kind: 'review' };
export type EditEvent = { at: string } & EditNews;

/** Tells whether somebody knows all of these events already. */
export const stampOf = (events: readonly EditEvent[]): string => `${events.length} ${events.at(-1)?.at ?? ''}`.trim();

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

/** What is seen in a film that is still being made. */
export type DraftShot = Pick<EditShot, 'assetId' | 'from' | 'to' | 'seconds'>;

/** What is seen on a timeline, whoever made it. */
export function shotsOf(document: ProjectDocument): DraftShot[] {
  const { fps } = document.settings;
  const shots: DraftShot[] = [];
  let at = 0;
  const leaveEmptyUntil = (frame: number) => {
    if (frame > at) shots.push({ assetId: null, from: 0, to: 0, seconds: (frame - at) / fps });
  };
  for (const clip of mainTrack(document).clips.toSorted((a, b) => a.start - b.start)) {
    leaveEmptyUntil(clip.start);
    const { start, end } = isPlayingClip(clip) ? sourceRange(clip, fps) : { start: 0, end: 0 };
    shots.push({ assetId: isMediaClip(clip) ? clip.assetId : null, from: start, to: end, seconds: clip.duration / fps });
    at = clip.start + clip.duration;
  }
  leaveEmptyUntil(documentDuration(document));
  return shots;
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
  /** When the work began, the last time. Null before that. */
  startedAt: string | null;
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

/** An edit as it is sent to somebody who follows it. The events are null when they know all of them. */
export type EditUpdate = Omit<EditJob, 'events'> & { events: EditEvent[] | null };

/** A timeline that was changed by hand and then made way for another one. */
export interface KeptTimeline {
  id: string;
  at: string;
  /** The edit that it grew from. Null when it was made by hand from the start. */
  editId: string | null;
  seconds: number;
}

/** Where a file plays. */
export interface AssetUses {
  /** On the timeline as it is now. */
  timeline: boolean;
  /** Numbers of the edits whose films play it. */
  versions: number[];
  /** Timelines that were put aside and play it. */
  kept: number;
}

/** Everything about the films of a project. */
export interface EditList {
  /** Name of the project. */
  name: string;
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
    /** Seconds. */
    seconds: number;
    shots: DraftShot[];
    /** What was rendered from exactly this timeline: a finished video, or else the newest attempt. */
    video: ExportJob | null;
  };
}

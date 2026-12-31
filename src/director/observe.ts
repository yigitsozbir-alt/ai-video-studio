import path from 'node:path';
import { z } from 'zod';
import type { QuarterTurns } from '../core/asset.ts';
import { clamp } from '../core/time.ts';
import { writeJson } from '../server/files.ts';
import { mapLimited } from '../server/parallel.ts';
import { Refusal, type Claude, type Content } from './claude.ts';
import { describeLines, describeSounds, hearingNote, pictureTimeline, uprightShare } from './facts.ts';
import type { Footage } from './footage.ts';
import { inQuestions, readFrame, sheetsOf, type FrameOptions, type WantedFrame } from './frames.ts';
import { LIMITS } from './limits.ts';
import { toJpeg } from './pictures.ts';
import { photoPrompt, watchingPrompt } from './prompts.ts';
import { chooseSeconds } from './sampling.ts';

/** Watches the footage once and keeps notes about it, so later edits do not have to watch it again. */

export const OBSERVATION_VERSION = 2;

const SHOTS = ['wide', 'medium', 'close', 'detail', 'aerial', 'screen'] as const;
const CROPS = ['easy', 'tight', 'impossible'] as const;

const grade = z.number().int().min(1).max(5);
const momentFields = {
  what: z.string(),
  shot: z
    .enum(SHOTS)
    .describe(
      'How large the subject is, in the words of film makers. wide: people from head to toe or smaller, or a place. medium: a person from the knees or the waist up, or a thing with some space around it. close: head and shoulders, or a thing that fills the picture. detail: only a part, such as hands, eyes or a wheel. aerial: from the air. screen: a recording of a display.',
    ),
  subject: z.string(),
  upright: z
    .enum(CROPS)
    .describe(
      'Whether it still works in an upright 9:16 crop, which shows as much of the width as is said with the footage. easy: everything that matters fits. tight: parts of the subject are cut off, but it can be understood. impossible: it needs the whole width.',
    ),
  quality: grade,
  interest: grade,
  problems: z.string(),
};

const notesSchema = z.object({
  summary: z.string(),
  cast: z.array(z.string()).describe('People, animals and things that matter, each in the few words you use for them in the moments.'),
  moments: z
    .array(
      z.object({
        start: z.number().describe('Second in the video.'),
        end: z.number(),
        ...momentFields,
        events: z.array(z.object({ second: z.number(), what: z.string().describe('In two to eight words.') })),
        best: z.object({ start: z.number(), end: z.number() }),
        peak: z.number().nullable(),
      }),
    )
    .describe('In the order they happen, without gaps.'),
});
type Notes = z.infer<typeof notesSchema>;

const videosSchema = z.object({
  videos: z.array(z.object({ label: z.string(), ...notesSchema.shape })).describe('One for every video.'),
});

const photosSchema = z.object({
  photos: z.array(z.object({ label: z.string(), summary: z.string(), ...momentFields })).describe('One for every photo.'),
});

export interface Moment {
  start: number;
  end: number;
  what: string;
  shot: (typeof SHOTS)[number];
  subject: string;
  /** How well it can be cropped to an upright picture. */
  upright: (typeof CROPS)[number];
  /** What happens at an exact second. */
  events: Array<{ second: number; what: string }>;
  quality: number;
  interest: number;
  problems: string;
  best: { start: number; end: number };
  peak: number | null;
}

export interface Observation {
  version: typeof OBSERVATION_VERSION;
  summary: string;
  cast: string[];
  /** A photo has a single one. */
  moments: Moment[];
  /** How the picture was turned. Missing when it was as it was recorded. */
  turn?: QuarterTurns;
}

export interface WatchOptions extends FrameOptions {
  claude: Claude;
  /** Name of the language that the person reads, in English. */
  language: string;
  /** Pictures for all of the footage together. */
  budget: number;
  /** Requests at the same time. */
  parallel: number;
  /** Called after each piece of footage with its notes. */
  onWatched: (footage: Footage, observation: Observation) => void;
  /** Claude does not want to look at a piece of footage. It stays without notes. */
  onRefused: (footage: Footage) => void;
  onProgress: (fraction: number) => void;
}

const isWatched = ({ kind, observation }: Footage) => kind === 'audio' || observation?.version === OBSERVATION_VERSION;

/** Fills in `observation` of everything with a picture. */
export async function watchFootage(footage: readonly Footage[], options: WatchOptions): Promise<void> {
  const { budget, parallel, onWatched, onRefused, onProgress } = options;
  const missing = footage.filter((item) => !isWatched(item) && item.file);
  const videos = missing.filter(({ kind }) => kind === 'video');
  const photos = missing.filter(({ kind }) => kind === 'image');
  // Chosen for all of the footage, so that the rest is asked in the same way after an interruption.
  const all = footage.filter(({ kind, file }) => kind === 'video' && file);
  const seconds = chooseSeconds(
    all.map(({ assetId, media, analysis }) => ({ id: assetId, duration: media.duration, picture: analysis?.picture ?? null })),
    Math.max(all.length, budget - footage.filter(({ kind, file }) => kind === 'image' && file).length),
  );

  const parts = videos.flatMap((video) => partsOf(video, seconds.get(video.assetId)!));
  const total = parts.reduce((sum, part) => sum + part.seconds.length, 0) + photos.length;
  let done = 0;
  const count = (pictures: number) => onProgress(total === 0 ? 1 : (done += pictures) / total);
  const finish = async (item: Footage, notes: Observation) => {
    const observation = item.turn === 0 ? notes : { ...notes, turn: item.turn };
    item.observation = observation;
    await writeJson(path.join(item.directory, 'observation.json'), observation);
    onWatched(item, observation);
  };

  const refused = new Set<Footage>();
  const notes = new Map<Part, Notes>();
  const watch = async (group: Part[]) => {
    const wanted = group.filter(({ video }) => !refused.has(video));
    const watched = await notesAbout(wanted, (some) => watchParts(some, options));
    count(group.reduce((sum, part) => sum + part.seconds.length, 0));
    for (const [index, part] of wanted.entries()) {
      const { video } = part;
      const found = watched[index];
      if (!found) {
        if (!refused.has(video)) onRefused(video);
        refused.add(video);
        continue;
      }
      notes.set(part, found);
      const siblings = parts.filter((other) => other.video === video);
      if (siblings.every((other) => notes.has(other))) await finish(video, joinNotes(siblings.map((other) => ({ part: other, notes: notes.get(other)! }))));
    }
  };
  const look = async (group: Footage[]) => {
    for (const [index, observation] of (await notesAbout(group, (some) => describePhotos(some, options))).entries()) {
      if (observation) await finish(group[index]!, observation);
      else onRefused(group[index]!);
    }
    count(group.length);
  };
  const questions = [
    ...inQuestions(parts, { most: LIMITS.videos, size: 'small', picturesOf: (part) => part.seconds.map(() => part.video.media) }).map((group) => () => watch(group)),
    ...inQuestions(photos, { most: LIMITS.photos, size: 'large', picturesOf: ({ media }) => [media] }).map((group) => () => look(group)),
  ];
  await mapLimited(questions, parallel, (ask) => ask());
}

/**
 * One piece of footage that Claude does not want to see must not stop the whole
 * film. It is enough for a refusal of all that were shown with it, so each of
 * them gets its own chance, and so does one that the answer left out.
 */
async function notesAbout<Item, Found>(items: Item[], ask: (items: Item[]) => Promise<Array<Found | null>>): Promise<Array<Found | null>> {
  if (items.length === 0) return [];
  const answer = await ask(items).catch((error: unknown) => {
    if (error instanceof Refusal) return null;
    throw error;
  });
  if (items.length === 1) return answer ?? [null];
  const found: Array<Found | null> = [];
  for (const [index, item] of items.entries()) found.push(answer?.[index] ?? (await notesAbout([item], ask))[0]!);
  return found;
}

interface Part {
  video: Footage;
  from: number;
  to: number;
  seconds: number[];
  /** From 1. */
  number: number;
  count: number;
}

export function partsOf(video: Footage, seconds: number[]): Part[] {
  const count = Math.max(1, Math.ceil(seconds.length / LIMITS.watched));
  const starts = Array.from({ length: count }, (_, index) => Math.round((index * seconds.length) / count));
  return starts.map((start, index) => {
    const next = starts[index + 1];
    const between = (position: number) => (seconds[position - 1]! + seconds[position]!) / 2;
    return {
      video,
      from: index === 0 ? 0 : between(start),
      to: next === undefined ? video.media.duration : between(next),
      seconds: seconds.slice(start, next),
      ...{ number: index + 1, count },
    };
  });
}

/** In the order of the parts. Null for one that the answer left out. */
async function watchParts(parts: Part[], options: WatchOptions): Promise<Array<Notes | null>> {
  const { claude, language } = options;
  const wanted = parts.flatMap(({ video, seconds }) =>
    seconds.map((second): WantedFrame => ({ footage: video.file!, second, label: `${video.label} ${second.toFixed(1)}` })),
  );
  const sheets = await sheetsOf(wanted, 'small', options);
  const question = {
    system: watchingPrompt(language, parts.length === 1),
    content: [{ type: 'text', text: parts.map(factsAbout).join('\n\n') }, ...sheets.map(({ data }) => pictureOf(data))] satisfies Content[],
    effort: 'medium',
  } as const;
  if (parts.length === 1) return [await claude.ask({ ...question, schema: notesSchema })];
  const { videos } = await claude.ask({ ...question, schema: videosSchema });
  return parts.map(({ video }) => videos.find(({ label }) => label === video.label) ?? null);
}

/** What is known about a part of a video without looking at it. */
function factsAbout({ video, from, to, number, count }: Part): string {
  const { label, name, media, analysis } = video;
  const sounds = describeSounds(video, from, to);
  const lines = describeLines(video, from, to);
  return [
    `Video ${label}, file "${name}", ${[`${media.duration.toFixed(1)} s long`, `${media.width}×${media.height}`, `${Math.round(media.fps)} pictures per second`, ...uprightShare(media)].join(', ')}.`,
    ...(count > 1 ? [`This is part ${number} of ${count}: seconds ${from.toFixed(1)} to ${to.toFixed(1)}. Only describe these.`] : []),
    ...(analysis?.picture ? ['', 'Measured (seconds, then the camera and the picture):', ...pictureTimeline(analysis.picture, from, to)] : []),
    ...cutsNote(video, from, to),
    '',
    ...(media.hasAudio && video.listening ? [`Can be heard: ${sounds.join('; ') || 'nothing that was recognised'}`] : []),
    ...hearingNote(video),
    ...(lines.length > 0 ? ['Is said:', ...lines] : []),
  ].join('\n');
}

function cutsNote({ analysis }: Footage, from: number, to: number): string[] {
  const cuts = (analysis?.picture?.cuts ?? []).filter((cut) => cut > from && cut < to);
  return cuts.length === 0 ? [] : ['', `The video is edited already. It cuts at ${cuts.map((cut) => cut.toFixed(2)).join(', ')}.`];
}

export const pictureOf = (jpeg: Buffer): Content => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') },
});

/** Repairs what a model gets slightly wrong, and joins the parts of a long video. */
export function joinNotes(parts: Array<{ part: Pick<Part, 'from' | 'to'>; notes: Notes }>): Observation {
  const moments = parts.flatMap(({ part: { from, to }, notes }) =>
    notes.moments
      .map((moment): Moment => {
        const start = clamp(moment.start, from, to);
        const end = clamp(moment.end, start, to);
        const best = { start: clamp(moment.best.start, start, end), end: clamp(moment.best.end, start, end) };
        const isUseful = best.end - best.start >= 0.2;
        return {
          ...moment,
          ...{ start: tidy(start), end: tidy(end) },
          best: isUseful ? { start: tidy(best.start), end: tidy(best.end) } : { start: tidy(start), end: tidy(end) },
          peak: moment.peak === null ? null : tidy(clamp(moment.peak, start, end)),
          events: moment.events
            .filter(({ second }) => second >= start - 0.1 && second <= end + 0.1)
            .map(({ second, what }) => ({ second: tidy(clamp(second, start, end)), what }))
            .toSorted((a, b) => a.second - b.second),
        };
      })
      .filter(({ start, end }) => end - start >= 0.1)
      .toSorted((a, b) => a.start - b.start),
  );
  return {
    version: OBSERVATION_VERSION,
    summary: parts.map(({ notes }) => notes.summary).join(' '),
    cast: [...new Set(parts.flatMap(({ notes }) => notes.cast))],
    moments,
  };
}

const tidy = (second: number) => Math.round(second * 10) / 10;

async function describePhotos(photos: Footage[], options: WatchOptions): Promise<Observation[]> {
  const factsOf = ({ label, name, media }: Footage) => `Photo ${label}, file "${name}", ${[`${media.width}×${media.height}`, ...uprightShare(media)].join(', ')}`;
  const content: Content[] = [];
  if (LIMITS.isShared) {
    const sheets = await sheetsOf(photos.map(({ file, label }) => ({ footage: file!, second: 0, label })), 'large', options);
    content.push({ type: 'text', text: [...photos.map(factsOf), 'They share sheets, each with its label above it:'].join('\n') }, ...sheets.map(({ data }) => pictureOf(data)));
  } else {
    for (const photo of photos) {
      const picture = await readFrame(photo.file!, 0, { width: 1000, height: 1000 }, options);
      content.push({ type: 'text', text: `${factsOf(photo)}:` }, pictureOf(await toJpeg(picture)));
    }
  }
  const { photos: found } = await options.claude.ask({ system: photoPrompt(options.language), content, schema: photosSchema, effort: 'medium' });
  return photos.map(({ label }, index) => {
    const { summary, label: _, ...note } = found.find((one) => one.label === label) ?? found[index] ?? UNSEEN;
    const moment: Moment = { ...note, start: 0, end: 0, events: [], best: { start: 0, end: 0 }, peak: null };
    return { version: OBSERVATION_VERSION, summary, cast: [], moments: [moment] };
  });
}

/** For a photo that the answer left out. */
const UNSEEN = {
  ...{ label: '', summary: '', what: 'Nobody described this photo. Look at it before using it.', shot: 'medium' as const, subject: '' },
  ...{ upright: 'tight' as const, quality: 3, interest: 3, problems: '' },
};

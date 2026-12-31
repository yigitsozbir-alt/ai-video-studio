import path from 'node:path';
import { z } from 'zod';
import type { PictureMeasures } from '../core/analysis.ts';
import { ASPECT_RATIOS } from '../core/document.ts';
import { clamp } from '../core/time.ts';
import { readJson, writeJson } from '../server/files.ts';
import { mapLimited } from '../server/parallel.ts';
import { isCropped, type Sighting } from './camera.ts';
import type { Claude, Content } from './claude.ts';
import type { Compiled } from './compile.ts';
import type { Footage } from './footage.ts';
import { formatFor, groupCells, inQuestions, readFrame, type FrameOptions } from './frames.ts';
import { LIMITS } from './limits.ts';
import { pictureOf } from './observe.ts';
import { toJpeg, type RawPicture } from './pictures.ts';
import type { PictureItem, Plan } from './plan.ts';
import { findingPrompt } from './prompts.ts';
import { drawSheet, layOut } from './sheet.ts';
import type { Span } from './speech-cuts.ts';

/** Finds the subject of every picture that is cropped, so the crop can stay on it. */

const MOST_PER_ITEM = 14;

const boxesSchema = z.object({
  pictures: z.array(
    z.object({
      picture: z.number().int().describe('Number of the picture.'),
      visible: z.boolean().describe('False when the subject is not in the picture. The numbers do not matter then.'),
      left: z.number().int(),
      top: z.number().int(),
      right: z.number().int(),
      bottom: z.number().int(),
      x: z.number().int().describe('The point of the subject that matters most, across.'),
      y: z.number().int().describe('The same point, down.'),
    }),
  ),
});
type Found = z.infer<typeof boxesSchema>['pictures'][number];

interface Look {
  item: string;
  footage: Footage;
  second: number;
  subject: string;
}

interface FinderOptions extends FrameOptions {
  claude: Claude;
  parallel: number;
}

/** What was found in a source, by second and subject. Null where the subject was not in the picture. */
type Known = Record<string, Sighting | null>;
interface StoredSightings {
  version: typeof SIGHTINGS_VERSION;
  known: Known;
}
const SIGHTINGS_VERSION = 1;

const fileOf = ({ directory }: Footage) => path.join(directory, 'sightings.json');

/** Whatever it finds is kept next to the footage, so later edits do not have to look again. */
export class SubjectFinder {
  readonly #options: FinderOptions;
  readonly #known = new Map<string, Known>();

  constructor(options: FinderOptions) {
    this.#options = options;
  }

  /** Sightings for `compilePlan`, by the id of the item. The list is empty where the subject was not found. */
  async find(plan: Plan, compiled: Compiled, footage: ReadonlyMap<string, Footage>): Promise<Map<string, Sighting[]>> {
    const looks = looksFor(plan, compiled, footage);
    await Promise.all(sourcesOf(looks).map((source) => this.#load(source)));
    const missing = new Map(looks.filter((look) => !(keyOf(look) in this.#knownOf(look))).map((look) => [`${look.footage.assetId}/${keyOf(look)}`, look]));
    const all = [...missing.values()];
    const questions = inQuestions(all, { most: LIMITS.searched, size: 'search', picturesOf: (look) => [look.footage.media] });
    try {
      await mapLimited(questions, this.#options.parallel, (question) => this.#ask(question));
    } finally {
      await Promise.all(sourcesOf(all).map((source) => this.#save(source)));
    }

    const sightings = new Map<string, Sighting[]>();
    for (const look of looks) {
      const sighting = this.#knownOf(look)[keyOf(look)];
      sightings.set(look.item, [...(sightings.get(look.item) ?? []), ...(sighting ? [sighting] : [])]);
    }
    return sightings;
  }

  #knownOf({ footage }: Pick<Look, 'footage'>): Known {
    return this.#known.get(footage.assetId)!;
  }

  async #load(source: Footage): Promise<void> {
    if (this.#known.has(source.assetId)) return;
    const stored = await readJson<StoredSightings>(fileOf(source));
    this.#known.set(source.assetId, stored?.version === SIGHTINGS_VERSION ? stored.known : {});
  }

  async #save(source: Footage): Promise<void> {
    await writeJson(fileOf(source), { version: SIGHTINGS_VERSION, known: this.#knownOf({ footage: source }) } satisfies StoredSightings);
  }

  async #ask(looks: readonly Look[]): Promise<void> {
    const pictures = await mapLimited(looks, PARALLEL, ({ footage, second }) =>
      readFrame(footage.file!, second, formatFor('search', footage.media).cell, this.#options),
    );
    const { content, places } = await (LIMITS.isShared ? showTogether(looks, pictures) : showOneByOne(looks, pictures));
    const { pictures: answers } = await this.#options.claude.ask({ system: findingPrompt(LIMITS.isShared), content, schema: boxesSchema, effort: 'low' });
    for (const [index, look] of looks.entries()) {
      const found = answers.find(({ picture }) => picture === index + 1);
      this.#knownOf(look)[keyOf(look)] = found?.visible ? sightingOf(found, look.second, places[index]!) : null;
    }
  }
}

/** Pictures that are read at the same time. */
const PARALLEL = 6;

/** Where a picture lies on what is shown, in pixels. */
interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Shown {
  content: Content[];
  /** In the order of the pictures. */
  places: Place[];
}

async function showOneByOne(looks: readonly Look[], pictures: readonly RawPicture[]): Promise<Shown> {
  const content: Content[] = [];
  for (const [index, picture] of pictures.entries()) {
    const text = `Picture ${index + 1}, ${picture.width}×${picture.height} pixels. Subject: ${looks[index]!.subject}`;
    content.push({ type: 'text', text }, pictureOf(await toJpeg(picture)));
  }
  return { content, places: pictures.map(({ width, height }) => ({ left: 0, top: 0, width, height })) };
}

async function showTogether(looks: readonly Look[], pictures: readonly RawPicture[]): Promise<Shown> {
  const [content, places]: [Content[], Place[]] = [[], []];
  for (const { cells, columns } of groupCells(pictures.map((picture, index) => ({ label: String(index + 1), picture })), 'search')) {
    const { width, height, cells: laid } = layOut(cells.map(({ picture }) => picture), columns);
    const subjects = cells.map(({ label }) => `Picture ${label}. Subject: ${looks[Number(label) - 1]!.subject}`);
    content.push({ type: 'text', text: [`A sheet of ${width}×${height} pixels with these pictures:`, ...subjects].join('\n') }, pictureOf(await drawSheet(cells, columns)));
    for (const [index, { label, picture }] of cells.entries()) {
      places[Number(label) - 1] = { ...laid[index]!.picture, width: picture.width, height: picture.height };
    }
  }
  return { content, places };
}

const keyOf = ({ second, subject }: Look) => `${second}/${subject}`;
const sourcesOf = (looks: readonly Look[]) => [...new Set(looks.map(({ footage }) => footage))];

/** Pixels of what was shown as parts of the picture. Null when they are somewhere else. */
export function sightingOf(found: Omit<Found, 'picture' | 'visible'>, second: number, place: Place): Sighting | null {
  const across = (value: number) => clamp((value - place.left) / place.width, 0, 1);
  const down = (value: number) => clamp((value - place.top) / place.height, 0, 1);
  const [left, right, top, bottom] = [across(found.left), across(found.right), down(found.top), down(found.bottom)];
  if (right - left < 0.005 || bottom - top < 0.005) return null;
  return {
    ...{ second, x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top },
    main: { x: clamp(across(found.x), left, right), y: clamp(down(found.y), top, bottom) },
  };
}

/** The pictures that show where to crop. */
export function looksFor(plan: Plan, { shots, overlays }: Pick<Compiled, 'shots' | 'overlays'>, footage: ReadonlyMap<string, Footage>): Look[] {
  const canvas = ASPECT_RATIOS[plan.format.aspect];
  const pictures: Array<[PictureItem, Span]> = [
    ...shots.map(({ shot, pieces }): [PictureItem, Span] => [shot, [pieces[0]!.from, pieces.at(-1)!.to]]),
    ...overlays.map(({ overlay, from, to }): [PictureItem, Span] => [overlay, [from, to]]),
  ];
  return pictures.flatMap(([item, span]): Look[] => {
    const source = footage.get(item.source);
    if (!source?.file || item.focus || item.path) return [];
    const area = { width: canvas.width * (item.box?.width ?? 1), height: canvas.height * (item.box?.height ?? 1) };
    if (!isCropped(item, source.media, area)) return [];
    const subject = item.subject?.trim() || subjectAt(source, span) || 'whatever the picture is about';
    return secondsToLook(source, span).map((second) => ({ item: item.id, footage: source, second, subject }));
  });
}

/** What the notes say about the subject in the longest moment of a range. */
function subjectAt({ observation, kind }: Footage, [from, to]: Span): string | undefined {
  const moments = observation?.moments ?? [];
  if (kind === 'image') return moments[0]?.subject;
  const shared = ({ start, end }: { start: number; end: number }) => Math.min(end, to) - Math.max(start, from);
  return moments.toSorted((a, b) => shared(b) - shared(a))[0]?.subject;
}

/** Movement, in parts of the picture, after which the subject may be somewhere else. */
const TRAVEL = 0.15;
/** Seconds after which it is worth another look although nothing moved. */
const PATIENCE = 2;
const APART = 0.25;
/** The ends of a shot are looked at when nothing closer than this was. */
const NEAR = 0.4;

/**
 * Seconds at which to look, closer together where the picture moves. Most of
 * them only depend on the source, so a shot that is trimmed later does not need
 * new pictures.
 */
export function secondsToLook({ kind, media, analysis }: Pick<Footage, 'kind' | 'media' | 'analysis'>, [from, to]: Span): number[] {
  if (kind === 'image') return [0];
  const all = restlessSeconds(analysis?.picture ?? null, media.duration);
  const inside = (every: number) => all.filter((second, index) => index % every === 0 && second > from + 0.05 && second < to - 0.05);
  let every = 1;
  while (inside(every).length > MOST_PER_ITEM - 2) every += 1;
  const seconds = inside(every);
  const look = (second: number) => seconds.push(Math.round(second * 10) / 10);
  const isFar = (second: number) => seconds.every((other) => Math.abs(other - second) > NEAR);

  // Every view of a source that is edited already.
  const cuts = (analysis?.picture?.cuts ?? []).filter((cut) => cut > from + 0.1 && cut < to - 0.1);
  for (const [index, cut] of cuts.slice(0, MOST_PER_ITEM).entries()) {
    const next = cuts[index + 1] ?? to;
    if (!seconds.some((second) => second > cut + 0.05 && second < next - 0.05)) look((cut + next) / 2);
  }
  if (to - from < NEAR * 2) return seconds.length > 0 ? seconds.toSorted((a, b) => a - b) : [Math.round(((from + to) / 2) * 10) / 10];
  if (isFar(from)) look(from + 0.1);
  if (isFar(to)) look(to - 0.1);
  return seconds.toSorted((a, b) => a - b);
}

function restlessSeconds(picture: PictureMeasures | null, duration: number): number[] {
  if (!picture) return Array.from({ length: Math.floor(duration) }, (_, second) => second + 0.5);
  const { step, panX, panY, zoom, action } = picture;
  const seconds: number[] = [];
  let [last, travelled] = [0, 0];
  for (const [index, across] of panX.entries()) {
    travelled += (Math.hypot(across, panY[index]!) / 100 + Math.abs(zoom[index]!) / 200 + action[index]! * 0.06) * step;
    const second = (index + 1) * step;
    if (second - last < APART || (travelled < TRAVEL && second - last < PATIENCE)) continue;
    seconds.push(second);
    [last, travelled] = [second, 0];
  }
  return seconds;
}

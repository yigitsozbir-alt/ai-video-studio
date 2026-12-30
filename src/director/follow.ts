import { z } from 'zod';
import { ASPECT_RATIOS } from '../core/document.ts';
import { clamp } from '../core/time.ts';
import { mapLimited } from '../server/parallel.ts';
import { isCropped, type Sighting } from './camera.ts';
import type { Claude, Content } from './claude.ts';
import type { Compiled } from './compile.ts';
import { pictureFacts } from './facts.ts';
import type { Footage } from './footage.ts';
import { readFrame, sizeWithin, type FrameOptions } from './frames.ts';
import { pictureOf } from './observe.ts';
import { FINDING_PROMPT } from './prompts.ts';
import { encode } from './sheet.ts';
import type { PictureItem, Plan } from './plan.ts';
import type { Span } from './speech-cuts.ts';

/** Finds the subject of every picture that is cropped, so the crop can stay on it. */

const BOX = { width: 768, height: 768 };
const PER_REQUEST = 16;
const MOST_PER_ITEM = 8;

const boxesSchema = z.object({
  pictures: z.array(
    z.object({
      picture: z.number().int().describe('Number of the picture.'),
      visible: z.boolean().describe('False when the subject is not in the picture. The box does not matter then.'),
      left: z.number().int(),
      top: z.number().int(),
      right: z.number().int(),
      bottom: z.number().int(),
    }),
  ),
});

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

export class SubjectFinder {
  readonly #options: FinderOptions;
  /** What was found before, also when it was nothing. */
  readonly #known = new Map<string, Sighting | null>();

  constructor(options: FinderOptions) {
    this.#options = options;
  }

  /** Sightings for `compilePlan`, by the id of the item. */
  async find(plan: Plan, compiled: Compiled, footage: ReadonlyMap<string, Footage>): Promise<Map<string, Sighting[]>> {
    const looks = looksFor(plan, compiled, footage);
    const missing = [...new Map(looks.filter((look) => !this.#known.has(keyOf(look))).map((look) => [keyOf(look), look])).values()];
    const requests = Array.from({ length: Math.ceil(missing.length / PER_REQUEST) }, (_, index) =>
      missing.slice(index * PER_REQUEST, (index + 1) * PER_REQUEST),
    );
    await mapLimited(requests, this.#options.parallel, (request) => this.#ask(request));

    const sightings = new Map<string, Sighting[]>();
    for (const look of looks) {
      const sighting = this.#known.get(keyOf(look));
      if (sighting) sightings.set(look.item, [...(sightings.get(look.item) ?? []), sighting]);
    }
    return sightings;
  }

  async #ask(looks: readonly Look[]): Promise<void> {
    const content: Content[] = [];
    for (const [index, { footage, second, subject }] of looks.entries()) {
      const picture = await readFrame(footage.file!, second, BOX, this.#options);
      const text = `Picture ${index + 1}, ${picture.width}×${picture.height} pixels. Subject: ${subject}`;
      content.push({ type: 'text', text }, pictureOf(await encode(picture)));
    }
    const { pictures } = await this.#options.claude.ask({ system: FINDING_PROMPT, content, schema: boxesSchema, effort: 'low' });
    for (const [index, look] of looks.entries()) {
      const found = pictures.find(({ picture }) => picture === index + 1);
      this.#known.set(keyOf(look), found?.visible ? sightingOf(found, look) : null);
    }
  }
}

const keyOf = ({ footage, second, subject }: Look) => `${footage.assetId}/${second}/${subject}`;

function sightingOf(box: { left: number; top: number; right: number; bottom: number }, { footage, second }: Look): Sighting | null {
  const { width, height } = sizeWithin(footage.media, BOX);
  const [left, right] = [clamp(box.left / width, 0, 1), clamp(box.right / width, 0, 1)];
  const [top, bottom] = [clamp(box.top / height, 0, 1), clamp(box.bottom / height, 0, 1)];
  if (right - left < 0.005 || bottom - top < 0.005) return null;
  return { second, x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

/** The pictures that show where to crop. */
export function looksFor(plan: Plan, { shots }: Pick<Compiled, 'shots'>, footage: ReadonlyMap<string, Footage>): Look[] {
  const canvas = ASPECT_RATIOS[plan.format.aspect];
  const played = shots.map(({ shot, pieces }): [PictureItem, Span] => [shot, [pieces[0]!.from, pieces.at(-1)!.to]]);
  const above = (plan.overlays ?? []).map((overlay): [PictureItem, Span] => [overlay, [overlay.in ?? 0, overlay.out ?? 0]]);
  return [...played, ...above].flatMap(([item, span]): Look[] => {
    const source = footage.get(item.source);
    if (!source?.file || item.offset || item.path) return [];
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

/**
 * Seconds at which to look, denser where there is movement. They lie on a fixed
 * grid, so a shot that is trimmed later does not need new pictures.
 */
export function secondsToLook({ kind, analysis }: Pick<Footage, 'kind' | 'analysis'>, [from, to]: Span): number[] {
  if (kind === 'image') return [0];
  const facts = analysis?.picture ? pictureFacts(analysis.picture, from, to) : null;
  const movement = facts ? facts.action + Math.hypot(facts.panX, facts.panY) : 4;
  let step = movement < 2 ? 2 : movement < 6 ? 1 : 0.5;
  const inside = () => {
    const first = Math.ceil((from + 0.05) / step);
    const count = Math.floor((to - 0.05) / step) - first + 1;
    return Array.from({ length: Math.max(0, count) }, (_, index) => (first + index) * step);
  };
  while (inside().length > MOST_PER_ITEM) step *= 2;
  const seconds = inside();
  return seconds.length > 0 ? seconds : [Math.round(((from + to) / 2) * 10) / 10];
}

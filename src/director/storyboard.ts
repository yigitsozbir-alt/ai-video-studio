import { ASPECT_RATIOS, isVisualClip, type Clip, type ProjectDocument } from '../core/document.ts';
import { handlesOf } from '../core/source-time.ts';
import { transitionWindow } from '../core/transition.ts';
import { sharp } from '../server/sharp.ts';
import { mediaOf, type Compiled } from './compile.ts';
import { formatFor, groupCells, type Sheet, type SheetSize } from './frames.ts';
import { drawSheet, type RawPicture } from './sheet.ts';

/** Pictures of the edit as it will really look, drawn by the same code that renders the film. */

/** Draws frames of a document as JPEG pictures. */
export type DrawStills = (document: ProjectDocument, frames: number[], shortSide: number) => Promise<Buffer[]>;

export interface StoryFrame {
  /** On the timeline. */
  frame: number;
  label: string;
}

/** Shots that last longer than this many seconds are shown twice. */
const LONG = 4;
/** Frames closer than this many seconds to each other show the same. */
const SAME = 0.25;

/**
 * The frames that show what every shot, title and overlay looks like. `only`
 * limits them to some items of the plan.
 */
export function storyFrames({ shots, document, items }: Compiled, most: number, only?: ReadonlySet<string>): StoryFrame[] {
  const { fps } = document.settings;
  const wanted: Array<{ frame: number; ids: string[]; isSpare: boolean }> = [];
  const add = (id: string, frame: number, isSpare = false) => {
    if (only && !only.has(id)) return;
    const near = wanted.find((one) => Math.abs(one.frame - frame) < SAME * fps);
    if (near) near.ids = [...new Set([...near.ids, id])];
    else wanted.push({ frame, ids: [id], isSpare });
  };

  const isShot = new Set(shots.map(({ shot }) => shot.id));
  for (const clip of document.tracks.flatMap((track) => track.clips)) {
    const id = items[clip.id]!;
    // Late enough for the animation of a title to be over.
    if (isVisualClip(clip) && !isShot.has(id)) add(id, clip.start + Math.floor(clip.duration * 0.6));
  }
  for (const { shot, start, end } of shots) {
    const length = end - start;
    if (length <= LONG * fps) add(shot.id, start + Math.floor(length / 2));
    else {
      add(shot.id, start + Math.floor(length * 0.2));
      add(shot.id, start + Math.floor(length * 0.8), true);
    }
  }

  let chosen = wanted.toSorted((a, b) => a.frame - b.frame);
  if (chosen.length > most) chosen = chosen.filter(({ isSpare }) => !isSpare);
  if (chosen.length > most) chosen = Array.from({ length: most }, (_, index) => chosen[Math.floor((index * chosen.length) / most)]!);
  // The time comes first, because a label is cut off where it gets too long.
  return chosen.map(({ frame, ids }) => ({ frame, label: `${(frame / fps).toFixed(1)} ${ids.join('+')}` }));
}

/** Names of everything that can be seen in a frame, the shot first. */
export function onScreen({ shots, document, items }: Compiled, frame: number): string[] {
  const { shot } = shots.find(({ end }) => frame < end) ?? shots.at(-1)!;
  const clips = document.tracks.flatMap((track) => (track.hidden ? [] : track.clips));
  const visible = clips.filter((clip) => isVisualClip(clip) && clip.start <= frame && clip.start + clip.duration > frame).map(({ id }) => items[id]!);
  return [...new Set([shot.id, ...visible])];
}

/** What can be seen right before a shot begins and right after it, and in the middle of its transition. Null when there is no such cut. */
export function cutFrames(compiled: Compiled, id: string): StoryFrame[] | null {
  const { shots, document, items, sources } = compiled;
  const { fps } = document.settings;
  const index = shots.findIndex(({ shot }) => shot.id === id);
  if (index < 1) return null;
  const [before, { start }] = [shots[index - 1]!, shots[index]!];
  const clips = document.tracks.findLast((track) => track.kind === 'video')!.clips;
  const place = clips.findIndex((clip) => items[clip.id] === id);
  const media = mediaOf(sources);
  const window = transitionWindow(clips[place - 1], clips[place]!, (clip: Clip) => handlesOf(clip, media, fps));
  const labelled = (frame: number, text: string) => ({ frame, label: `${(frame / fps).toFixed(2)} ${text}` });
  return [
    labelled(Math.max(before.start, start - 1 - (window?.before ?? 0)), `${before.shot.id} ends`),
    ...(window ? [labelled(start, window.kind)] : []),
    labelled(start + (window?.after ?? 0), `${id} begins`),
  ];
}

/** Pictures at even distances over the whole film, for somebody who sees it for the first time. */
export function regularFrames({ shots, document }: Compiled, most: number, apart: number): StoryFrame[] {
  const { fps } = document.settings;
  const end = shots.at(-1)!.end;
  const count = Math.max(1, Math.min(most, Math.round(end / fps / apart)));
  return Array.from({ length: count }, (_, index) => {
    const frame = Math.min(end - 1, Math.floor(((index + 0.5) * end) / count));
    return { frame, label: (frame / fps).toFixed(1) };
  });
}

export interface Story {
  sheets: Sheet[];
  /** Brightness of the middle of every picture, from 0 to 255. */
  light: number[];
}

/** Draws them, and puts them on contact sheets. */
export async function drawStory(document: ProjectDocument, frames: readonly StoryFrame[], draw: DrawStills, size: SheetSize): Promise<Story> {
  if (frames.length === 0) return { sheets: [], light: [] };
  const shape = ASPECT_RATIOS[document.settings.aspect];
  const { cell } = formatFor(size, shape);
  const scale = Math.min(cell.width / shape.width, cell.height / shape.height);
  const pictures = await draw(document, frames.map(({ frame }) => frame), Math.round(Math.min(shape.width, shape.height) * scale));
  const cells = await Promise.all(frames.map(async ({ label }, index) => ({ label, picture: await rawOf(pictures[index]!) })));
  const sheets = await Promise.all(
    groupCells(cells, size).map(async (group) => ({
      data: await drawSheet(group.cells, group.columns),
      labels: group.cells.map(({ label }) => label),
    })),
  );
  return { sheets, light: cells.map(({ picture }) => lightOf(picture)) };
}

/** Half of the picture is darker than this. */
function lightOf({ data }: RawPicture): number {
  const counts = new Uint32Array(256);
  let total = 0;
  // Every fifth point is enough.
  for (let index = 0; index + 2 < data.length; index += 15) {
    counts[Math.round(0.2126 * data[index]! + 0.7152 * data[index + 1]! + 0.0722 * data[index + 2]!)]! += 1;
    total += 1;
  }
  let below = 0;
  return counts.findIndex((count) => (below += count) >= total / 2);
}

async function rawOf(picture: Buffer): Promise<RawPicture> {
  const { data, info } = await sharp(picture).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

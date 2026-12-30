import sharp from 'sharp';
import { ASPECT_RATIOS, isVisualClip, type ProjectDocument } from '../core/document.ts';
import type { Compiled } from './compile.ts';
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
  return chosen.map(({ frame, ids }) => ({ frame, label: `${ids.join('+')} ${(frame / fps).toFixed(1)}` }));
}

/** Draws them, and puts them on contact sheets. */
export async function drawStory(document: ProjectDocument, frames: readonly StoryFrame[], draw: DrawStills, size: SheetSize): Promise<Sheet[]> {
  if (frames.length === 0) return [];
  const shape = ASPECT_RATIOS[document.settings.aspect];
  const { cell } = formatFor(size, shape);
  const scale = Math.min(cell.width / shape.width, cell.height / shape.height);
  const pictures = await draw(document, frames.map(({ frame }) => frame), Math.round(Math.min(shape.width, shape.height) * scale));
  const cells = await Promise.all(frames.map(async ({ label }, index) => ({ label, picture: await rawOf(pictures[index]!) })));
  return Promise.all(
    groupCells(cells, size).map(async (group) => ({
      data: await drawSheet(group.cells, group.columns),
      labels: group.cells.map(({ label }) => label),
    })),
  );
}

async function rawOf(picture: Buffer): Promise<RawPicture> {
  const { data, info } = await sharp(picture).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

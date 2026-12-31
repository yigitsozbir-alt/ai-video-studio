import { gate, mapLimited } from '../server/parallel.ts';
import { readPicture, type FootageFile, type FrameOptions, type RawPicture } from './pictures.ts';
import { drawSheet } from './sheet.ts';

/** Pictures of the footage, from the light copies that were made for the preview. */

export type { FootageFile, FrameOptions };

/** Every frame starts an FFmpeg of its own, which spends most of its time waiting for the disk. */
const PARALLEL = 6;
/** However many questions are prepared at once, only so many programs run and so many sets of pictures lie in memory. */
const making = gate(4);
const reading = gate(4 * PARALLEL);

/** Size of a picture inside of a box, in whole even pixels. */
export function sizeWithin(source: { width: number; height: number }, box: { width: number; height: number }): { width: number; height: number } {
  const scale = Math.min(box.width / source.width, box.height / source.height);
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(source.width), height: even(source.height) };
}

export async function readFrame(footage: FootageFile, second: number, box: { width: number; height: number }, options: FrameOptions): Promise<RawPicture> {
  const { width, height } = sizeWithin(footage, box);
  const read = () => readPicture(footage, second, width, height, options);
  return footage.kind === 'image' ? read() : reading(read);
}

export interface WantedFrame {
  footage: FootageFile;
  second: number;
  label: string;
}

export interface Sheet {
  /** JPEG. */
  data: Buffer;
  labels: string[];
}

/** How many pictures go on a sheet, and how large they are. */
export interface SheetFormat {
  cell: { width: number; height: number };
  columns: number;
  rows: number;
}

/**
 * Small pictures of footage to tell what happens, pictures of the film in which
 * titles and crops can be seen, and large ones to judge details.
 */
const FORMATS = {
  small: {
    wide: { cell: { width: 426, height: 240 }, columns: 3, rows: 3 },
    square: { cell: { width: 300, height: 375 }, columns: 4, rows: 2 },
    tall: { cell: { width: 240, height: 426 }, columns: 5, rows: 2 },
  },
  story: {
    wide: { cell: { width: 426, height: 240 }, columns: 3, rows: 3 },
    square: { cell: { width: 320, height: 400 }, columns: 4, rows: 2 },
    tall: { cell: { width: 288, height: 512 }, columns: 4, rows: 2 },
  },
  large: {
    wide: { cell: { width: 640, height: 360 }, columns: 2, rows: 3 },
    square: { cell: { width: 560, height: 700 }, columns: 2, rows: 2 },
    tall: { cell: { width: 400, height: 712 }, columns: 3, rows: 1 },
  },
} satisfies Record<string, Record<'wide' | 'square' | 'tall', SheetFormat>>;

export type SheetSize = keyof typeof FORMATS;

export function formatFor(size: SheetSize, { width, height }: { width: number; height: number }): SheetFormat {
  const ratio = width / height;
  return FORMATS[size][ratio > 1.2 ? 'wide' : ratio > 0.7 ? 'square' : 'tall'];
}

/** Puts frames on as few sheets as possible. Upright and wide pictures never share one. */
export function sheetsOf(wanted: readonly WantedFrame[], size: SheetSize, options: FrameOptions): Promise<Sheet[]> {
  return making(async () => {
    const pictures = await mapLimited(wanted, PARALLEL, ({ footage, second }) => readFrame(footage, second, formatFor(size, footage).cell, options));
    const cells = wanted.map(({ label }, index) => ({ label, picture: pictures[index]! }));
    const groups = groupCells(cells, size);
    return Promise.all(groups.map(async (group) => ({ data: await drawSheet(group.cells, group.columns), labels: group.cells.map(({ label }) => label) })));
  });
}

/** Splits cells into sheets where the shape of the pictures changes or a sheet is full. */
export function groupCells(cells: ReadonlyArray<{ label: string; picture: RawPicture }>, size: SheetSize) {
  const groups: Array<{ cells: Array<{ label: string; picture: RawPicture }>; columns: number }> = [];
  for (const cell of cells) {
    const { columns, rows } = formatFor(size, cell.picture);
    const last = groups.at(-1);
    const first = last?.cells[0]!.picture;
    const fits = first && first.width === cell.picture.width && first.height === cell.picture.height && last!.cells.length < columns * rows;
    if (fits) last!.cells.push(cell);
    else groups.push({ cells: [cell], columns });
  }
  return groups;
}

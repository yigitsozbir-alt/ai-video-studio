import { gate, mapLimited } from '../server/parallel.ts';
import { FORMATS, LIMITS, type Shape, type SheetFormat, type SheetSize } from './limits.ts';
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

interface Size {
  width: number;
  height: number;
}

function shapeOf({ width, height }: Size): Shape {
  const ratio = width / height;
  return ratio > 1.2 ? 'wide' : ratio > 0.7 ? 'square' : 'tall';
}

export const formatFor = (size: SheetSize, picture: Size): SheetFormat => FORMATS[size][shapeOf(picture)];
const roomOn = ({ columns, rows }: SheetFormat) => columns * rows;

/** Sheets that these pictures need. */
export function sheetsFor(pictures: readonly Size[], size: SheetSize): number {
  const counts = new Map<SheetFormat, number>();
  for (const picture of pictures) {
    const format = formatFor(size, picture);
    counts.set(format, (counts.get(format) ?? 0) + 1);
  }
  return Array.from(counts).reduce((sum, [format, count]) => sum + Math.ceil(count / roomOn(format)), 0);
}

/** How many pictures of a shape can be shown at once. */
export const roomFor = (picture: Size, size: SheetSize): number => roomOn(formatFor(size, picture)) * LIMITS.sheets;

/** Splits what has to be shown into questions, so that all pictures of each of them can be seen. */
export function inQuestions<Item>(
  items: readonly Item[],
  { most, size, picturesOf }: { most: number; size: SheetSize; picturesOf: (item: Item) => readonly Size[] },
): Item[][] {
  const known = items.map((item) => ({ item, pictures: picturesOf(item) }));
  const shapes: Shape[] = ['wide', 'square', 'tall'];
  const placeOf = ({ pictures: [first] }: { pictures: readonly Size[] }) => (first ? shapes.indexOf(shapeOf(first)) : 0);
  const questions: Array<typeof known> = [];
  // Together with others of their shape they need the fewest sheets.
  for (const one of known.toSorted((a, b) => placeOf(a) - placeOf(b))) {
    const last = questions.at(-1);
    const hasRoom = last && last.length < most && sheetsFor([...last, one].flatMap(({ pictures }) => pictures), size) <= LIMITS.sheets;
    if (hasRoom) last.push(one);
    else questions.push([one]);
  }
  return questions.map((question) => question.map(({ item }) => item));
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

/** Splits cells into sheets. Each goes on the sheet of its shape that was begun last, until that is full. */
export function groupCells(cells: ReadonlyArray<{ label: string; picture: RawPicture }>, size: SheetSize) {
  const groups: Array<{ cells: Array<{ label: string; picture: RawPicture }>; columns: number }> = [];
  const begun = new Map<SheetFormat, (typeof groups)[number]>();
  for (const cell of cells) {
    const format = formatFor(size, cell.picture);
    let group = begun.get(format);
    if (!group || group.cells.length === roomOn(format)) {
      group = { cells: [], columns: format.columns };
      groups.push(group);
      begun.set(format, group);
    }
    group.cells.push(cell);
  }
  return groups;
}

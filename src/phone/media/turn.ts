import type { QuarterTurns } from '../../core/asset.ts';

/**
 * Turns the picture of an MP4 or MOV file. Such a file has a note about how it
 * is to be shown, as nine numbers. Only they change, so nothing loses quality
 * and even the longest video is done at once.
 */

const MATRIX = 36;
const ONE = 0x10000;

interface Box {
  type: string;
  /** Where its contents begin and end. */
  inside: number;
  end: number;
}

/** Reads the boxes between two places. The contents of the file are made of boxes with boxes in them. */
function boxesOf(view: DataView, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    let [size, header] = [view.getUint32(at), 8];
    if (size === 1 && at + 16 <= end) [size, header] = [Number(view.getBigUint64(at + 8)), 16];
    if (size === 0) size = end - at;
    if (size < header) break;
    const type = String.fromCharCode(...[4, 5, 6, 7].map((offset) => view.getUint8(at + offset)));
    boxes.push({ type, inside: at + header, end: Math.min(end, at + size) });
    at += size;
  }
  return boxes;
}

/** The box with the description of all tracks. It can be at the beginning or at the end of the file. */
async function findDescription(file: Blob): Promise<{ at: number; view: DataView } | null> {
  let at = 0;
  while (at + 8 <= file.size) {
    const header = new DataView(await file.slice(at, at + 16).arrayBuffer());
    let size = header.getUint32(0);
    if (size === 1 && header.byteLength === 16) size = Number(header.getBigUint64(8));
    if (size === 0) size = file.size - at;
    if (size < 8) return null;
    if (header.getUint32(4) === 0x6d6f6f76 /* moov */) return { at, view: new DataView(await file.slice(at, at + size).arrayBuffer()) };
    at += size;
  }
  return null;
}

/**
 * What has to be written into a video, and at which byte, to turn it clockwise.
 * Null when the file has no such note, because it is of another kind.
 */
export async function turnedNote(file: Blob, trackId: number, turn: QuarterTurns): Promise<{ at: number; note: Uint8Array<ArrayBuffer> } | null> {
  const description = await findDescription(file);
  if (!description) return null;
  const { at, view } = description;
  const [whole] = boxesOf(view, 0, view.byteLength);
  for (const track of boxesOf(view, whole!.inside, whole!.end)) {
    if (track.type !== 'trak') continue;
    const header = boxesOf(view, track.inside, track.end).find(({ type }) => type === 'tkhd');
    if (!header) continue;
    const isLong = view.getUint8(header.inside) === 1;
    if (view.getUint32(header.inside + (isLong ? 20 : 12)) !== trackId) continue;
    const matrix = header.inside + (isLong ? 52 : 40);
    return { at: at + matrix, note: new Uint8Array(turnedMatrix(view, matrix, turn)) };
  }
  return null;
}

/** The numbers a, b, u, c, d, v, x, y and w: a point goes to (ax + cy + x, bx + dy + y). */
function turnedMatrix(view: DataView, at: number, turn: QuarterTurns): ArrayBuffer {
  let [a, b, c, d] = [0, 4, 12, 16].map((offset) => view.getInt32(at + offset) / ONE) as [number, number, number, number];
  for (let count = 0; count < turn; count += 1) [a, b, c, d] = [-b, a, -d, c];
  // Width and height of the picture as it is stored come right after the matrix.
  const [width, height] = [view.getUint32(at + MATRIX) / ONE, view.getUint32(at + MATRIX + 4) / ONE];
  // Moves the picture back to where nothing is cut off.
  const x = -Math.min(0, a * width) - Math.min(0, c * height);
  const y = -Math.min(0, b * width) - Math.min(0, d * height);
  const numbers = new DataView(new ArrayBuffer(MATRIX));
  for (const [index, value] of [a, b, 0, c, d, 0, x, y].entries()) numbers.setInt32(index * 4, Math.round(value * ONE));
  numbers.setInt32(32, 1 << 30);
  return numbers.buffer;
}

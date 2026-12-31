import { sharp } from '../../src/server/sharp.ts';
import { namesIn, type Question } from './claude.ts';
import { decodeBarcode } from './media.ts';

/** Somebody who really looks at the questions about which way is up, and reads the bar codes on them. */

/** Of the sheets that are sent: space between two pictures, and height of a label. */
const [GAP, LABEL] = [6, 22];

/** Edges to which the start of a bar code points, for the number of quarters that it still has to be turned clockwise. */
const EDGES = ['top', 'left', 'bottom', 'right'] as const;

async function cellsOf(sheet: Buffer, columns: number, rows: number): Promise<Buffer[]> {
  const { width, height } = await sharp(sheet).metadata();
  const [across, down] = [(width - (columns - 1) * GAP) / columns, (height - (rows - 1) * GAP) / rows];
  return Promise.all(
    Array.from({ length: columns * rows }, (_, index) => {
      const [left, top] = [(index % columns) * (across + GAP), Math.floor(index / columns) * (down + GAP) + LABEL];
      return sharp(sheet).extract({ left, top, width: across, height: down - LABEL }).png().toBuffer();
    }),
  );
}

/** What a picture shows after it was turned by some quarters. Around it there may be paper. */
async function readTurned(picture: Buffer, turn: number): Promise<string> {
  const turned = await sharp(picture).rotate(turn * 90).png().toBuffer();
  const { width, height } = await sharp(turned).metadata();
  // Every recording of the tests is wide once it is the right way up.
  const inner = Math.min(height, Math.round((width * 9) / 16));
  return decodeBarcode(await sharp(turned).extract({ left: 0, top: Math.floor((height - inner) / 2), width, height: inner }).png().toBuffer());
}

/** Knows the number of each recording by its name. Answers like Claude, or not at all when it is about something else. */
export function lookAtBars(ids: Readonly<Record<string, number>>): (question: Question) => Promise<unknown> {
  return async ({ fields, text, images }) => {
    const names = namesIn(text);
    const isVideo = (name: string) => text.includes(`Video ${name}:`);
    if (fields.includes('recordings')) {
      const recordings = names.map(async (name, index) => {
        const [first] = await cellsOf(images[index]!, isVideo(name) ? 3 : 1, 1);
        const seen = await Promise.all(EDGES.map((_, turn) => readTurned(first!, turn)));
        const turn = seen.findIndex((code) => code.startsWith(`${ids[name]}:`));
        return { name, shown_by: 'the bars', top: EDGES[turn] ?? 'unclear' };
      });
      return { recordings: await Promise.all(recordings) };
    }
    if (fields.includes('sheets')) {
      const sheets = names.map(async (name, index) => {
        const cells = await cellsOf(images[index]!, 4, isVideo(name) ? 3 : 1);
        const seen = await Promise.all(cells.map((cell) => readTurned(cell, 0)));
        const right = [0, 1, 2, 3].filter((column) => seen.every((code, at) => at % 4 !== column || code.startsWith(`${ids[name]}:`)));
        return { name, shown_by: 'the bars', upright: right.length === 1 ? String(right[0]! + 1) : 'none' };
      });
      return { sheets: await Promise.all(sheets) };
    }
    return undefined;
  };
}

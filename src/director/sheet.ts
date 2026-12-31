import { toJpeg, type RawPicture } from './pictures.ts';

/**
 * Contact sheets: many small pictures on one, each with a label above it. The
 * model reads the labels, so it can name the exact second of what it sees.
 */

export type { RawPicture };

export interface Cell {
  picture: RawPicture;
  label: string;
}

const GAP = 6;
/** Size of a dot of the letters, in pixels. */
const DOT = 2;
const LABEL_HEIGHT = 7 * DOT + 8;
const PAPER = 24;
const INK = 240;

interface Size {
  width: number;
  height: number;
}

/** Where everything lies. The cells are as large as the largest picture, and smaller ones lie in the middle of theirs. */
export function layOut(pictures: readonly Size[], columns: number) {
  const width = Math.max(...pictures.map((picture) => picture.width));
  const height = Math.max(...pictures.map((picture) => picture.height));
  const across = Math.min(columns, pictures.length);
  const down = Math.ceil(pictures.length / columns);
  const cells = pictures.map((picture, index) => {
    const left = (index % columns) * (width + GAP);
    const top = Math.floor(index / columns) * (height + LABEL_HEIGHT + GAP);
    const inside = { left: left + Math.floor((width - picture.width) / 2), top: top + LABEL_HEIGHT + Math.floor((height - picture.height) / 2) };
    return { left, top, picture: inside };
  });
  return { width: across * width + (across - 1) * GAP, height: down * (height + LABEL_HEIGHT) + (down - 1) * GAP, cellWidth: width, cells };
}

/** Draws the cells in reading order. */
export async function drawSheet(cells: Cell[], columns: number): Promise<Buffer> {
  const { width, height, cellWidth, cells: places } = layOut(cells.map(({ picture }) => picture), columns);
  const sheet: RawPicture = { data: Buffer.alloc(width * height * 3, PAPER), width, height };
  for (const [index, { picture, label }] of cells.entries()) {
    const { left, top, picture: inside } = places[index]!;
    write(sheet, label, left + 4, top + 4, cellWidth - 8);
    paste(sheet, picture, inside.left, inside.top);
  }
  return toJpeg(sheet);
}

function paste(sheet: RawPicture, { data, width, height }: RawPicture, left: number, top: number): void {
  for (let row = 0; row < height; row += 1) {
    data.copy(sheet.data, ((top + row) * sheet.width + left) * 3, row * width * 3, (row + 1) * width * 3);
  }
}

/**
 * Letters of 5 by 7 dots, from the space to the tilde. Two digits for each
 * column, the lowest bit is the top. Servers often have no fonts at all.
 */
const LETTERS =
  '000000000000005f00000007000700147f147f14242a7f2a12231308646236495620500008070300001c2241000041221c002a1c7f1c2a' +
  '08083e080800807030000808080808000060600020100804023e5149453e00427f400072494949462141494d331814127f102745454539' +
  '3c4a49493141211109073649494936464949291e0000140000004034000000081422411414141414004122140802015909063e415d594e' +
  '7c1211127c7f494949363e414141227f4141413e7f494949417f090909013e414151737f0808087f00417f41002040413f017f08142241' +
  '7f404040407f021c027f7f0408107f3e4141413e7f090909063e4151215e7f09192946264949493203017f01033f4040403f1f2040201f' +
  '3f4038403f631408146303047804036159494d43007f4141410204081020004141417f0402010204404040404000030708002054547840' +
  '7f284444383844444428384444287f385454541800087e090218a4a49c787f0804047800447d40002040403d007f1028440000417f4000' +
  '7c047804787c080404783844444438fc1824241818242418fc7c08040408485454542404043f44243c4040207c1c2040201c3c4030403c' +
  '44281028444c9090907c4464544c440008364100000077000000413608000201020402';

const COLUMNS = 5;

function write(sheet: RawPicture, text: string, left: number, top: number, room: number): void {
  const advance = (COLUMNS + 1) * DOT;
  for (const [index, letter] of [...text].slice(0, Math.floor(room / advance)).entries()) {
    const code = letter.codePointAt(0)! - 32;
    const start = (code >= 0 && code < LETTERS.length / 10 ? code : 31) * 10;
    for (let column = 0; column < COLUMNS; column += 1) {
      const bits = Number.parseInt(LETTERS.slice(start + column * 2, start + column * 2 + 2), 16);
      for (let row = 0; row < 8; row += 1) {
        if ((bits >> row) & 1) dot(sheet, left + index * advance + column * DOT, top + row * DOT);
      }
    }
  }
}

function dot({ data, width }: RawPicture, left: number, top: number): void {
  for (let row = top; row < top + DOT; row += 1) data.fill(INK, (row * width + left) * 3, (row * width + left + DOT) * 3);
}

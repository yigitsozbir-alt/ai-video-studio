import { readFile, writeFile } from 'node:fs/promises';
import { remove } from '../../src/server/files.ts';
import { sharp } from '../../src/server/sharp.ts';
import { ffmpegBundled } from './media.ts';

/**
 * Writes photos the way iPhones store them: an HEVC picture cut into tiles, and
 * next to it how the photo has to be turned or mirrored. A smaller picture of
 * another colour comes first in the file. It must never be taken for the photo.
 */

interface Heic {
  /** The picture as it is stored, 8 bits for each of R, G and B. */
  pixels: Buffer;
  width: number;
  height: number;
  /** Side of the tiles. Without it the photo is one piece. */
  tile?: number;
  /** Applied in this order. Turns are quarters against the clock, as in the file. */
  turn?: number;
  mirror?: 'left-right' | 'top-bottom';
  /** The colour profile the pixels are meant in. */
  profile?: Buffer;
}

const bytes = (...values: number[]) => Buffer.from(values);
const u16 = (...values: number[]) => bytes(...values.flatMap((value) => [value >> 8, value & 255]));
const u32 = (...values: number[]) => u16(...values.flatMap((value) => [value >>> 16, value & 0xffff]));
const letters = (text: string) => Buffer.from(text, 'latin1');

function box(type: string, ...content: Buffer[]): Buffer {
  const length = content.reduce((sum, part) => sum + part.length, 8);
  return Buffer.concat([u32(length), letters(type), ...content]);
}

/** A box with a version and flags. */
const versioned = (type: string, version: number, ...content: Buffer[]) => box(type, bytes(version, 0, 0, 0), ...content);

interface Coded {
  /** Settings for the decoder. */
  settings: Buffer;
  data: Buffer;
}

interface Picture {
  width: number;
  height: number;
  columns: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  tiles: Coded[];
}

async function encode(file: string, png: Buffer): Promise<Coded> {
  const movie = `${file}.tile.mp4`;
  await ffmpegBundled(
    [
      ...['-f', 'image2pipe', '-c:v', 'png', '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'yuvj444p', '-c:v', 'libx265'],
      ...['-x265-params', 'log-level=none:qp=4:info=0', '-tag:v', 'hvc1', '-f', 'mp4', movie],
    ],
    [png],
  );
  const written = await readFile(movie);
  await remove(movie);
  const contentOf = (type: string) => {
    const at = written.indexOf(type, 0, 'latin1') - 4;
    return written.subarray(at + 8, at + written.readUInt32BE(at));
  };
  return { settings: contentOf('hvcC'), data: contentOf('mdat') };
}

async function cut(file: string, { pixels, width, height, tile }: Heic): Promise<Picture> {
  const columns = tile ? Math.ceil(width / tile) : 1;
  const rows = tile ? Math.ceil(height / tile) : 1;
  const tileWidth = tile ?? width;
  const tileHeight = tile ?? height;
  // Tiles at the edge are filled up with something that must not be seen.
  const whole = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .extend({ right: columns * tileWidth - width, bottom: rows * tileHeight - height, background: '#ff00ff' })
    .png()
    .toBuffer();
  const tiles: Coded[] = [];
  for (let index = 0; index < rows * columns; index += 1) {
    const left = (index % columns) * tileWidth;
    const top = Math.floor(index / columns) * tileHeight;
    tiles.push(await encode(file, await sharp(whole).extract({ left, top, width: tileWidth, height: tileHeight }).png().toBuffer()));
  }
  return { width, height, columns, rows, tileWidth, tileHeight, tiles };
}

export async function writeHeic(file: string, photo: Heic): Promise<string> {
  const green = Buffer.from(Array.from({ length: 128 * 64 }, () => [0, 255, 0]).flat());
  const pictures = [
    await cut(file, { pixels: green, width: 128, height: 64, ...(photo.tile && { tile: 64 }) }),
    await cut(file, photo),
  ];

  const ESSENTIAL = 0x80;
  const items: Buffer[] = [];
  const properties: Buffer[] = [];
  const links: Buffer[] = [];
  const references: Buffer[] = [];
  const grids: Buffer[] = [];
  /** Where the data of each item lies: in the table of contents itself or behind it. */
  const places: Array<{ id: number; isGrid: boolean; at: number; length: number }> = [];
  const addProperty = (property: Buffer) => properties.push(property);
  const addItem = (type: string, data: Buffer, list: number[], isGrid: boolean) => {
    const id = items.length + 1;
    items.push(versioned('infe', 2, u16(id, 0), letters(type), bytes(0)));
    links.push(Buffer.concat([u16(id), bytes(list.length, ...list)]));
    const at = places.filter((place) => place.isGrid === isGrid).reduce((sum, { length }) => sum + length, 0);
    places.push({ id, isGrid, at, length: data.length });
    return id;
  };

  let primary = 0;
  for (const picture of pictures) {
    const { width, height, columns, rows, tileWidth, tileHeight, tiles } = picture;
    const settings = ESSENTIAL | addProperty(box('hvcC', tiles[0]!.settings));
    const tileSize = addProperty(versioned('ispe', 0, u32(tileWidth, tileHeight)));
    const whole = [addProperty(versioned('ispe', 0, u32(width, height)))];
    if (picture === pictures.at(-1)) {
      const { turn, mirror, profile } = photo;
      if (profile) whole.push(addProperty(box('colr', letters('prof'), profile)));
      if (turn) whole.push(ESSENTIAL | addProperty(box('irot', bytes(turn))));
      if (mirror) whole.push(ESSENTIAL | addProperty(box('imir', bytes(mirror === 'left-right' ? 1 : 0))));
    }
    if (tiles.length === 1) {
      primary = addItem('hvc1', tiles[0]!.data, [settings, ...whole], false);
      continue;
    }
    const ids = tiles.map(({ data }) => addItem('hvc1', data, [settings, tileSize], false));
    const grid = Buffer.concat([bytes(0, 0, rows - 1, columns - 1), u16(width, height)]);
    grids.push(grid);
    primary = addItem('grid', grid, whole, true);
    references.push(box('dimg', u16(primary, ids.length, ...ids)));
  }

  const tableFor = (start: number) =>
    versioned(
      'meta',
      0,
      versioned('hdlr', 0, u32(0), letters('pict'), u32(0, 0, 0), bytes(0)),
      versioned('pitm', 0, u16(primary)),
      versioned('iinf', 0, u16(items.length), ...items),
      ...(references.length > 0 ? [versioned('iref', 0, ...references)] : []),
      box('iprp', box('ipco', ...properties), versioned('ipma', 0, u32(links.length), ...links)),
      box('idat', ...grids),
      versioned(
        'iloc',
        1,
        bytes(0x44, 0),
        u16(places.length),
        ...places.map(({ id, isGrid, at, length }) =>
          Buffer.concat([u16(id, isGrid ? 1 : 0, 0, 1), u32(isGrid ? at : start + at, length)]),
        ),
      ),
    );
  const head = box('ftyp', letters('heic'), u32(0), letters('mif1heic'));
  // The table is equally long wherever the pictures begin.
  const start = head.length + tableFor(0).length + 8;
  const data = pictures.flatMap(({ tiles }) => tiles.map((tile) => tile.data));
  await writeFile(file, Buffer.concat([head, tableFor(start), box('mdat', ...data)]));
  return file;
}

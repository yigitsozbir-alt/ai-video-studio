import { open } from 'node:fs/promises';
import { ffmpeg, probe, toolchains, type ProbeResult, type Toolchain } from './ffmpeg.ts';

/**
 * Opens the photos of iPhones. Such a file holds an HEVC picture, mostly cut
 * into tiles, and sharp comes without a decoder for that. The FFmpeg that
 * prepares videos has one, but it hands over single tiles as they were stored.
 * Here they are put together to a TIFF, which can also say which side is up and
 * what the colours mean. From there on sharp treats it like any other photo.
 */

/** As many pixels as sharp accepts. */
const MOST_PIXELS = 0x3fff ** 2;
/** The table of contents is small. The pictures come after it. */
const LONGEST_META = 16 * 1024 * 1024;

interface Tile {
  /** Index of the stream in the file. */
  stream: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Layout {
  width: number;
  height: number;
  tiles: Tile[];
}

/** The photo as an uncompressed TIFF, or null when no FFmpeg here can read it. */
export async function openHeic(file: string, profile: Buffer | undefined, signal?: AbortSignal): Promise<Buffer | null> {
  for (const tools of await toolchains()) {
    try {
      const layout = layoutOf(await probe(tools, file, signal, ['-show_stream_groups']));
      return await decode(tools, file, layout, tiff(layout, await readOrientation(file), profile), signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(`FFmpeg (${tools.name}) could not open the photo:`, error);
    }
  }
  return null;
}

/** Besides the photo there are often a small one, a depth map and more light for bright screens. */
function layoutOf({ streams, stream_groups: groups = [] }: ProbeResult): Layout {
  const sizeOf = (index: number) => {
    const { width = 0, height = 0 } = streams.find((stream) => stream.index === index) ?? {};
    return { width, height };
  };
  const group = groups.find(({ type, disposition }) => type === 'Tile Grid' && disposition?.default);
  const grid = group?.components?.[0];
  const single = streams.find((stream) => stream.codec_type === 'video' && stream.disposition?.default);
  let layout: Layout | null = null;
  if (group && grid) {
    layout = {
      width: grid.width,
      height: grid.height,
      tiles: grid.subcomponents.map((tile) => {
        // Tiles are counted within their group.
        const stream = group.streams[tile.stream_index]?.index ?? -1;
        return {
          stream,
          left: tile.tile_horizontal_offset - grid.horizontal_offset,
          top: tile.tile_vertical_offset - grid.vertical_offset,
          ...sizeOf(stream),
        };
      }),
    };
  } else if (single) {
    const size = sizeOf(single.index);
    layout = { ...size, tiles: [{ stream: single.index, left: 0, top: 0, ...size }] };
  }
  if (!layout || !layout.tiles.every(({ width, height }) => width > 0 && height > 0)) {
    throw new Error('there is no photo in the file');
  }
  if (!(layout.width > 0 && layout.height > 0) || layout.width * layout.height > MOST_PIXELS) {
    throw new Error(`the photo cannot have ${layout.width}×${layout.height} pixels`);
  }
  return layout;
}

async function decode(
  tools: Toolchain,
  file: string,
  { width, height, tiles }: Layout,
  { picture, pixels }: ReturnType<typeof tiff>,
  signal: AbortSignal | undefined,
): Promise<Buffer> {
  let index = 0;
  let done = 0;
  /** Tiles arrive one after the other, row by row. The last ones reach over the edge of the photo. */
  const place = (chunk: Buffer) => {
    for (let from = 0; from < chunk.length; ) {
      const tile = tiles[index];
      if (!tile) return;
      const rowLength = tile.width * 3;
      const column = done % rowLength;
      const count = Math.min(rowLength - column, chunk.length - from);
      const x = tile.left * 3 + column;
      const y = tile.top + Math.floor(done / rowLength);
      const start = Math.max(0, -x);
      const end = Math.min(count, width * 3 - x);
      if (y >= 0 && y < height && end > start) {
        chunk.copy(picture, pixels + y * width * 3 + x + start, from + start, from + end);
      }
      from += count;
      done += count;
      if (done === rowLength * tile.height) {
        index += 1;
        done = 0;
      }
    }
  };
  const joined = tiles.length > 1 ? `concat=n=${tiles.length}:v=1:a=0,` : '';
  const graph = `${tiles.map(({ stream }) => `[0:${stream}]`).join('')}${joined}format=rgb24`;
  await ffmpeg(
    tools,
    file,
    // Every tile is a stream with a single picture, and all of them have the same time.
    ['-filter_complex', graph, '-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-f', 'image2pipe', 'pipe:1'],
    { signal, inputOptions: ['-noautorotate', '-threads', '1'], onOutput: place },
  );
  if (index < tiles.length) throw new Error(`only ${index} of ${tiles.length} tiles could be read`);
  return picture;
}

/** An uncompressed TIFF whose pixels are still to be filled in, from the byte `pixels` on. */
function tiff(
  { width, height }: Layout,
  orientation: number,
  profile: Buffer | undefined,
): { picture: Buffer; pixels: number } {
  const [SHORT, LONG, UNDEFINED] = [3, 4, 7];
  const size = width * height * 3;
  const entries = profile ? 12 : 11;
  const bits = 8 + 2 + entries * 12 + 4;
  const colours = bits + 6;
  const pixels = Math.ceil((colours + (profile?.length ?? 0)) / 4) * 4;
  const picture = Buffer.alloc(pixels + size);
  picture.write('II*\0', 0, 'latin1');
  picture.writeUInt32LE(8, 4);
  picture.writeUInt16LE(entries, 8);
  let at = 10;
  const entry = (tag: number, type: number, count: number, value: number) => {
    picture.writeUInt16LE(tag, at);
    picture.writeUInt16LE(type, at + 2);
    picture.writeUInt32LE(count, at + 4);
    picture.writeUInt32LE(value, at + 8);
    at += 12;
  };
  entry(256, LONG, 1, width);
  entry(257, LONG, 1, height);
  entry(258, SHORT, 3, bits); // depth of each channel
  entry(259, SHORT, 1, 1); // not compressed
  entry(262, SHORT, 1, 2); // RGB
  entry(273, LONG, 1, pixels);
  entry(274, SHORT, 1, orientation);
  entry(277, SHORT, 1, 3); // channels
  entry(278, LONG, 1, height); // all rows in one piece
  entry(279, LONG, 1, size);
  entry(284, SHORT, 1, 1); // R, G and B next to each other
  if (profile) entry(34675, UNDEFINED, profile.length, colours);
  for (let channel = 0; channel < 3; channel += 1) picture.writeUInt16LE(8, bits + channel * 2);
  profile?.copy(picture, colours);
  return { picture, pixels };
}

/* ------------------------------------------------------------------ */
/* Which side is up                                                    */
/* ------------------------------------------------------------------ */

interface Box {
  type: string;
  content: Buffer;
}

/** The parts a container consists of. */
function boxesIn(data: Buffer): Box[] {
  const boxes: Box[] = [];
  for (let at = 0; at + 8 <= data.length; ) {
    const type = data.toString('latin1', at + 4, at + 8);
    const [size, head] = sizeOfBox(data, at, data.length - at);
    if (size < head) break;
    boxes.push({ type, content: data.subarray(at + head, at + size) });
    at += size;
  }
  return boxes;
}

/** Length of a box and of its head. A length of 0 reaches to the end. */
function sizeOfBox(data: Buffer, at: number, rest: number): [size: number, head: number] {
  const size = data.readUInt32BE(at);
  if (size === 1 && at + 16 <= data.length) return [Number(data.readBigUInt64BE(at + 8)), 16];
  return [size === 0 ? rest : size, 8];
}

/** Mirrored left to right or not, then turned clockwise by so many quarters, as TIFF writes it. */
const ORIENTATIONS = [
  [1, 6, 3, 8],
  [2, 7, 4, 5],
] as const;

/** Turns and mirrorings of the photo, in the order in which they apply. */
export async function readOrientation(file: string): Promise<number> {
  const meta = await readMeta(file);
  // The version and the flags of these boxes come first.
  const main = boxesIn(meta.subarray(4));
  const contentOf = (boxes: Box[], type: string) => boxes.find((box) => box.type === type)?.content;
  const primary = contentOf(main, 'pitm');
  const properties = boxesIn(contentOf(main, 'iprp') ?? Buffer.alloc(0));
  const list = boxesIn(contentOf(properties, 'ipco') ?? Buffer.alloc(0));
  const links = contentOf(properties, 'ipma');
  if (!primary || !links) return 1;
  const id = primary[0] === 0 ? primary.readUInt16BE(4) : primary.readUInt32BE(4);

  let mirrored = 0;
  let quarters = 0;
  for (const index of propertiesOf(links, id)) {
    const property = list[index - 1];
    const value = property?.content[0] ?? 0;
    if (property?.type === 'irot') quarters = (quarters + 3 * (value & 3)) % 4;
    if (property?.type === 'imir') {
      // 1 exchanges left and right, 0 exchanges top and bottom.
      quarters = ((value & 1 ? 4 : 6) - quarters) % 4;
      mirrored = 1 - mirrored;
    }
  }
  return ORIENTATIONS[mirrored]![quarters]!;
}

async function readMeta(file: string): Promise<Buffer> {
  const handle = await open(file);
  try {
    const { size: length } = await handle.stat();
    const head = Buffer.alloc(16);
    for (let at = 0; at + 8 <= length; ) {
      await handle.read(head, 0, 16, at);
      const [size, start] = sizeOfBox(head, 0, length - at);
      if (size < start) break;
      if (head.toString('latin1', 4, 8) === 'meta') {
        const meta = Buffer.alloc(Math.min(size - start, length - at - start, LONGEST_META));
        await handle.read(meta, 0, meta.length, at + start);
        return meta;
      }
      at += size;
    }
    throw new Error('the file has no table of contents');
  } finally {
    await handle.close();
  }
}

/** Numbers of the properties that belong to an item, counted from 1. */
function propertiesOf(links: Buffer, id: number): number[] {
  const hasLongIds = links[0] !== 0;
  const hasLongNumbers = (links[3]! & 1) === 1;
  let at = 8;
  for (let rest = links.readUInt32BE(4); rest > 0; rest -= 1) {
    const item = hasLongIds ? links.readUInt32BE(at) : links.readUInt16BE(at);
    at += hasLongIds ? 4 : 2;
    const count = links[at]!;
    at += 1;
    const numbers = Array.from({ length: count }, (_, index) =>
      hasLongNumbers ? links.readUInt16BE(at + index * 2) & 0x7fff : links[at + index]! & 0x7f,
    );
    if (item === id) return numbers;
    at += count * (hasLongNumbers ? 2 : 1);
  }
  return [];
}

import { EncodedPacketSink, VideoSampleSink, type VideoSample } from 'mediabunny';
import type * as server from '../../../analysis/reading.ts';
import { disk, toBlob } from '../../disk/disk.ts';
import type { Size } from '../../media/canvas.ts';
import { openMedia, picturesAt, samplesOf } from '../../media/open.ts';
import { soundOf } from '../../media/sound.ts';
import { open } from '../../node/fs.ts';

/** How the analysis reads files with the browser. */

/** Pictures that are drawn onto one canvas and read back together, because reading back takes long. */
const ACROSS = 4;
const AT_ONCE = ACROSS * ACROSS;
/** Seconds that a picture may come too late and still count for its place. */
const LATE = 0.002;
/** Seconds that a key frame may be away from where a picture is wanted. */
const NEAR = 1;
const HEADER = 44;

const read = async (file: string) => openMedia(toBlob(await disk().read(file)));

/** Draws small pictures, and gives them back as numbers. */
class Sheet {
  readonly #size: Size;
  readonly #canvas: OffscreenCanvas;
  readonly #context: OffscreenCanvasRenderingContext2D;
  #count = 0;

  constructor(size: Size) {
    this.#size = size;
    this.#canvas = new OffscreenCanvas(size.width * ACROSS, size.height * ACROSS);
    this.#context = this.#canvas.getContext('2d', { alpha: false })!;
    this.#context.imageSmoothingQuality = 'high';
  }

  get isFull(): boolean {
    return this.#count === AT_ONCE;
  }

  add(picture: VideoSample): void {
    const { width, height } = this.#size;
    picture.draw(this.#context, (this.#count % ACROSS) * width, Math.floor(this.#count / ACROSS) * height, width, height);
    this.#count += 1;
  }

  /** All pictures since the last time: four numbers for every pixel, without gaps between the rows. */
  take(): Uint8ClampedArray[] {
    const { width, height } = this.#size;
    const count = this.#count;
    this.#count = 0;
    if (count === 0) return [];
    const rowLength = width * Math.min(count, ACROSS);
    const { data } = this.#context.getImageData(0, 0, rowLength, height * Math.ceil(count / ACROSS));
    return Array.from({ length: count }, (_, index) => {
      const picture = new Uint8ClampedArray(width * height * 4);
      const [left, top] = [(index % ACROSS) * width, Math.floor(index / ACROSS) * height];
      for (let row = 0; row < height; row += 1) {
        const start = ((top + row) * rowLength + left) * 4;
        picture.set(data.subarray(start, start + width * 4), row * width * 4);
      }
      return picture;
    });
  }

  close(): void {
    this.#canvas.width = 0;
    this.#canvas.height = 0;
  }
}

/** Light and colours as videos store them, which is what the measurements were made for: BT.709 from 16 to 235. */
function lightOf(picture: Uint8ClampedArray, target: Uint8Array): void {
  for (let pixel = 0, at = 0; at < picture.length; pixel += 1, at += 4) {
    target[pixel] = 16.5 + 0.18259 * picture[at]! + 0.61423 * picture[at + 1]! + 0.06201 * picture[at + 2]!;
  }
}

function coloursOf(picture: Uint8ClampedArray, { width, height }: Size, target: Uint8Array): void {
  const pixels = width * height;
  let index = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let [red, green, blue] = [0, 0, 0];
      for (const at of [y * width + x, y * width + x + 1, (y + 1) * width + x, (y + 1) * width + x + 1]) {
        red += picture[at * 4]!;
        green += picture[at * 4 + 1]!;
        blue += picture[at * 4 + 2]!;
      }
      target[pixels + index] = 128.5 + (-0.10064 * red - 0.33857 * green + 0.43922 * blue) / 4;
      target[pixels * 1.25 + index] = 128.5 + (0.43922 * red - 0.39894 * green - 0.04027 * blue) / 4;
      index += 1;
    }
  }
}

export const everyPicture: typeof server.everyPicture = async function* ({ file, media: { fps, duration } }, size) {
  const { input, video } = await read(file);
  const sheet = new Sheet(size);
  const result = new Uint8Array(size.width * size.height * 1.5);
  const total = Math.max(1, Math.round(duration * fps));
  let given = 0;
  let last: VideoSample | null = null;

  function* finished(): Generator<Uint8Array> {
    for (const picture of sheet.take()) {
      lightOf(picture, result);
      coloursOf(picture, size, result);
      yield result;
    }
  }
  /** A picture is seen until the next one, so it may count for several places or for none. */
  function* until(end: number, picture: VideoSample): Generator<Uint8Array> {
    for (; given < Math.min(end, total); given += 1) {
      sheet.add(picture);
      if (sheet.isFull) yield* finished();
    }
  }

  try {
    if (!video) throw new Error(`There is no picture in ${file}`);
    for await (const picture of samplesOf<VideoSample>(new VideoSampleSink(video))) {
      if (last) {
        yield* until(Math.ceil((picture.timestamp - LATE) * fps), last);
        last.close();
      }
      last = picture;
    }
    if (last) yield* until(total, last);
    yield* finished();
  } finally {
    last?.close();
    sheet.close();
    input.dispose();
  }
};

export const everySecond: typeof server.everySecond = async function* ({ file, media }, size) {
  const { input, video } = await read(file);
  const sheet = new Sheet(size);
  try {
    if (!video) throw new Error(`There is no picture in ${file}`);
    const packets = new EncodedPacketSink(video);
    const first = await video.getFirstTimestamp();
    const times: number[] = [];
    for (let second = 0; second < Math.max(1, media.duration); second += 1) {
      const key = (await packets.getKeyPacket(second, { metadataOnly: true }))?.timestamp ?? first;
      times.push(second - key < NEAR ? key : second);
    }
    for await (const picture of picturesAt(new VideoSampleSink(video), times)) {
      if (!picture) continue;
      sheet.add(picture);
      picture.close();
      // These are larger, so each is read on its own.
      const light = new Uint8Array(size.width * size.height);
      lightOf(sheet.take()[0]!, light);
      yield light;
    }
  } finally {
    sheet.close();
    input.dispose();
  }
};

export const writeSamples: typeof server.writeSamples = async (from, target, rate, { signal }) => {
  const { input, audio } = await read(from);
  const output = await open(target, 'w');
  try {
    if (!audio) throw new Error(`There is no sound in ${from}`);
    // Nobody reads what is in the header.
    await output.write(new Uint8Array(HEADER));
    for await (const [samples] of soundOf(audio, { rate, channels: 1, signal })) {
      const numbers = Int16Array.from(samples!, (sample) => Math.max(-32768, Math.min(32767, Math.round(sample * 32768))));
      await output.write(new Uint8Array(numbers.buffer));
    }
    await output.close();
  } finally {
    input.dispose();
  }
};

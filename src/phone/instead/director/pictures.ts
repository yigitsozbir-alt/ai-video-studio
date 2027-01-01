import { Buffer } from 'buffer';
import { VideoSampleSink } from 'mediabunny';
import type { QuarterTurns } from '../../../core/asset.ts';
import type * as server from '../../../director/pictures.ts';
import type { RawPicture } from '../../../director/pictures.ts';
import { disk, toBlob } from '../../disk/disk.ts';
import { inForeground } from '../../foreground.ts';
import { drawTurned, onCanvas, type Context, type Size } from '../../media/canvas.ts';
import { openMedia, picturesAt } from '../../media/open.ts';
import { openPhoto, photoType } from '../../media/photo.ts';

/** What the director does with pictures, done by the browser. */

export type { FootageFile, FrameOptions, RawPicture } from '../../../director/pictures.ts';

interface Wish extends Size {
  file: string;
  second: number;
  signal: AbortSignal;
  resolve: (picture: RawPicture) => void;
  reject: (reason: unknown) => void;
}

/**
 * Pictures of videos that somebody waits for. Phones have few decoders, and
 * finding the first picture takes longer than going on to the next one. So one
 * video is open at a time, and everything that is wanted of it is read in order.
 */
const wishes: Wish[] = [];
let isReading = false;

export const readPicture: typeof server.readPicture = (footage, second, width, height, { signal }) => {
  if (footage.kind === 'image') return readPhoto(footage.file, { width, height });
  return new Promise((resolve, reject) => {
    wishes.push({ file: footage.file, second, width, height, signal, resolve, reject });
    if (!isReading) void readVideos();
  });
};

async function readVideos(): Promise<void> {
  isReading = true;
  // Whoever wants one picture mostly wants several.
  await Promise.resolve();
  for (let first = wishes[0]; first; first = wishes[0]) {
    const { file, signal } = first;
    const together = wishes.filter((wish) => wish.file === file && wish.signal === signal).toSorted((a, b) => a.second - b.second);
    for (const wish of together) wishes.splice(wishes.indexOf(wish), 1);
    try {
      await inForeground(signal, () => readVideo(file, together));
    } catch (error) {
      for (const { reject } of together) reject(error);
    }
  }
  isReading = false;
}

/** Takes every wish off the list that it fulfils, so another try goes on with the rest. */
async function readVideo(file: string, together: Wish[]): Promise<void> {
  const { input, video } = await openMedia(toBlob(await disk().read(file)));
  try {
    if (!video) throw new Error(`There is no picture in ${file}`);
    const start = await video.getFirstTimestamp();
    const times = together.map(({ second }) => Math.max(second, start));
    // After the end this gives the last picture.
    for await (const sample of picturesAt(new VideoSampleSink(video), times)) {
      const wish = together[0]!;
      if (!sample) throw new Error(`There is no picture at second ${wish.second} of ${file}`);
      try {
        wish.signal.throwIfAborted();
        wish.resolve(await drawn(wish, (context) => sample.draw(context, 0, 0, wish.width, wish.height)));
      } finally {
        sample.close();
      }
      together.shift();
    }
  } finally {
    input.dispose();
  }
}

async function readPhoto(file: string, size: Size): Promise<RawPicture> {
  const contents = toBlob(await disk().read(file));
  const type = await photoType(contents);
  if (!type) throw new Error(`${file} is not a picture`);
  const photo = await openPhoto(contents, type);
  try {
    return await drawn(size, (context) => {
      context.fillStyle = '#808080';
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(photo, 0, 0, size.width, size.height);
    });
  } finally {
    photo.close();
  }
}

/** What is on a canvas after `draw`, with three numbers for every pixel. */
function drawn({ width, height }: Size, draw: (context: Context) => void): Promise<RawPicture> {
  return onCanvas({ width, height }, (context) => {
    draw(context);
    const { data: pixels } = context.getImageData(0, 0, width, height);
    const data = Buffer.alloc(width * height * 3);
    for (let to = 0, from = 0; to < data.length; to += 3, from += 4) {
      data[to] = pixels[from]!;
      data[to + 1] = pixels[from + 1]!;
      data[to + 2] = pixels[from + 2]!;
    }
    return { data, width, height };
  });
}

/** Gives `work` a canvas with the picture on it. */
function onPicture<T>({ data, width, height }: RawPicture, work: (canvas: OffscreenCanvas) => Promise<T>): Promise<T> {
  return onCanvas({ width, height }, (context, canvas) => {
    const pixels = context.createImageData(width, height);
    for (let to = 0, from = 0; from < data.length; to += 4, from += 3) {
      pixels.data[to] = data[from]!;
      pixels.data[to + 1] = data[from + 1]!;
      pixels.data[to + 2] = data[from + 2]!;
      pixels.data[to + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return work(canvas);
  });
}

export const toJpeg: typeof server.toJpeg = (picture) =>
  onPicture(picture, async (canvas) => Buffer.from(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer()));

/** Safari cannot write WebP. Browsers look at what is in a file and not at its name. */
export const toCover: typeof server.toCover = toJpeg;

export const openPicture: typeof server.openPicture = async (picture) => {
  const image = await createImageBitmap(new Blob([picture as Uint8Array<ArrayBuffer>]));
  try {
    return await drawn(image, (context) => context.drawImage(image, 0, 0));
  } finally {
    image.close();
  }
};

export const turnInSquare: typeof server.turnInSquare = (picture, degrees, side) =>
  onPicture(picture, (canvas) =>
    drawn({ width: side, height: side }, (context) => {
      const turn = (degrees / 90) as QuarterTurns;
      const [across, down] = turn % 2 === 1 ? [picture.height, picture.width] : [picture.width, picture.height];
      const scale = side / Math.max(across, down);
      const [width, height] = [across * scale, down * scale];
      context.fillStyle = '#181818';
      context.fillRect(0, 0, side, side);
      drawTurned(context, canvas, turn, { width, height }, (side - width) / 2, (side - height) / 2);
    }),
  );

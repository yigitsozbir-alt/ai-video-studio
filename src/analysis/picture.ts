import type { PictureMeasures } from '../core/analysis.ts';
import type { MediaInfo } from '../core/asset.ts';
import { CutFinder } from './cuts.ts';
import { motionBetween, type FrameMotion } from './motion-field.ts';
import { decode, type ReadOptions } from './stream.ts';

/** Small pictures are enough to see light and movement, and keep an hour of footage quick to read. */
const LONG_SIDE = 160;
/** Focus needs finer detail. */
const FOCUS_LONG_SIDE = 640;
/** Pictures compared per second. More would only measure noise. */
const MOTION_RATE = 12;
export const PICTURE_STEP = 0.25;

const sizeOf = ({ width, height }: MediaInfo, longSide: number) => {
  const scale = longSide / Math.max(width, height);
  return { width: Math.max(16, 2 * Math.round((width * scale) / 2)), height: Math.max(16, 2 * Math.round((height * scale) / 2)) };
};

/** Reads the light copy of a video, which has a constant frame rate and a key frame every second. */
export async function measurePicture(
  file: string,
  media: MediaInfo,
  options: ReadOptions,
  onProgress: (fraction: number) => void = () => {},
): Promise<PictureMeasures> {
  const [measures, focus] = await Promise.all([readFrames(file, media, options, onProgress), readFocus(file, media, options)]);
  const seconds = (index: number) => Math.min(focus.length - 1, Math.floor(index * PICTURE_STEP));
  return { ...measures, sharpness: measures.middle.map((_, index) => focus[seconds(index)] ?? 0) };
}

async function readFrames(
  file: string,
  media: MediaInfo,
  options: ReadOptions,
  onProgress: (fraction: number) => void,
): Promise<Omit<PictureMeasures, 'sharpness'>> {
  const { width, height } = sizeOf(media, LONG_SIDE);
  const pixels = width * height;
  const args = [
    ...['-i', file, '-an', '-vf', `scale=${width}:${height}:flags=area,format=yuv420p`],
    ...['-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-f', 'image2pipe', 'pipe:1'],
  ];

  const finder = new CutFinder(width, height, media.fps);
  const measures: Omit<PictureMeasures, 'sharpness'> = {
    step: PICTURE_STEP,
    cuts: [],
    ...{ dark: [], middle: [], bright: [], u: [], v: [], action: [], panX: [], panY: [], zoom: [], shake: [] },
  };
  const stride = Math.max(1, Math.round(media.fps / MOTION_RATE));
  const perSecond = media.fps / stride;
  const moves: Array<FrameMotion | null> = [];
  let reference: Uint8Array | null = null;
  let frame = 0;

  for await (const block of decode(args, pixels + pixels / 2, options)) {
    const light = Uint8Array.prototype.slice.call(block, 0, pixels);
    finder.add(light);
    if (frame % stride === 0) {
      const last = moves.at(-1) ?? null;
      if (reference) moves.push(motionBetween(reference, light, width, height, last));
      reference = light;
    }
    if (measures.middle.length * PICTURE_STEP <= frame / media.fps) {
      const [dark, middle, bright] = percentiles(light, [0.05, 0.5, 0.95]);
      measures.dark.push(dark!);
      measures.middle.push(middle!);
      measures.bright.push(bright!);
      measures.u.push(round(averageOf(block.subarray(pixels, pixels * 1.25)) - 128));
      measures.v.push(round(averageOf(block.subarray(pixels * 1.25)) - 128));
    }
    frame += 1;
    if (frame % 200 === 0) onProgress(Math.min(1, frame / media.fps / Math.max(0.1, media.duration)));
  }

  const cuts = finder.end();
  // A cut looks like a wild movement. It is not one.
  for (const cut of cuts) {
    const index = Math.ceil(cut / stride) - 1;
    if (index >= 0 && index < moves.length) moves[index] = null;
  }
  measures.cuts = cuts.map((cut) => round(cut / media.fps, 1000));
  describeMoves(moves, perSecond, measures);
  return measures;
}

/** Turns movements between frames into speeds per sample, split into path and trembling. */
function describeMoves(
  moves: Array<FrameMotion | null>,
  perSecond: number,
  measures: Omit<PictureMeasures, 'sharpness'>,
): void {
  const reach = Math.max(1, Math.round(perSecond * 0.4));
  const smooth = (read: (move: FrameMotion) => number) =>
    moves.map((_, index) => {
      let [sum, count] = [0, 0];
      for (let near = Math.max(0, index - reach); near <= Math.min(moves.length - 1, index + reach); near += 1) {
        const move = moves[near];
        if (!move) continue;
        sum += read(move);
        count += 1;
      }
      return count === 0 ? 0 : sum / count;
    });
  const [pathX, pathY, pathZoom] = [smooth(({ x }) => x), smooth(({ y }) => y), smooth(({ zoom }) => zoom)];

  for (let sample = 0; sample < measures.middle.length; sample += 1) {
    const from = Math.floor(sample * PICTURE_STEP * perSecond);
    const to = Math.max(from + 1, Math.floor((sample + 1) * PICTURE_STEP * perSecond));
    let [x, y, zoom, action, tremble, count] = [0, 0, 0, 0, 0, 0];
    for (let index = from; index < Math.min(to, moves.length); index += 1) {
      const move = moves[index];
      if (!move) continue;
      count += 1;
      x += pathX[index]!;
      y += pathY[index]!;
      zoom += pathZoom[index]!;
      action += move.action;
      tremble += (move.x - pathX[index]!) ** 2 + (move.y - pathY[index]!) ** 2;
    }
    const speed = (sum: number) => (count === 0 ? 0 : round((sum / count) * perSecond * 100));
    // The picture moves to the left when the camera turns to the right.
    measures.panX.push(speed(-x));
    measures.panY.push(speed(y));
    measures.zoom.push(speed(zoom));
    measures.action.push(speed(action));
    measures.shake.push(count === 0 ? 0 : round(Math.sqrt(tremble / count) * 100, 100));
  }
}

/** Sharpness of every second, from the key frames alone. */
async function readFocus(file: string, media: MediaInfo, options: ReadOptions): Promise<number[]> {
  const { width, height } = sizeOf(media, Math.min(FOCUS_LONG_SIDE, Math.max(media.width, media.height)));
  const args = [
    ...['-skip_frame', 'nokey', '-i', file, '-an', '-vf', `scale=${width}:${height}:flags=area,format=gray`],
    ...['-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-f', 'image2pipe', 'pipe:1'],
  ];
  const values: number[] = [];
  for await (const picture of decode(args, width * height, options)) values.push(sharpnessOf(picture, width, height));
  return values;
}

/**
 * Compares the finest detail with the coarser detail around it, in the parts of
 * the picture that have any. Only the best parts count: a face in focus in front
 * of a soft background is a sharp picture.
 */
export function sharpnessOf(picture: Uint8Array, width: number, height: number): number {
  const size = 32;
  const scores: number[] = [];
  for (let top = 2; top + size + 2 <= height; top += size) {
    for (let left = 2; left + size + 2 <= width; left += size) {
      let [fine, coarse] = [0, 0];
      for (let y = top; y < top + size; y += 1) {
        for (let x = left; x < left + size; x += 1) {
          const at = y * width + x;
          const middle = 2 * picture[at]!;
          fine += Math.abs(middle - picture[at - 1]! - picture[at + 1]!) + Math.abs(middle - picture[at - width]! - picture[at + width]!);
          coarse +=
            Math.abs(middle - picture[at - 2]! - picture[at + 2]!) +
            Math.abs(middle - picture[at - 2 * width]! - picture[at + 2 * width]!);
        }
      }
      // Flat areas have nothing to be sharp about.
      if (coarse / (size * size) > 5) scores.push(fine / coarse);
    }
  }
  if (scores.length === 0) return 0;
  const best = scores.toSorted((a, b) => b - a).slice(0, Math.max(3, Math.round(scores.length * 0.2)));
  const score = best.reduce((sum, value) => sum + value, 0) / best.length;
  // 0.25 is what a fully blurred edge gives, single-pixel detail comes close to 1.
  return Math.round(Math.min(1, Math.max(0, (score - 0.27) / 0.45)) * 100);
}

function percentiles(light: Uint8Array, shares: number[]): number[] {
  const counts = new Uint32Array(256);
  for (const value of light) counts[value]! += 1;
  return shares.map((share) => {
    let left = share * light.length;
    let value = 0;
    while (value < 255 && (left -= counts[value]!) > 0) value += 1;
    return value;
  });
}

function averageOf(values: Uint8Array): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

const round = (value: number, scale = 10) => Math.round(value * scale) / scale;

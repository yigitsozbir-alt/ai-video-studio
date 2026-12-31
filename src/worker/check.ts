import type { Toolchain } from '../server/ffmpeg.ts';
import { timesOf } from './times.ts';

interface Plan {
  /** Number of pictures. */
  frames: number;
  fps: number;
  tools: Toolchain;
  signal: AbortSignal;
}

/** Seconds that the sound may be longer than the picture. Encoders fill up their last block. */
const ROOM = 0.1;
/** Pictures that a time may be away from its place, because no computer divides exactly. */
const INEXACT = 0.001;

/**
 * What is wrong with a video that was put together here, in words for the log.
 * Null when it has as many pictures as planned and each of them comes exactly
 * in time. Whoever joins and copies videos also does it with what does not fit
 * together, and then says nothing about it.
 */
export async function faultOf(file: string, { frames, fps, ...options }: Plan): Promise<string | null> {
  const { pictures, length } = await timesOf(file, options);
  if (pictures.length !== frames) return `it has ${pictures.length} pictures instead of ${frames}`;
  const places = pictures.map((second) => second * fps).toSorted((a, b) => a - b);
  // A time that is missing is wrong as well.
  const wrong = places.findIndex((place, index) => !(Math.abs(place - index) <= INEXACT));
  if (wrong >= 0) return `picture ${wrong} of ${frames} is shown at ${places[wrong]} instead of ${wrong}`;
  const planned = frames / fps;
  return Math.abs(length - planned) <= ROOM ? null : `it is ${length} s long instead of ${planned} s`;
}

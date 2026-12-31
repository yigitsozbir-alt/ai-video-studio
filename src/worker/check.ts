import { probe, type Toolchain } from '../server/ffmpeg.ts';

interface Plan {
  /** Number of pictures. */
  frames: number;
  fps: number;
  tools: Toolchain;
  signal: AbortSignal;
}

/** Seconds that the sound may be longer than the picture. Encoders fill up their last block. */
const ROOM = 0.1;

/**
 * What is wrong with a video that was put together here, in words for the log.
 * Null when it has as many pictures as planned and each of them comes exactly
 * in time. FFmpeg also joins and copies what does not fit together, and then
 * says nothing about it.
 */
export async function faultOf(file: string, { frames, fps, tools, signal }: Plan): Promise<string | null> {
  const { streams: [picture], packets = [], format } = await probe(tools, file, signal, [
    ...['-select_streams', 'v:0', '-show_entries', 'packet=pts'],
  ]);
  if (packets.length !== frames) return `it has ${packets.length} pictures instead of ${frames}`;
  const steps = Number(picture?.time_base?.split('/')[1]) / fps;
  const times = packets.map(({ pts }) => pts ?? Number.NaN).toSorted((a, b) => a - b);
  const wrong = times.findIndex((time, index) => time !== index * steps);
  if (wrong >= 0) return `picture ${wrong} of ${frames} is shown at ${times[wrong]! / steps} instead of ${wrong}`;
  const [length, planned] = [Number(format.duration), frames / fps];
  // The length of a video is that of its longest part.
  return Math.abs(length - planned) <= ROOM ? null : `it is ${length} s long instead of ${planned} s`;
}

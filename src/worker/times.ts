import { probe, type Toolchain } from '../server/ffmpeg.ts';

export interface Times {
  /** Seconds at which the pictures are shown. */
  pictures: number[];
  /** Seconds. The length of a video is that of its longest part. */
  length: number;
}

/** Reads from a video when each of its pictures is shown, without looking at them. */
export async function timesOf(file: string, { tools, signal }: { tools: Toolchain; signal: AbortSignal }): Promise<Times> {
  const { streams: [picture], packets = [], format } = await probe(tools, file, signal, [
    ...['-select_streams', 'v:0', '-show_entries', 'packet=pts'],
  ]);
  const steps = Number(picture?.time_base?.split('/')[1]);
  return { pictures: packets.map(({ pts }) => (pts ?? Number.NaN) / steps), length: Number(format.duration) };
}

import type { MediaInfo } from '../core/asset.ts';
import { startFfmpeg } from '../server/ffmpeg.ts';
import { decode, type ReadOptions } from './stream.ts';

/** How the analysis reads files: with FFmpeg. A phone does it with its browser. */

interface Source {
  file: string;
  media: MediaInfo;
}

interface Size {
  width: number;
  height: number;
}

const RAW = ['-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-f', 'image2pipe', 'pipe:1'];

/**
 * Every picture of a video in this size: the light of all pixels, and then the
 * two colours at half the width and height. Each is only valid until the next one.
 */
export function everyPicture({ file }: Source, { width, height }: Size, options: ReadOptions): AsyncGenerator<Uint8Array> {
  const pixels = width * height;
  return decode(['-i', file, '-an', '-vf', `scale=${width}:${height}:flags=area,format=yuv420p`, ...RAW], pixels + pixels / 2, options);
}

/** The light of one picture for every second. The light copy of a video has a key frame there, so the rest need not be decoded. */
export function everySecond({ file }: Source, { width, height }: Size, options: ReadOptions): AsyncGenerator<Uint8Array> {
  const filter = `scale=${width}:${height}:flags=area,format=gray`;
  return decode(['-skip_frame', 'nokey', '-i', file, '-an', '-vf', filter, ...RAW], width * height, options);
}

/** Writes the sound of a file as plain mono samples of 16 bits, with a header of 44 bytes. */
export async function writeSamples(input: string, target: string, rate: number, { tools, signal }: ReadOptions): Promise<void> {
  signal.throwIfAborted();
  const { child, failure } = startFfmpeg(tools, [
    ...['-y', '-i', input, '-map', '0:a:0', '-ac', '1', '-ar', String(rate)],
    ...['-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-f', 'wav', target],
  ]);
  child.stdin!.end();
  child.stdout!.resume();
  const stop = () => child.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  const reason = await failure.finally(() => signal.removeEventListener('abort', stop));
  signal.throwIfAborted();
  if (reason) throw new Error(reason);
}

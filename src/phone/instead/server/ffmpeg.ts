import type { Toolchain } from '../../../server/ffmpeg.ts';

/** The browser itself reads and writes videos. What asks for FFmpeg only passes it on. */
export async function toolchains(): Promise<Toolchain[]> {
  return [{ name: 'bundled', ffmpeg: '', ffprobe: '', env: {} as Toolchain['env'] }];
}

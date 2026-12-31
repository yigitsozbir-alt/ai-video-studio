import { decode } from '../analysis/stream.ts';
import type { Toolchain } from '../server/ffmpeg.ts';
import { sharp } from '../server/sharp.ts';

/** Everything that is done with pictures of the footage by FFmpeg and sharp. A phone does it with its browser. */

/** Pixels of 24 bits, without gaps between the rows. */
export interface RawPicture {
  data: Buffer;
  width: number;
  height: number;
}

export interface FootageFile {
  kind: 'video' | 'image';
  /** preview.mp4 or preview.webp. */
  file: string;
  /** Seconds. 0 for photos. */
  duration: number;
  width: number;
  height: number;
}

export interface FrameOptions {
  tools: Toolchain;
  signal: AbortSignal;
}

/** A picture of the footage in exactly this size. */
export async function readPicture(footage: FootageFile, second: number, width: number, height: number, options: FrameOptions): Promise<RawPicture> {
  if (footage.kind === 'image') {
    const data = await sharp(footage.file).flatten({ background: '#808080' }).resize(width, height, { fit: 'fill' }).toColourspace('srgb').raw().toBuffer();
    return { data, width, height };
  }
  // The last frame starts a little before the end, and some files are a little shorter than they say.
  for (const back of [0.05, 0.3, 1]) {
    const at = Math.max(0, Math.min(second, footage.duration - back));
    const args = [
      ...['-ss', at.toFixed(3), '-i', footage.file, '-map', '0:v:0', '-frames:v', '1'],
      ...['-vf', `scale=${width}:${height}:flags=area`, '-pix_fmt', 'rgb24', '-c:v', 'rawvideo', '-f', 'image2pipe', 'pipe:1'],
    ];
    for await (const block of decode(args, width * height * 3, options)) return { data: Buffer.from(block), width, height };
  }
  throw new Error(`There is no picture at second ${second} of ${footage.file}`);
}

export function toJpeg({ data, width, height }: RawPicture): Promise<Buffer> {
  return sharp(data, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 82, chromaSubsampling: '4:4:4' })
    .toBuffer();
}

/** What a finished film shows in lists and before it plays. */
export function toCover({ data, width, height }: RawPicture): Promise<Buffer> {
  return sharp(data, { raw: { width, height, channels: 3 } })
    .webp({ quality: 82 })
    .toBuffer();
}

/** Opens a picture that was drawn for the film. */
export async function openPicture(picture: Buffer): Promise<RawPicture> {
  const { data, info } = await sharp(picture).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Turns a picture clockwise and puts it into the middle of a dark square. */
export async function turnInSquare({ data, width, height }: RawPicture, degrees: number, side: number): Promise<RawPicture> {
  const turned = await sharp(data, { raw: { width, height, channels: 3 } })
    .rotate(degrees)
    .resize(side, side, { fit: 'contain', background: '#181818' })
    .raw()
    .toBuffer();
  return { data: turned, width: side, height: side };
}

import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Region } from 'sharp';
import { numberedFiles, toolchains } from '../../src/server/ffmpeg.ts';
import { remove } from '../../src/server/files.ts';
import { sharp } from '../../src/server/sharp.ts';

/**
 * Test media whose content can be read back. Every video frame carries the clip
 * number and its own frame number as a bar code, and sound is made of known
 * tones, so a test can tell exactly what a produced file shows and plays.
 */

const ID_BITS = 4;
const FRAME_BITS = 10;
const BITS = ID_BITS + FRAME_BITS;

export async function ffmpegBundled(args: string[], input?: Buffer[]): Promise<Buffer> {
  const tools = (await toolchains()).find((candidate) => candidate.name === 'bundled');
  if (!tools) throw new Error('the FFmpeg shipped with Remotion is not available');
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { env: tools.env });
    const output: Buffer[] = [];
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(output)) : reject(new Error(errors))));
    child.stdin.on('error', () => {});
    for (const chunk of input ?? []) child.stdin.write(chunk);
    child.stdin.end();
  });
}

function bitsOf(id: number, frame: number): number[] {
  const code = (id << FRAME_BITS) | frame;
  return Array.from({ length: BITS }, (_, index) => (code >> (BITS - 1 - index)) & 1);
}

export async function barcodePng(id: number, frame: number, width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.from(bitsOf(id, frame).map((bit) => (bit ? 235 : 20)));
  return sharp(pixels, { raw: { width: BITS, height: 1, channels: 1 } })
    .resize(width, height, { kernel: 'nearest', fit: 'fill' })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

export type Sound = (seconds: number) => number;

export const tone =
  (frequency: number, level = 0.5): Sound =>
  (seconds) =>
    level * Math.sin(2 * Math.PI * frequency * seconds);

export function wav(seconds: number, sound: Sound, sampleRate = 48000): Buffer {
  const count = Math.round(seconds * sampleRate);
  const data = Buffer.alloc(count * 2);
  for (let index = 0; index < count; index += 1) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sound(index / sampleRate))) * 32767), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

interface BarcodeVideo {
  /** 0 to 15, tells sources apart. */
  id: number;
  frames: number;
  fps?: number;
  width?: number;
  height?: number;
  sound?: Sound;
  /** Encoder settings, H.264 by default. */
  encode?: string[];
}

export async function makeVideo(
  file: string,
  { id, frames, fps = 30, width = 640, height = 360, sound, encode }: BarcodeVideo,
): Promise<string> {
  const pictures = await Promise.all(
    Array.from({ length: frames }, (_, frame) => barcodePng(id, frame, width, height)),
  );
  const soundFile = `${file}.wav`;
  if (sound) await writeFile(soundFile, wav(frames / fps, sound));
  await ffmpegBundled(
    [
      ...['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0'],
      ...(sound ? ['-i', soundFile, '-c:a', 'aac'] : []),
      ...(encode ?? ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p']),
      file,
    ],
    pictures,
  );
  await remove(soundFile);
  return file;
}

/** Reads the bar code of every frame as "id:frame". Unreadable frames become "?". */
export async function readFrames(file: string, options: { rotate?: number; crop?: Region } = {}): Promise<string[]> {
  const directory = await mkdtemp(`${file}-frames-`);
  try {
    await ffmpegBundled(['-i', file, '-an', '-fps_mode', 'passthrough', '-f', 'image2', numberedFiles(directory, '%05d.png')]);
    const names = (await readdir(directory)).toSorted();
    return await Promise.all(
      names.map(async (name) => {
        let image = sharp(path.join(directory, name));
        if (options.rotate) image = sharp(await image.rotate(options.rotate).png().toBuffer());
        if (options.crop) image = sharp(await image.extract(options.crop).png().toBuffer());
        return decodeBarcode(await image.png().toBuffer());
      }),
    );
  } finally {
    await remove(directory);
  }
}

/** When each picture is shown, counted in pictures: 0, 1, 2 and so on if none is early or late. */
export async function pictureTimes(file: string, fps = 30): Promise<number[]> {
  const [tools] = await toolchains();
  const question = ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=time_base:packet=pts', '-of', 'json', file];
  const { stdout } = await promisify(execFile)(tools!.ffprobe, question, { env: tools!.env, maxBuffer: 1e9 });
  const { packets, streams } = JSON.parse(stdout) as { packets: Array<{ pts: number }>; streams: [{ time_base: string }] };
  const steps = Number(streams[0].time_base.split('/')[1]);
  return packets.map(({ pts }) => (pts * fps) / steps).toSorted((a, b) => a - b);
}

export async function decodeBarcode(image: Buffer): Promise<string> {
  const { data, info } = await sharp(image).greyscale().raw().toBuffer({ resolveWithObject: true });
  const row = Math.floor(info.height / 2) * info.width;
  let code = 0;
  for (let bit = 0; bit < BITS; bit += 1) {
    const level = data[(row + Math.floor(((bit + 0.5) * info.width) / BITS)) * info.channels]!;
    if (level > 80 && level < 170) return '?';
    code = (code << 1) | (level >= 170 ? 1 : 0);
  }
  return `${code >> FRAME_BITS}:${code & ((1 << FRAME_BITS) - 1)}`;
}

export interface Samples {
  rate: number;
  data: Float32Array;
}

export async function readSound(file: string): Promise<Samples> {
  const rate = 16000;
  const output = await ffmpegBundled(['-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1']);
  const body = output.subarray(output.indexOf('data') + 8);
  const data = new Float32Array(Math.floor(body.length / 2));
  for (let index = 0; index < data.length; index += 1) data[index] = body.readInt16LE(index * 2) / 32768;
  return { rate, data };
}

/** Amplitude of one frequency between two moments (Goertzel). */
export function toneLevel({ rate, data }: Samples, frequency: number, from: number, to: number): number {
  const slice = data.subarray(Math.round(from * rate), Math.round(to * rate));
  let real = 0;
  let imaginary = 0;
  slice.forEach((sample, index) => {
    const angle = (2 * Math.PI * frequency * index) / rate;
    real += sample * Math.cos(angle);
    imaginary -= sample * Math.sin(angle);
  });
  return (2 * Math.hypot(real, imaginary)) / Math.max(1, slice.length);
}

/**
 * A folder inside the repository's ignored .tmp, removed by the returned function.
 * Its name is as difficult as those that people give to their folders.
 */
export async function temporaryDirectory(name: string): Promise<{ directory: string; remove: () => Promise<void> }> {
  const root = path.resolve('.tmp');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, `${name}, Işıl'ın çekimleri %20 & #1-`));
  return { directory, remove: () => remove(directory) };
}

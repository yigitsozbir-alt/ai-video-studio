import { writeFile } from 'node:fs/promises';
import type { Writable } from 'node:stream';
import type { Part } from '../core/scene.ts';
import { ffmpeg, startFfmpeg, type Toolchain } from '../server/ffmpeg.ts';
import { remove } from '../server/files.ts';
import { SAMPLE_RATE } from './loudness.ts';
import { master, type Mix } from './mixdown.ts';

/** Takes videos apart and puts them together. Their pictures are copied as they are. */

/** Steps in a second, as Remotion writes them. Joined parts all have to count time the same way. */
export const TIME_SCALE = 90_000;

/** A part begins with a complete picture, so it can be copied out of a video as it is. */
export async function takeOut(
  { video, from, until }: Part & { video: string },
  output: string,
  { tools, signal, fps }: { tools: Toolchain; signal: AbortSignal; fps: number },
): Promise<void> {
  const outputs = [
    ...['-map', '0:v:0', '-c', 'copy', '-frames:v', String(until - from)],
    // Joined videos have few steps in a second, and FFmpeg takes each picture of such a video for one step long.
    ...['-bsf:v', `setts=pts=PTS:dts=DTS:duration=1/(${fps}*TB)`, '-video_track_timescale', String(TIME_SCALE)],
    ...['-f', 'mp4', output],
  ];
  await ffmpeg(tools, video, outputs, { signal, inputOptions: ['-ss', (from / fps).toFixed(6)] });
}

interface JoinOptions {
  tools: Toolchain;
  signal: AbortSignal;
  fps: number;
  /** LUFS that the finished video should have. Null leaves the mix as it is. */
  loudness: number | null;
}

/** Makes the video from the parts of its picture, which are copied as they are, and the mix. */
export async function joinVideo(
  parts: string[],
  mix: Mix | null,
  output: string,
  { tools, signal, fps, loudness }: JoinOptions,
): Promise<void> {
  const list = `${output}.txt`;
  await writeFile(list, parts.map((file) => `file '${file.replaceAll("'", String.raw`'\''`)}'\n`).join(''));
  const sound = mix ? ['-f', 'wav', '-i', 'pipe:0', '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '256k'] : [];
  const { child, failure } = startFfmpeg(tools, [
    ...['-f', 'concat', '-safe', '0', '-i', list, ...sound, '-c:v', 'copy'],
    // So few steps in a second leave no room for rounding errors: every frame gets its exact time.
    ...['-video_track_timescale', String(fps * 10), '-movflags', '+faststart', '-f', 'mp4', output],
  ]);
  const abort = () => child.kill('SIGKILL');
  signal.addEventListener('abort', abort, { once: true });
  try {
    const sink = child.stdin!;
    // Broken pipes are reported by the exit code, together with the reason.
    sink.on('error', () => {});
    if (mix) await writeSound(mix, sink, loudness);
    sink.end();
    const reason = await failure;
    signal.throwIfAborted();
    if (reason) throw new Error(reason);
  } finally {
    signal.removeEventListener('abort', abort);
    await remove(list);
  }
}

async function writeSound(mix: Mix, sink: Writable, loudness: number | null): Promise<void> {
  await write(sink, wavHeader(mix.samples));
  for await (const block of master(mix, loudness)) {
    // FFmpeg has given up.
    if (!sink.writable) return;
    await write(sink, toPcm(block));
  }
}

/** Waits until there is room for more. A sink that closed early is noticed by the caller. */
async function write(sink: Writable, chunk: Buffer): Promise<void> {
  if (sink.write(chunk) || sink.destroyed) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      sink.off('drain', done);
      sink.off('close', done);
      resolve();
    };
    sink.on('drain', done);
    sink.on('close', done);
  });
}

function toPcm(samples: Float32Array): Buffer {
  const buffer = Buffer.allocUnsafe(samples.length * 3);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-8_388_608, Math.min(8_388_607, Math.round(samples[index]! * 8_388_607)));
    buffer.writeIntLE(value, index * 3, 3);
  }
  return buffer;
}

function wavHeader(samples: number): Buffer {
  const header = Buffer.alloc(44);
  // Longer than four hours does not fit into the field. FFmpeg then reads until the end.
  const size = Math.min(0xffffffff, samples * 6);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(Math.min(0xffffffff, size + 36), 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 6, 28);
  header.writeUInt16LE(6, 32);
  header.writeUInt16LE(24, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(size, 40);
  return header;
}

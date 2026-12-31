import type { ChildProcess } from 'node:child_process';
import { open, writeFile } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import type { MediaInfo } from '../core/asset.ts';
import { documentDuration, type ProjectDocument } from '../core/document.ts';
import { soundLevel, soundPieces, speechIntervals, type Interval, type SoundPiece, type SpeechRange } from '../core/sound.ts';
import { sourceFrameAt } from '../core/source-time.ts';
import { startFfmpeg, type Toolchain } from '../server/ffmpeg.ts';
import { remove } from '../server/files.ts';
import { Limiter, LoudnessMeter, SAMPLE_RATE } from './loudness.ts';

/**
 * Mixes the sound of an export. Remotion can do that as well, but sets the
 * volume once per video frame, which makes short fades crackle. Here the volume
 * moves smoothly, cuts do not click, and the loudness of the result is measured.
 */

export interface SoundSource {
  audio: string | null;
  media: MediaInfo;
  speech: SpeechRange[] | null;
}

export interface MixJob {
  document: ProjectDocument;
  sources: Record<string, SoundSource>;
  tools: Toolchain;
  signal: AbortSignal;
}

/** A finished mix on disk: raw stereo samples of 32 bits. */
export interface Mix {
  file: string;
  samples: number;
  /** LUFS. Null when it is silent. */
  loudness: number | null;
}

const BLOCK = 4800;
/** The volume is calculated every 5 ms and moves in a straight line in between. */
const CONTROL = 240;
/** Length of the tiny fades at cuts, in samples. */
const DECLICK = 288;
/** Decoders start this long before they are needed. */
const WARM_UP = SAMPLE_RATE * 2;

/** Reads one clip from FFmpeg as it is needed, so memory use does not depend on its length. */
class ClipReader {
  readonly #child: ChildProcess;
  readonly #stream: Readable;
  readonly #failure: Promise<string | null>;
  #pending: Buffer = Buffer.alloc(0);
  /** 1 or 2, known once the header was read. */
  #channels = 0;
  /** Goes on with a read that waits for data. */
  #wake: () => void = () => {};

  constructor(tools: Toolchain, file: string, start: number, seconds: number, speed: number) {
    const { child, failure } = startFfmpeg(tools, [
      ...['-ss', start.toFixed(6), '-t', (seconds * speed + 0.1).toFixed(6), '-i', file],
      ...['-map', '0:a:0', '-af', tempo(speed)],
      ...['-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s24le', '-fflags', '+bitexact', '-f', 'wav', 'pipe:1'],
    ]);
    this.#child = child;
    this.#stream = child.stdout!;
    this.#failure = failure;
    // These listeners have to stay: without one, Node throws away what was not read yet as soon as FFmpeg exits.
    for (const event of ['readable', 'end', 'close']) this.#stream.on(event, () => this.#wake());
  }

  /** Adds the next samples to `target`. Whatever the file does not have stays silent. */
  async read(target: Float32Array): Promise<void> {
    if (this.#channels === 0) await this.#readHeader();
    const size = this.#channels * 3;
    await this.#fill((target.length / 2) * size);
    const frames = Math.min(target.length / 2, Math.floor(this.#pending.length / size));
    // Mono is as loud on both sides as it was. FFmpeg would turn it down.
    const right = size - 3;
    for (let frame = 0; frame < frames; frame += 1) {
      target[frame * 2] = this.#pending.readIntLE(frame * size, 3) / 8_388_608;
      target[frame * 2 + 1] = this.#pending.readIntLE(frame * size + right, 3) / 8_388_608;
    }
    target.fill(0, frames * 2);
    this.#pending = this.#pending.subarray(frames * size);
  }

  async #readHeader(): Promise<void> {
    this.#channels = 2;
    await this.#fill(12);
    let at = 12;
    for (;;) {
      await this.#fill(at + 8);
      if (this.#pending.length < at + 8) return;
      const name = this.#pending.toString('latin1', at, at + 4);
      const size = this.#pending.readUInt32LE(at + 4);
      at += 8;
      if (name === 'fmt ') {
        await this.#fill(at + 4);
        this.#channels = this.#pending.readUInt16LE(at + 2);
      }
      if (name === 'data') break;
      at += size + (size % 2);
    }
    this.#pending = this.#pending.subarray(at);
  }

  async #fill(size: number): Promise<void> {
    const chunks = [this.#pending];
    let length = this.#pending.length;
    while (length < size) {
      const chunk = this.#stream.read() as Buffer | null;
      if (chunk) {
        chunks.push(chunk);
        length += chunk.length;
        continue;
      }
      if (this.#stream.readableEnded || this.#stream.destroyed) {
        const failure = await this.#failure;
        if (failure) throw new Error(failure);
        break;
      }
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
    if (chunks.length > 1) this.#pending = Buffer.concat(chunks);
  }

  close(): void {
    this.#stream.destroy();
    this.#child.kill('SIGKILL');
  }
}

/** Changes the speed and keeps the pitch. One filter only handles factors from 0.5 to 2 well. */
function tempo(speed: number): string {
  const factors: number[] = [];
  let rest = speed;
  while (rest > 2) {
    factors.push(2);
    rest /= 2;
  }
  while (rest < 0.5) {
    factors.push(0.5);
    rest /= 0.5;
  }
  factors.push(rest);
  return factors.map((factor) => (factor === 1 ? 'anull' : `atempo=${factor.toFixed(6)}`)).join(',');
}

interface Voice {
  piece: SoundPiece;
  file: string;
  /** Samples on the timeline. */
  from: number;
  until: number;
  /** False where the neighbour goes on with the very next sample of the same source. */
  hasSoftStart: boolean;
  hasSoftEnd: boolean;
}

function collectVoices({ document, sources }: MixJob): Voice[] {
  const { fps } = document.settings;
  const media = Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, source.media]));
  const toSamples = (frame: number) => Math.round((frame / fps) * SAMPLE_RATE);
  const pieces = soundPieces(document, media);
  const goesOn = (a: SoundPiece, b: SoundPiece) =>
    a.until === b.from &&
    a.clip.assetId === b.clip.assetId &&
    a.clip.speed === b.clip.speed &&
    Math.abs(sourceFrameAt(a.clip, a.until - a.clip.start) - sourceFrameAt(b.clip, b.from - b.clip.start)) < 0.05;
  return pieces.flatMap((piece) => {
    const file = sources[piece.clip.assetId]?.audio;
    if (!file) return [];
    return {
      piece,
      file,
      from: toSamples(piece.from),
      until: toSamples(piece.until),
      hasSoftStart: !pieces.some((other) => goesOn(other, piece)),
      hasSoftEnd: !pieces.some((other) => goesOn(piece, other)),
    };
  });
}

/** Mixes everything into a temporary file and measures it. Null when nothing can be heard. */
export async function mixSound(job: MixJob, file: string, onProgress?: (fraction: number) => void): Promise<Mix | null> {
  const { document, sources, tools, signal } = job;
  const { fps } = document.settings;
  const voices = collectVoices(job);
  if (voices.length === 0) return null;
  const speech = speechIntervals(
    document,
    Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, source.speech ?? undefined])),
  );
  const total = Math.round((documentDuration(document) / fps) * SAMPLE_RATE);
  const meter = new LoudnessMeter();
  const readers = new Map<Voice, ClipReader>();
  const output = await open(file, 'w');
  try {
    for (let start = 0; start < total; start += BLOCK) {
      signal.throwIfAborted();
      const length = Math.min(BLOCK, total - start);
      const mix = new Float32Array(length * 2);
      for (const voice of voices) {
        if (voice.until <= start || voice.from >= start + length + WARM_UP) continue;
        let reader = readers.get(voice);
        if (!reader) {
          const { clip, from, until } = voice.piece;
          const position = Math.max(0, sourceFrameAt(clip, from - clip.start)) / fps;
          reader = new ClipReader(tools, voice.file, position, (until - from) / fps, clip.speed);
          readers.set(voice, reader);
        }
        if (voice.from < start + length) await addVoice(mix, start, length, voice, reader, speech, fps);
      }
      for (const [voice, reader] of readers) {
        if (voice.until > start + length) continue;
        reader.close();
        readers.delete(voice);
      }
      meter.add(mix);
      await output.write(new Uint8Array(mix.buffer));
      onProgress?.((start + length) / total);
    }
  } finally {
    for (const reader of readers.values()) reader.close();
    await output.close();
  }
  return { file, samples: total, loudness: meter.result() };
}

async function addVoice(
  mix: Float32Array,
  start: number,
  length: number,
  voice: Voice,
  reader: ClipReader,
  speech: Interval[],
  fps: number,
): Promise<void> {
  const from = Math.max(voice.from, start);
  const until = Math.min(voice.until, start + length);
  const samples = new Float32Array((until - from) * 2);
  await reader.read(samples);

  const levelAt = (sample: number) => {
    const level = soundLevel(voice.piece, (sample / SAMPLE_RATE) * fps, speech, fps);
    const rise = voice.hasSoftStart ? Math.min(1, (sample - voice.from) / DECLICK) : 1;
    const fall = voice.hasSoftEnd ? Math.min(1, (voice.until - sample) / DECLICK) : 1;
    return level * Math.max(0, Math.min(rise, fall));
  };
  for (let at = from; at < until; at += CONTROL) {
    const end = Math.min(until, at + CONTROL);
    const [first, last] = [levelAt(at), levelAt(end)];
    for (let sample = at; sample < end; sample += 1) {
      const level = first + ((last - first) * (sample - at)) / (end - at);
      const [to, take] = [(sample - start) * 2, (sample - from) * 2];
      mix[to]! += samples[take]! * level;
      mix[to + 1]! += samples[take + 1]! * level;
    }
  }
}

/** The mix is only ever turned up by this much, so a quiet room does not become a loud hiss. */
const MOST_BOOST = 10;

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
  const boost = loudness === null || mix.loudness === null ? 0 : Math.min(MOST_BOOST, loudness - mix.loudness);
  const limiter = new Limiter(10 ** (boost / 20));
  const input = await open(mix.file, 'r');
  try {
    await write(sink, wavHeader(mix.samples));
    let written = 0;
    let skip = Limiter.DELAY;
    while (written < mix.samples && sink.writable) {
      const block = new Float32Array(BLOCK * 2);
      // Past the end the block stays silent and pushes the last samples out of the limiter.
      await input.read(new Uint8Array(block.buffer));
      limiter.process(block);
      const ready = block.subarray(skip * 2, (skip + mix.samples - written) * 2);
      skip = 0;
      await write(sink, toPcm(ready));
      written += ready.length / 2;
    }
  } finally {
    await input.close();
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

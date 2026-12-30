import { open, type FileHandle } from 'node:fs/promises';
import { startFfmpeg } from '../server/ffmpeg.ts';
import type { ReadOptions } from './stream.ts';

/** Samples per second that speech models expect. Enough for loudness and beats as well. */
export const RATE = 16_000;
const HEADER = 44;

/** The sound of a source as plain mono samples on disk, so any part can be read without keeping the rest. */
export class SoundFile {
  readonly #handle: FileHandle;
  /** Number of samples. */
  readonly length: number;

  private constructor(handle: FileHandle, length: number) {
    this.#handle = handle;
    this.length = length;
  }

  /** Decodes `input` into `target`, which the caller removes when done. */
  static async extract(input: string, target: string, { tools, signal }: ReadOptions): Promise<SoundFile> {
    signal.throwIfAborted();
    const { child, failure } = startFfmpeg(tools, [
      ...['-y', '-i', input, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE)],
      ...['-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-f', 'wav', target],
    ]);
    child.stdin!.end();
    child.stdout!.resume();
    const stop = () => child.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    const reason = await failure.finally(() => signal.removeEventListener('abort', stop));
    signal.throwIfAborted();
    if (reason) throw new Error(reason);
    return SoundFile.open(target);
  }

  static async open(file: string): Promise<SoundFile> {
    const handle = await open(file);
    const { size } = await handle.stat();
    return new SoundFile(handle, Math.max(0, Math.floor((size - HEADER) / 2)));
  }

  get seconds(): number {
    return this.length / RATE;
  }

  /** Samples between -1 and 1. Whatever lies outside of the file is silent. */
  async read(start: number, count: number): Promise<Float32Array> {
    const samples = new Float32Array(count);
    const from = Math.max(0, start);
    const wanted = Math.min(this.length, start + count) - from;
    if (wanted <= 0) return samples;
    const bytes = Buffer.allocUnsafe(wanted * 2);
    const { bytesRead } = await this.#handle.read(bytes, 0, bytes.length, HEADER + from * 2);
    for (let index = 0; index < bytesRead >> 1; index += 1) {
      samples[from - start + index] = bytes.readInt16LE(index * 2) / 32768;
    }
    return samples;
  }

  /** Goes through the whole sound in pieces of `size` samples. The last one is filled up with silence. */
  async *blocks(size: number): AsyncGenerator<Float32Array> {
    const count = Math.max(1, Math.floor(RATE / size)) * 10;
    for (let start = 0; start < this.length; start += count * size) {
      const samples = await this.read(start, Math.min(count, Math.ceil((this.length - start) / size)) * size);
      for (let at = 0; at < samples.length; at += size) yield samples.subarray(at, at + size);
    }
  }

  async close(): Promise<void> {
    await this.#handle.close();
  }
}

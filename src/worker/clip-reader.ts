import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { startFfmpeg, type Toolchain } from '../server/ffmpeg.ts';
import { SAMPLE_RATE } from './loudness.ts';

/** Reads one clip from FFmpeg as it is needed, so memory use does not depend on its length. */
export class ClipReader {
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

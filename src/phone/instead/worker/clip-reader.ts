import type * as server from '../../../worker/clip-reader.ts';
import { SAMPLE_RATE } from '../../../worker/loudness.ts';
import { disk, toBlob } from '../../disk/disk.ts';
import { openMedia } from '../../media/open.ts';
import { soundOf } from '../../media/sound.ts';
import { Stretcher } from '../../media/stretch.ts';

/** Seconds that are read beyond the end of a clip, because the pieces of a file do not end there. */
const MORE = 0.1;

/** Reads one clip as it is needed, so memory use does not depend on its length. */
export class ClipReader implements Pick<server.ClipReader, 'read' | 'close'> {
  readonly #sound: AsyncGenerator<Float32Array[]>;
  /** Left and right, as far as they were read and not used yet. */
  #pending: Float32Array[] = [new Float32Array(), new Float32Array()];
  #isOver = false;

  constructor(_tools: unknown, file: string, start: number, seconds: number, speed: number) {
    const sound = read(file, start, start + seconds * speed + MORE);
    this.#sound = speed === 1 ? sound : stretched(sound, speed);
  }

  /** Fills `target` with the next samples. Whatever the file does not have is silent. */
  async read(target: Float32Array): Promise<void> {
    const wanted = target.length / 2;
    let at = 0;
    while (at < wanted && (await this.#hasMore())) {
      const [left, right] = this.#pending as [Float32Array, Float32Array];
      const count = Math.min(wanted - at, left.length);
      for (let index = 0; index < count; index += 1) {
        target[(at + index) * 2] = left[index]!;
        target[(at + index) * 2 + 1] = right[index]!;
      }
      this.#pending = this.#pending.map((samples) => samples.subarray(count));
      at += count;
    }
    target.fill(0, at * 2);
  }

  async #hasMore(): Promise<boolean> {
    while (this.#pending[0]!.length === 0 && !this.#isOver) {
      const { value, done } = await this.#sound.next();
      if (done) this.#isOver = true;
      else this.#pending = value;
    }
    return this.#pending[0]!.length > 0;
  }

  close(): void {
    this.#isOver = true;
    this.#pending = [new Float32Array(), new Float32Array()];
    // Gives the decoder back.
    void this.#sound.return(undefined).catch(() => {});
  }
}

async function* read(file: string, from: number, until: number): AsyncGenerator<Float32Array[], void, undefined> {
  const { input, audio } = await openMedia(toBlob(await disk().read(file)));
  try {
    if (audio) yield* soundOf(audio, { rate: SAMPLE_RATE, channels: 2, from, until });
  } finally {
    input.dispose();
  }
}

async function* stretched(sound: AsyncGenerator<Float32Array[], void, undefined>, speed: number): AsyncGenerator<Float32Array[], void, undefined> {
  const stretcher = new Stretcher(speed, SAMPLE_RATE, 2);
  for await (const samples of sound) yield stretcher.push(samples);
  yield stretcher.end();
}

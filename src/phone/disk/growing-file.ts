import { createId } from '../../core/ids.ts';
import { disk, toBlob } from './disk.ts';

/** Bytes that stay in memory before they go to the disk. */
const PIECE = 8 * 1024 * 1024;

/**
 * A file while it is being written. The browser would keep it in memory until
 * its end, which is too much for a film, so every piece of it goes to the disk
 * on its own.
 */
export class GrowingFile {
  readonly #path: string;
  readonly #pieces: string[] = [];
  #written = new Blob();
  #fresh: Array<Uint8Array<ArrayBuffer>> = [];
  #freshSize = 0;

  constructor(path: string) {
    this.#path = path;
  }

  /** Writes at the end, or over what is there already. */
  async write(data: Uint8Array, position = this.size): Promise<void> {
    if (position > this.size) throw new Error(`${this.#path} would get a hole`);
    if (position < this.size) {
      await this.#put();
      const [before, after] = [this.#written.slice(0, position), this.#written.slice(position + data.length)];
      this.#written = new Blob([before, data.slice(), after]);
      return;
    }
    // The caller may use its memory for something else afterwards.
    this.#fresh.push(data.slice());
    this.#freshSize += data.length;
    if (this.#freshSize >= PIECE) await this.#put();
  }

  get size(): number {
    return this.#written.size + this.#freshSize;
  }

  async finish(): Promise<void> {
    try {
      await disk().write(this.#path, new Blob([this.#written, ...this.#fresh]));
    } finally {
      await this.abandon();
    }
  }

  /** Leaves nothing of it behind. */
  async abandon(): Promise<void> {
    this.#fresh = [];
    this.#freshSize = 0;
    // The folder may be gone already, with everything in it.
    for (const piece of this.#pieces.splice(0)) await disk().remove(piece).catch(() => {});
  }

  async #put(): Promise<void> {
    if (this.#freshSize === 0) return;
    const fresh = new Blob(this.#fresh);
    this.#fresh = [];
    this.#freshSize = 0;
    const piece = `${this.#path}.${createId(8)}.part`;
    await disk().write(piece, fresh);
    this.#pieces.push(piece);
    this.#written = new Blob([this.#written, toBlob(await disk().read(piece))]);
  }
}

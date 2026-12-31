import { createId } from '../../core/ids.ts';
import { cut, disk, type Excerpt } from './disk.ts';

/** Bytes that stay in memory before they go to the disk. */
const PIECE = 8 * 1024 * 1024;

/**
 * A file while it is being written. The browser would keep it in memory until
 * its end, which is too much for a film, so every piece of it goes to the disk
 * on its own. In the end it is made of these pieces, and nothing is copied.
 */
export class GrowingFile {
  readonly #path: string;
  readonly #pieces: string[] = [];
  #parts: Array<Uint8Array<ArrayBuffer> | Excerpt> = [];
  /** The size of all parts. */
  #written = 0;
  #fresh: Array<Uint8Array<ArrayBuffer>> = [];
  #freshSize = 0;

  constructor(path: string) {
    this.#path = path;
  }

  /** Writes at the end, or over what is there already. */
  async write(data: Uint8Array, position = this.size): Promise<void> {
    if (position > this.size) throw new Error(`${this.#path} would get a hole`);
    // The caller may use its memory for something else afterwards.
    const copy = data.slice();
    if (position === this.size) {
      this.#fresh.push(copy);
      this.#freshSize += copy.length;
      if (this.#freshSize >= PIECE) await this.#put();
      return;
    }
    await this.#put();
    const end = position + copy.length;
    this.#parts = [...cut(this.#parts, 0, position), copy, ...cut(this.#parts, end, this.#written)];
    this.#written = Math.max(this.#written, end);
  }

  get size(): number {
    return this.#written + this.#freshSize;
  }

  async finish(): Promise<void> {
    try {
      await this.#put();
      await disk().compose(this.#path, this.#parts);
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
    const [fresh, size] = [this.#fresh, this.#freshSize];
    this.#fresh = [];
    this.#freshSize = 0;
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const data of fresh) {
      bytes.set(data, at);
      at += data.length;
    }
    const file = `${this.#path}.${createId(8)}.part`;
    await disk().write(file, bytes);
    this.#pieces.push(file);
    this.#parts.push({ file, from: 0, until: size });
    this.#written += size;
  }
}

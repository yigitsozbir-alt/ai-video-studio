import type { Change, Store, Stored } from '../../src/phone/disk/page-disk.ts';

/** Blobs that were cut out of others or are made of such. */
const cutOut = new WeakSet<Blob>();

const OwnBlob = Blob;
const { slice } = OwnBlob.prototype;

/** From now on every `TestStore` counts what Safari would store in another way than it looks, see `Whole` in src/phone/disk/disk.ts. */
export function watchBlobs(): void {
  OwnBlob.prototype.slice = function cutOutOf(this: Blob, ...range: Parameters<Blob['slice']>) {
    const part = slice.apply(this, range);
    cutOut.add(part);
    return part;
  };
  // Stays the same class for everybody who asks whether something is a blob.
  globalThis.Blob = new Proxy(OwnBlob, {
    construct(target, [parts = [], options]: ConstructorParameters<typeof Blob>, newTarget) {
      const blob = Reflect.construct(target, [parts, options], newTarget) as Blob;
      if (parts.some((part) => part instanceof OwnBlob && cutOut.has(part))) cutOut.add(blob);
      return blob;
    },
  });
}

export function stopWatchingBlobs(): void {
  OwnBlob.prototype.slice = slice;
  globalThis.Blob = OwnBlob;
}

/** A database that may run out of space. */
export class TestStore implements Store {
  readonly names = new Map<string, Stored>();
  readonly blobs = new Map<string, Blob>();
  /** Whether the next piece of work fails. */
  fails: () => boolean = () => false;
  mistakes = 0;

  async load() {
    return { stored: [...this.names.values()].map((stored) => ({ ...stored })), contents: [...this.blobs.keys()] };
  }

  async change({ put, remove, drop }: Change): Promise<void> {
    if (this.fails()) throw new DOMException('', 'QuotaExceededError');
    // As a database would, this keeps copies.
    for (const stored of put) this.names.set(stored.id, structuredClone(stored));
    for (const id of remove) this.names.delete(id);
    for (const id of drop) this.blobs.delete(id);
  }

  async keep(id: string, contents: Blob): Promise<void> {
    if (cutOut.has(contents)) this.mistakes += 1;
    if (this.fails()) throw new DOMException('', 'QuotaExceededError');
    this.blobs.set(id, contents);
  }

  async contents(id: string): Promise<Blob> {
    const contents = this.blobs.get(id);
    if (!contents) throw new Error(`The store has no ${id}`);
    return contents;
  }
}

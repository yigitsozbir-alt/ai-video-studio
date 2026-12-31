import { Buffer } from 'buffer';
import { disk, DiskError, sizeOf, toBytes, type Contents } from '../disk/disk.ts';

/** What the app needs of Node's `fs/promises`, on the disk of the page. */

type Data = string | Uint8Array;

const encoder = new TextEncoder();
const contentsOf = (data: Data): Uint8Array<ArrayBuffer> => (typeof data === 'string' ? encoder.encode(data) : (data as Uint8Array<ArrayBuffer>));

export async function readFile(file: string, encoding: 'utf8'): Promise<string>;
export async function readFile(file: string): Promise<Buffer>;
export async function readFile(file: string, encoding?: 'utf8'): Promise<string | Buffer> {
  const bytes = await toBytes(await disk().read(file));
  return encoding ? new TextDecoder().decode(bytes) : Buffer.from(bytes);
}

export async function writeFile(file: string, data: Data, { flag = 'w' }: { flag?: string; mode?: number } = {}): Promise<void> {
  await disk().write(file, contentsOf(data), flag === 'wx');
}

export async function copyFile(from: string, to: string): Promise<void> {
  await disk().write(to, await disk().read(from));
}

export async function mkdir(folder: string, { recursive = false }: { recursive?: boolean } = {}): Promise<void> {
  await disk().makeFolder(folder, recursive);
}

export async function rm(path: string, { recursive = false, force = false }: { recursive?: boolean; force?: boolean } = {}): Promise<void> {
  try {
    await disk().remove(path, recursive);
  } catch (error) {
    if (!force || !(error instanceof DiskError) || error.code !== 'ENOENT') throw error;
  }
}

export async function access(path: string): Promise<void> {
  await disk().stat(path);
}

interface FolderEntry {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

export async function readdir(folder: string): Promise<string[]>;
export async function readdir(folder: string, options: { withFileTypes: true }): Promise<FolderEntry[]>;
export async function readdir(folder: string, options?: { withFileTypes: true }): Promise<string[] | FolderEntry[]> {
  const entries = await disk().list(folder);
  if (!options) return entries.map(({ name }) => name);
  return entries.map(({ name, isFolder }) => ({ name, isFile: () => !isFolder, isDirectory: () => isFolder }));
}

export async function stat(path: string) {
  const { isFolder, size, modified } = await disk().stat(path);
  return { size, mtimeMs: modified, isDirectory: () => isFolder, isFile: () => !isFolder };
}

export const rename = (from: string, to: string): Promise<void> => disk().move(from, to);
export const link = (from: string, to: string): Promise<void> => disk().link(from, to);

/** Written data goes to the browser in pieces of this size, so that it does not have to stay in memory. */
const PIECE = 1024 * 1024;

/** A file that is read, or written from the beginning. */
export class FileHandle {
  readonly #path: string;
  /** Null while it is written, and for folders. */
  readonly #contents: Contents | null;
  readonly #isWritten: boolean;
  readonly #pieces: Blob[] = [];
  #fresh: Array<Uint8Array<ArrayBuffer>> = [];
  #freshSize = 0;
  #position = 0;

  constructor(path: string, contents: Contents | null, isWritten: boolean) {
    this.#path = path;
    this.#contents = contents;
    this.#isWritten = isWritten;
  }

  async stat() {
    return { size: this.#contents ? sizeOf(this.#contents) : 0 };
  }

  /** Without a position it goes on where the last one stopped. */
  async read(target: Uint8Array, offset = 0, length = target.length - offset, position: number | null = null): Promise<{ bytesRead: number; buffer: Uint8Array }> {
    const contents = this.#contents ?? new Uint8Array();
    const from = position ?? this.#position;
    const until = Math.min(sizeOf(contents), from + length);
    if (from >= until) return { bytesRead: 0, buffer: target };
    target.set(await toBytes(contents.slice(from, until)), offset);
    if (position === null) this.#position = until;
    return { bytesRead: until - from, buffer: target };
  }

  async write(data: Uint8Array): Promise<void> {
    // The caller may use its memory for something else afterwards.
    this.#fresh.push(data.slice() as Uint8Array<ArrayBuffer>);
    this.#freshSize += data.length;
    if (this.#freshSize >= PIECE) this.#hand();
  }

  async sync(): Promise<void> {}

  async close(): Promise<void> {
    if (!this.#isWritten) return;
    this.#hand();
    await disk().write(this.#path, new Blob(this.#pieces));
  }

  #hand(): void {
    this.#pieces.push(new Blob(this.#fresh));
    this.#fresh = [];
    this.#freshSize = 0;
  }
}

export async function open(path: string, flags = 'r'): Promise<FileHandle> {
  if (flags === 'w') return new FileHandle(path, null, true);
  const { isFolder } = await disk().stat(path);
  return new FileHandle(path, isFolder ? null : await disk().read(path), false);
}

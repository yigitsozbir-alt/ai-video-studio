import { Buffer } from 'buffer';
import { disk, DiskError, sizeOf, toBytes, type Contents } from '../disk/disk.ts';
import { GrowingFile } from '../disk/growing-file.ts';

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
  await disk().write(file, contentsOf(data), { isNew: flag === 'wx' });
}

export async function copyFile(from: string, to: string): Promise<void> {
  const { size } = await disk().stat(from);
  await disk().compose(to, [{ file: from, from: 0, until: size }]);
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

/** A file that is read, or written from the beginning. */
export class FileHandle {
  /** Null while it is written, and for folders. */
  readonly #contents: Contents | null;
  readonly #output: GrowingFile | null;
  #position = 0;

  constructor(contents: Contents | null, output: GrowingFile | null) {
    this.#contents = contents;
    this.#output = output;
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
    if (!this.#output) throw new DiskError('EBADF', 'a file that is only read');
    await this.#output.write(data);
  }

  async sync(): Promise<void> {}

  async close(): Promise<void> {
    await this.#output?.finish();
  }
}

export async function open(path: string, flags = 'r'): Promise<FileHandle> {
  if (flags === 'w') return new FileHandle(null, new GrowingFile(path));
  const { isFolder } = await disk().stat(path);
  return new FileHandle(isFolder ? null : await disk().read(path), null);
}

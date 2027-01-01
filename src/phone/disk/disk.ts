/**
 * The files of the app when it runs in a browser. The code that reads and
 * writes them is the same as on a server, see src/phone/node/fs.ts.
 */

/** Small files are bytes. Large ones are something that the browser does not have to keep in memory. */
export type Contents = Uint8Array<ArrayBuffer> | Blob;

/**
 * What can be stored. A blob will not do: it may have been cut out of another
 * one, and then Safari stores all of the other one, which only shows when the
 * page is opened again.
 */
export type Whole = Uint8Array<ArrayBuffer> | File;

/** Part of a file that is there. */
export interface Excerpt {
  file: string;
  from: number;
  until: number;
}

export interface Entry {
  isFolder: boolean;
  /** Bytes. 0 for folders. */
  size: number;
  /** Milliseconds since 1970. */
  modified: number;
}

export interface WriteOptions {
  /** There must not be a file yet. */
  isNew?: boolean;
  /** When there is no room it fails, instead of staying in memory for as long as the page is open. */
  mustLast?: boolean;
}

/** Every path begins with a slash. What goes wrong is thrown as a DiskError. */
export interface Disk {
  stat(path: string): Promise<Entry>;
  list(folder: string): Promise<Array<{ name: string; isFolder: boolean }>>;
  read(file: string): Promise<Contents>;
  /** The file is there completely or not at all. */
  write(file: string, contents: Whole, options?: WriteOptions): Promise<void>;
  /** Makes a file out of bytes and parts of other files, which are not copied. */
  compose(file: string, parts: Array<Uint8Array<ArrayBuffer> | Excerpt>): Promise<void>;
  /** With `isWhole` the folders around it are made as well, and it may exist already. */
  makeFolder(folder: string, isWhole?: boolean): Promise<void>;
  /** Replaces a file, or a folder with nothing in it. */
  move(from: string, to: string): Promise<void>;
  /** With `isWhole` a folder goes with everything in it. */
  remove(path: string, isWhole?: boolean): Promise<void>;
  /** The same file under another name. It takes no space. */
  link(from: string, to: string): Promise<void>;
}

/** Has the same codes as errors of Node.js. */
export class DiskError extends Error {
  readonly code: string;

  constructor(code: string, path: string) {
    super(`${code}: ${path}`);
    this.name = 'DiskError';
    this.code = code;
  }
}

let current: Disk | null = null;

export function mountDisk(disk: Disk): void {
  current = disk;
}

export function disk(): Disk {
  if (!current) throw new Error('There is no disk yet');
  return current;
}

export const toBlob = (contents: Contents): Blob => (contents instanceof Blob ? contents : new Blob([contents]));

export const toBytes = async (contents: Contents): Promise<Uint8Array<ArrayBuffer>> =>
  contents instanceof Blob ? new Uint8Array(await contents.arrayBuffer()) : contents;

export const sizeOf = (contents: Contents): number => (contents instanceof Blob ? contents.size : contents.byteLength);

/** Something in the middle of something longer. */
interface Range {
  from: number;
  until: number;
}

export const lengthOf = (piece: Uint8Array | Range): number => (piece instanceof Uint8Array ? piece.length : piece.until - piece.from);

/** What is between two places of something that is made of these pieces. */
export function cut<Other extends Range>(pieces: ReadonlyArray<Uint8Array<ArrayBuffer> | Other>, from: number, until: number): Array<Uint8Array<ArrayBuffer> | Other> {
  const found: Array<Uint8Array<ArrayBuffer> | Other> = [];
  let at = 0;
  for (const piece of pieces) {
    const length = lengthOf(piece);
    const [start, end] = [Math.max(0, from - at), Math.min(length, until - at)];
    at += length;
    if (start >= end) continue;
    found.push(piece instanceof Uint8Array ? piece.slice(start, end) : { ...piece, from: piece.from + start, until: piece.from + end });
  }
  return found;
}

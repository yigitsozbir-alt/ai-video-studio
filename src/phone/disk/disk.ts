/**
 * The files of the app when it runs in a browser. The code that reads and
 * writes them is the same as on a server, see src/phone/node/fs.ts.
 */

/** Small files are bytes. Large ones are something that the browser does not have to keep in memory. */
export type Contents = Uint8Array<ArrayBuffer> | Blob;

export interface Entry {
  isFolder: boolean;
  /** Bytes. 0 for folders. */
  size: number;
  /** Milliseconds since 1970. */
  modified: number;
}

/** Every path begins with a slash. What goes wrong is thrown as a DiskError. */
export interface Disk {
  stat(path: string): Promise<Entry>;
  list(folder: string): Promise<Array<{ name: string; isFolder: boolean }>>;
  read(file: string): Promise<Contents>;
  /** The file is there completely or not at all. With `isNew` there must not be one yet. */
  write(file: string, contents: Contents, isNew?: boolean): Promise<void>;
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

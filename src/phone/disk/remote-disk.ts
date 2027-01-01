import { DiskError, type Contents, type Disk, type Entry, type Excerpt, type Whole, type WriteOptions } from './disk.ts';

/** Lets a Web Worker use the files of its page. Large files are not copied on the way. */

type Method = keyof Disk;

export interface DiskRequest {
  type: 'disk';
  id: number;
  method: Method;
  parameters: unknown[];
}

export interface DiskAnswer {
  type: 'disk';
  id: number;
  value?: unknown;
  error?: { code: string | null; message: string };
}

/** Does what a worker asks for. */
export async function answer(disk: Disk, { id, method, parameters }: DiskRequest): Promise<DiskAnswer> {
  try {
    const work = disk[method] as (...parameters: unknown[]) => Promise<unknown>;
    return { type: 'disk', id, value: await work.apply(disk, parameters) };
  } catch (error) {
    const { code = null, message } = error as { code?: string | null; message: string };
    return { type: 'disk', id, error: { code: typeof code === 'string' ? code : null, message } };
  }
}

export class RemoteDisk implements Disk {
  readonly #send: (request: DiskRequest) => void;
  readonly #open = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  #last = 0;

  constructor(send: (request: DiskRequest) => void) {
    this.#send = send;
  }

  receive({ id, value, error }: DiskAnswer): void {
    const waiting = this.#open.get(id);
    this.#open.delete(id);
    if (!error) waiting?.resolve(value);
    else waiting?.reject(error.code === null ? new Error(error.message) : new DiskError(error.code, error.message.replace(`${error.code}: `, '')));
  }

  #ask<T>(method: Method, ...parameters: unknown[]): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#last += 1;
      this.#open.set(this.#last, { resolve: resolve as (value: unknown) => void, reject });
      this.#send({ type: 'disk', id: this.#last, method, parameters });
    });
  }

  stat = (path: string) => this.#ask<Entry>('stat', path);
  list = (folder: string) => this.#ask<Array<{ name: string; isFolder: boolean }>>('list', folder);
  read = (file: string) => this.#ask<Contents>('read', file);
  write = (file: string, contents: Whole, options?: WriteOptions) => this.#ask<void>('write', file, contents, options);
  compose = (file: string, parts: Array<Uint8Array<ArrayBuffer> | Excerpt>) => this.#ask<void>('compose', file, parts);
  makeFolder = (folder: string, isWhole?: boolean) => this.#ask<void>('makeFolder', folder, isWhole);
  move = (from: string, to: string) => this.#ask<void>('move', from, to);
  remove = (path: string, isWhole?: boolean) => this.#ask<void>('remove', path, isWhole);
  link = (from: string, to: string) => this.#ask<void>('link', from, to);
}

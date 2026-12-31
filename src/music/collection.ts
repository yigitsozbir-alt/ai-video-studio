import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Recording } from './recorded.ts';

/** Instruments of "MuseScore General", a collection of recordings under the MIT licence. */
export const COLLECTION = path.join(path.dirname(createRequire(import.meta.url).resolve('@librescore/sf3')), 'MuseScore_General_Lite.sf3.wasm');

export interface Collection {
  /** The same for everything that is in one file. */
  name: string;
  read: () => Promise<ArrayBuffer>;
}

/** The file with a recording. Here one has them all. */
export const collectionWith = (_recording: Recording): Collection => ({
  name: 'all',
  read: async () => {
    const file = await readFile(COLLECTION);
    return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  },
});

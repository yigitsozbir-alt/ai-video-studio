import { copyFile, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createId } from '../core/ids.ts';
import { hasErrorCode } from './errors.ts';

export const writeJson = (file: string, value: unknown): Promise<void> => writeInPlace(file, JSON.stringify(value));

/** Writes to a temporary file first, so a crash never leaves half a document. */
export function writeInPlace(file: string, data: string | Uint8Array, mode = 0o666): Promise<void> {
  return through(file, (temporary) => writeFile(temporary, data, { flag: 'wx', mode }));
}

/** The copy is there completely or not at all. */
export function copyInPlace(from: string, to: string): Promise<void> {
  return through(to, (temporary) => copyFile(from, temporary));
}

async function through(file: string, write: (temporary: string) => Promise<void>): Promise<void> {
  const temporary = `${file}.${createId(8)}.tmp`;
  try {
    await write(temporary);
    await putInPlace(temporary, file);
  } catch (error) {
    await remove(temporary);
    throw error;
  }
}

/**
 * Gives a finished file or folder the name that others look for. It is on the
 * disk by then. Otherwise a power cut could leave the name without the
 * contents, and nobody would notice that something is missing.
 */
export async function putInPlace(from: string, to: string): Promise<void> {
  await settle(from);
  await patiently(() => rename(from, to));
  await settleNames(path.dirname(to));
}

/** Deletes a file, or a folder with everything in it. There may be nothing. */
export const remove = (entry: string): Promise<void> => patiently(() => rm(entry, { recursive: true, force: true }));

/** Milliseconds. A virus scanner takes a while for a file of a gigabyte. */
const PATIENCE = 30_000;
/** How Windows says that somebody has the file open. Elsewhere the same codes mean something else. */
const IS_OPEN = process.platform === 'win32' ? ['EPERM', 'EACCES', 'EBUSY'] : [];
/** The last one: somebody has put something into the folder while it was being deleted. */
const IN_USE = [...IS_OPEN, 'ENOTEMPTY'];

/** Windows neither replaces nor deletes what somebody is reading. That is mostly over in a moment. */
async function patiently<T>(work: () => Promise<T>): Promise<T> {
  const end = Date.now() + PATIENCE;
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (!IN_USE.some((code) => hasErrorCode(error, code)) || Date.now() > end) throw error;
    }
    await sleep(20);
  }
}

/** Waits until the disk has a file, or a folder with everything in it. */
async function settle(entry: string): Promise<void> {
  if ((await stat(entry)).isDirectory()) {
    for (const name of await readdir(entry)) await settle(path.join(entry, name));
    await settleNames(entry);
  } else {
    // Windows does this only for files that may be written.
    await sync(entry, 'r+');
  }
}

/** The names in a folder are written to the disk apart from the files. */
async function settleNames(directory: string): Promise<void> {
  try {
    await sync(directory, 'r');
  } catch {
    // Windows and some network drives cannot do this. At worst the old name is back after a power cut.
  }
}

async function sync(entry: string, flags: string): Promise<void> {
  const handle = await open(entry, flags);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Null when the file does not exist. */
export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await patiently(() => readFile(file, 'utf8'))) as T;
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return null;
    throw error;
  }
}

/** Names of the entries in a folder, empty when it does not exist. */
export async function listDirectory(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return [];
    throw error;
  }
}

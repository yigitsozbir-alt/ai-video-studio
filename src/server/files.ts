import { open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { createId } from '../core/ids.ts';
import { hasErrorCode } from './errors.ts';

/** Writes to a temporary file first, so a crash never leaves half a document. */
export async function writeJson(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${createId(8)}.tmp`;
  try {
    const handle = await open(temporary, 'wx');
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Null when the file does not exist. */
export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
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

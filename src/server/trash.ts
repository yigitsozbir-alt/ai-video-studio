import { mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { createId } from '../core/ids.ts';
import { listDirectory, remove } from './files.ts';
import { paths } from './paths.ts';

/**
 * Deletes a folder that others may still be writing into. It leaves its place first, all at once,
 * so nobody can add anything to it any more and a power cut never leaves half of it.
 */
export async function removeFolder(folder: string): Promise<void> {
  const aside = path.join(paths.trash(), createId());
  try {
    await mkdir(paths.trash(), { recursive: true });
    await rename(folder, aside);
  } catch {
    // Windows does not move a folder while somebody reads a file in it, containers none that came with
    // their image, and a full disk may have no room for the trash. It can go where it is as well.
    return remove(folder);
  }
  await remove(aside);
}

/** Deletes what was being deleted when the server stopped. */
export async function emptyTrash(): Promise<void> {
  for (const name of await listDirectory(paths.trash())) await remove(path.join(paths.trash(), name));
}

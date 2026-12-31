import { createWriteStream } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { AssetKind } from '../core/asset.ts';
import { config } from '../server/config.ts';
import { hasErrorCode } from '../server/errors.ts';
import { listDirectory, readJson, remove, writeJson } from '../server/files.ts';
import { mediaKind } from '../server/google/drive.ts';
import { mapLimited } from '../server/parallel.ts';

/**
 * Fetches Drive files that everybody with the link may see. The app does that
 * with a key of its own for Google's API. In a chat there is none: Claude lists
 * the folder with the person's own connection to Drive, and the files come from
 * the address that a browser would use as well. Nothing in Drive is changed.
 */

export interface SharedFile {
  id: string;
  name: string;
  /** Bytes, where they are known. */
  size: number | null;
}

const AT_ONCE = 4;
const MOST_ATTEMPTS = 4;
/** Characters. Drive takes longer names than disks do. */
const LONGEST_NAME = 100;

/** For files without one in their name. What is in them is found out later. */
const ENDINGS: Record<AssetKind, string> = { video: '.mp4', audio: '.m4a', image: '.jpg' };

const text = z.string().min(1);
// Null and nothing are no sizes.
const bytes = z.preprocess((value) => (value === null || value === '' ? undefined : value), z.coerce.number().int().nonnegative().optional());
const fileSchema = z.object({
  id: z.string().regex(/^[\w-]+$/),
  ...{ title: text.optional(), name: text.optional(), mimeType: text.optional() },
  ...{ fileSize: bytes, size: bytes },
});
const listSchema = z.union([z.object({ files: z.array(fileSchema) }).transform(({ files }) => files), z.array(fileSchema)]);

/** What a file is, as far as its name says. */
export const kindOf = (name: string): AssetKind | null => mediaKind({ mimeType: 'application/octet-stream', name });

/** Reads a list as the Drive connector gives it, or a plain one with id, name and size. Folders and documents are left out. */
export function readList(json: string): SharedFile[] {
  return listSchema.parse(JSON.parse(json)).flatMap(({ id, title, name = title ?? id, mimeType = '', fileSize, size = fileSize }) => {
    // Folders, documents and shortcuts of Google hold no media, whatever they are called.
    if (mimeType.startsWith('application/vnd.google-apps.')) return [];
    const byName = kindOf(name);
    const kind = byName ?? mediaKind({ mimeType, name });
    return kind ? [{ id, name: byName ? name : `${name}${ENDINGS[kind]}`, size: size ?? null }] : [];
  });
}

/** Files with the same name get a number. What is there already is not fetched again. */
export async function fetchShared(
  files: readonly SharedFile[],
  folder: string,
  onDone: (file: SharedFile, problem: string | null) => void,
): Promise<void> {
  await mkdir(folder, { recursive: true });
  const there = new Set(await listDirectory(folder));
  // Other lists may hold other files with the same names, so it is written down which file has which.
  const note = path.join(folder, '.drive.json');
  const known: Record<string, string> = (await readJson<Record<string, string>>(note)) ?? {};
  const names = new Set([...there, ...Object.values(known)].map((name) => name.toLowerCase()));
  const targets = files.map(({ id, name }) => {
    if (known[id]) return path.join(folder, known[id]);
    const { name: full, ext } = path.parse(name.replace(/[\u0000-\u001f\\/:*?"<>|]/g, '-').normalize('NFC'));
    const base = full.slice(0, LONGEST_NAME);
    let free = `${base}${ext}`;
    for (let number = 2; names.has(free.toLowerCase()); number += 1) free = `${base} (${number})${ext}`;
    names.add(free.toLowerCase());
    known[id] = free;
    return path.join(folder, free);
  });
  await writeJson(note, known);
  await mapLimited(files, AT_ONCE, async (file, index) => {
    const target = targets[index]!;
    const isThere = there.has(path.basename(target)) && (file.size === null || (await sizeOf(target)) === file.size);
    onDone(file, isThere ? null : await fetchFile(file, target));
  });
}

/** Will not get better by trying again. */
class Final extends Error {}

/** The network of a cloud machine often allows some hosts only. */
function unreachable(error: unknown): never {
  const { cause } = error as { cause?: unknown };
  if (!hasErrorCode(cause, 'ENOTFOUND')) throw error;
  throw new Final(`This computer cannot reach ${new URL(config.googleDownloadUrl).host}. Its network has to allow that host first`);
}

/** Returns why it did not work. */
async function fetchFile(file: SharedFile, target: string): Promise<string | null> {
  const part = `${target}.part`;
  let most = await sizeOf(part);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await transfer(file, part);
      const size = await sizeOf(part);
      if (file.size !== null && size !== file.size) throw new Error(`Only ${size} of ${file.size} bytes arrived`);
      await rename(part, target);
      return null;
    } catch (error) {
      const now = await sizeOf(part);
      // As long as more arrives, it is worth going on.
      if (now > most) [attempt, most] = [0, now];
      if (attempt === MOST_ATTEMPTS || error instanceof Final) {
        if (now === 0 || error instanceof Final) await remove(part);
        const { message, cause } = error as Error;
        return cause instanceof Error ? `${message}: ${cause.message}` : message;
      }
      await sleep(config.googleRetryDelay * 2 ** attempt);
    }
  }
}

/** Goes on where an earlier try stopped. */
async function transfer({ id, size }: SharedFile, part: string): Promise<void> {
  let there = await sizeOf(part);
  if (there > 0 && there === size) return;
  if (size !== null && there > size) {
    await remove(part);
    there = 0;
  }
  const address = new URL('/download', config.googleDownloadUrl);
  address.search = new URLSearchParams({ id, export: 'download', confirm: 't' }).toString();
  const response = await fetch(address, there > 0 ? { headers: { range: `bytes=${there}-` } } : {}).catch(unreachable);
  const isPage = response.headers.get('content-type')?.startsWith('text/html');
  if (response.status === 404) throw new Final('Drive has no such file, or it is not shared with everybody who has the link');
  if (response.status === 401 || response.status === 403) throw new Final('Drive does not give this file to everybody who has the link');
  // What is there is no beginning of this file.
  if (response.status === 416) await remove(part);
  if (response.ok && isPage) throw new Final('Drive answered with a page instead of the file. It is not shared with everybody who has the link, or it was fetched too often today');
  if (!response.ok || !response.body) throw new Error(`Drive answered with status ${response.status}`);
  const flags = response.status === 206 ? 'a' : 'w';
  await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(part, { flags }));
}

const sizeOf = (file: string): Promise<number> =>
  stat(file).then(
    ({ size }) => size,
    () => 0,
  );

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rm, statfs, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DriveReference } from '../../core/drive.ts';
import { hasErrorCode, HttpError } from '../errors.ts';
import { putInPlace } from '../files.ts';
import { backoff, driveGet, unreachable, type DriveCredential } from './api.ts';
import { getFile, importProblem, type DriveFile } from './drive.ts';

/**
 * Copies a Drive file to disk. It is requested in parts and every part is
 * streamed, so the size of a file never matters for memory. What is on disk is
 * the only record of progress: after a lost connection or a server restart the
 * transfer continues from the last byte.
 */

const PART_BYTES = 64 * 1024 * 1024;
const IDLE_MS = 45_000;
const MAX_FAILURES = 6;

interface TransferOptions {
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

export async function transferDriveFile(
  credential: DriveCredential,
  reference: DriveReference,
  target: string,
  { signal, onProgress }: TransferOptions,
): Promise<{ size: number }> {
  const partial = `${target}.part`;
  // A file that was replaced in Drive meanwhile does not match its checksum and is fetched once more.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const file = await getFile(credential, reference, signal);
    const problem = file.size === undefined ? 'İndirilebilir bir dosya değil' : importProblem(file);
    if (problem !== null) throw new HttpError(422, 'drive_file_unusable', `Drive’dan alınamadı: ${problem.toLocaleLowerCase('tr')}.`);
    const size = Number(file.size);
    await receive(credential, file, size, partial, { signal, onProgress });
    if (await matchesChecksum(partial, file, signal)) {
      await putInPlace(partial, target);
      return { size };
    }
    await rm(partial, { force: true });
  }
  throw new HttpError(409, 'drive_file_changed', 'Dosya aktarılırken değişti. Yeniden deneyin.');
}

async function receive(
  credential: DriveCredential,
  file: DriveFile,
  size: number,
  partial: string,
  { signal, onProgress }: TransferOptions,
): Promise<void> {
  const handle = await open(partial, 'a+');
  try {
    let position = (await handle.stat()).size;
    if (position > size) {
      await handle.truncate(0);
      position = 0;
    }
    await requireSpace(path.dirname(partial), size - position + size);
    let failures = 0;
    while (position < size) {
      const before = position;
      try {
        for await (const chunk of readPart(credential, file, position, size, signal)) {
          await append(handle, chunk);
          position += chunk.byteLength;
          onProgress(position / size);
        }
      } catch (error) {
        if (signal.aborted || error instanceof HttpError) throw error;
        // The connection broke. Going on from here loses nothing.
        failures = position > before ? 1 : failures + 1;
        if (failures >= MAX_FAILURES) throw unreachable();
        await backoff(failures - 1, signal);
      }
    }
  } finally {
    await handle.close();
  }
}

async function append(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  try {
    await handle.appendFile(chunk);
  } catch (error) {
    if (hasErrorCode(error, 'ENOSPC')) throw diskFull();
    throw new HttpError(500, 'write_failed', 'Dosya sunucuya yazılamadı.', { detail: String(error) });
  }
}

/** Streams up to one part, starting at `start`. */
async function* readPart(
  credential: DriveCredential,
  file: DriveFile,
  start: number,
  size: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const idle = new AbortController();
  const timer = setTimeout(() => idle.abort(new Error('no data from Google')), IDLE_MS);
  try {
    const end = Math.min(start + PART_BYTES, size) - 1;
    const response = await driveGet(credential, `files/${file.id}`, {
      query: { alt: 'media', supportsAllDrives: 'true' },
      headers: { Range: `bytes=${start}-${end}` },
      resourceKeys: [{ id: file.id, resourceKey: file.resourceKey ?? null }],
      signal: AbortSignal.any([signal, idle.signal]),
    });
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
    const isWhole = response.status === 200 && start === 0;
    if (!isWhole && Number(range?.[1] ?? -1) !== start) {
      await response.body?.cancel();
      throw new HttpError(502, 'drive_bad_range', 'Google Drive beklenmeyen bir yanıt verdi. Yeniden deneyin.');
    }
    let left = isWhole ? size : end + 1 - start;
    for await (const chunk of response.body ?? []) {
      timer.refresh();
      // Never more than was asked for, whatever the server sends.
      const wanted = chunk.byteLength > left ? chunk.subarray(0, left) : chunk;
      left -= wanted.byteLength;
      if (wanted.byteLength > 0) yield wanted;
      if (left === 0) return;
    }
    throw new Error('the connection closed early');
  } finally {
    clearTimeout(timer);
  }
}

async function matchesChecksum(partial: string, file: DriveFile, signal: AbortSignal): Promise<boolean> {
  const [algorithm, expected] = file.sha256Checksum
    ? ['sha256', file.sha256Checksum]
    : ['md5', file.md5Checksum];
  // Drive has no checksum for a few files. Their length has been checked already.
  if (!algorithm || !expected) return true;
  const hash = createHash(algorithm);
  await pipeline(createReadStream(partial), hash, { signal });
  return hash.digest('hex') === expected.toLowerCase();
}

const diskFull = () => new HttpError(507, 'disk_full', 'Sunucuda bu dosya için yeterli yer yok.');

/** Room for the file itself and for the copies made from it. */
export async function requireSpace(directory: string, bytes: number): Promise<void> {
  const disk = await statfs(directory);
  if (disk.bavail * disk.bsize < bytes) throw diskFull();
}

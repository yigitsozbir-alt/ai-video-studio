import { mkdir, open, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import type { Asset } from '../core/asset.ts';
import { createId } from '../core/ids.ts';
import { formatBytes } from '../core/size.ts';
import { addAsset } from './assets.ts';
import { config } from './config.ts';
import { hasErrorCode, HttpError } from './errors.ts';
import { listDirectory, readJson, writeJson } from './files.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';
import { getProject } from './projects.ts';

/**
 * Resumable uploads. The file arrives in chunks and the number of bytes on disk
 * is the only record of progress, so after a dropped connection the browser
 * asks for the offset and continues from there, even within a chunk.
 */

interface StoredUpload {
  id: string;
  projectId: string;
  name: string;
  size: number;
  /** By the clock of the browser. Files that were chosen together keep their order, whichever arrives first. */
  chosenAt: number;
  /** Set once the file is complete, so a lost final response can be repeated. */
  asset: Asset | null;
}

export interface UploadState {
  id: string;
  offset: number;
  asset: Asset | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const recordFile = (uploadId: string) => path.join(paths.upload(uploadId), 'upload.json');
const dataFile = (uploadId: string) => path.join(paths.upload(uploadId), 'data');

function cleanName(name: string): string {
  const cleaned = path.basename(name.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned.slice(0, 200) || 'Adsız dosya';
}

export async function createUpload(request: { projectId: string; name: string; size: number; chosenAt?: number }): Promise<UploadState> {
  await getProject(request.projectId);
  if (request.size === 0) throw new HttpError(400, 'empty_file', 'Dosya boş.');
  if (request.size > config.maxUploadBytes) {
    const limit = formatBytes(config.maxUploadBytes);
    throw new HttpError(413, 'file_too_large', `Dosya çok büyük. En fazla ${limit} yüklenebilir.`);
  }
  await mkdir(paths.uploads(), { recursive: true });
  await removeStaleUploads();
  // The prepared copies need room as well.
  const disk = await statfs(paths.uploads());
  if (disk.bavail * disk.bsize < request.size * 2) {
    throw new HttpError(507, 'disk_full', 'Sunucuda bu dosya için yeterli yer yok.');
  }
  const now = Date.now();
  const isKnown = request.chosenAt !== undefined && Math.abs(now - request.chosenAt) < DAY_MS;
  const upload: StoredUpload = {
    id: createId(),
    projectId: request.projectId,
    name: cleanName(request.name),
    size: request.size,
    // A clock that is wrong by more than a day says nothing.
    chosenAt: isKnown ? request.chosenAt! : now,
    asset: null,
  };
  await mkdir(paths.upload(upload.id));
  await writeJson(recordFile(upload.id), upload);
  return { id: upload.id, offset: 0, asset: null };
}

async function readUpload(uploadId: string): Promise<StoredUpload> {
  const upload = await readJson<StoredUpload>(recordFile(uploadId));
  if (!upload) throw new HttpError(404, 'upload_not_found', 'Yükleme bulunamadı. Dosyayı yeniden seçin.');
  return upload;
}

async function receivedBytes(uploadId: string): Promise<number> {
  try {
    return (await stat(dataFile(uploadId))).size;
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return 0;
    throw error;
  }
}

export async function getUpload(uploadId: string): Promise<UploadState> {
  const upload = await readUpload(uploadId);
  return { id: uploadId, offset: upload.asset ? upload.size : await receivedBytes(uploadId), asset: upload.asset };
}

/** Appends a chunk that starts at `offset`. The last chunk turns the upload into an asset. */
export function appendToUpload(
  uploadId: string,
  offset: number,
  body: AsyncIterable<Uint8Array> | null,
): Promise<UploadState> {
  return withLock(`upload:${uploadId}`, async () => {
    const upload = await readUpload(uploadId);
    if (upload.asset) return { id: uploadId, offset: upload.size, asset: upload.asset };

    let position = await receivedBytes(uploadId);
    if (position !== offset) {
      throw new HttpError(409, 'offset_mismatch', 'Yükleme kaldığı yerden sürdürülecek.', { offset: position });
    }
    const handle = await open(dataFile(uploadId), 'a');
    try {
      for await (const chunk of body ?? []) {
        if (position + chunk.byteLength > upload.size) {
          throw new HttpError(400, 'too_many_bytes', 'Dosya yükleme sırasında değişti. Yeniden seçin.');
        }
        await handle.appendFile(chunk);
        position += chunk.byteLength;
      }
    } finally {
      await handle.close();
    }
    if (position < upload.size) return { id: uploadId, offset: position, asset: null };

    const { projectId, name, size, chosenAt } = upload;
    const asset = await addAsset(projectId, { file: dataFile(uploadId), name, size, time: chosenAt });
    await writeJson(recordFile(uploadId), { ...upload, asset });
    return { id: uploadId, offset: position, asset };
  });
}

export function cancelUpload(uploadId: string): Promise<void> {
  return withLock(`upload:${uploadId}`, async () => {
    await rm(paths.upload(uploadId), { recursive: true, force: true });
  });
}

/** 0 when there is nothing. */
const changedAt = (entry: string): Promise<number> =>
  stat(entry).then(
    ({ mtimeMs }) => mtimeMs,
    () => 0,
  );

/** Removes what nobody has sent anything to for a day. */
async function removeStaleUploads(): Promise<void> {
  const oldest = Date.now() - DAY_MS;
  for (const id of await listDirectory(paths.uploads())) {
    try {
      // The folder itself does not change while a file in it grows.
      const lastWrites = await Promise.all([paths.upload(id), dataFile(id)].map(changedAt));
      if (Math.max(...lastWrites) < oldest) await cancelUpload(id);
    } catch {
      // Not an upload folder.
    }
  }
}

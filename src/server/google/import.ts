import type { Asset } from '../../core/asset.ts';
import type { ImportItem, ImportResult } from '../../core/drive.ts';
import { listStoredAssets } from '../asset-store.ts';
import { addDriveAsset } from '../assets.ts';
import { HttpError } from '../errors.ts';
import { withLock } from '../lock.ts';
import { mapLimited } from '../parallel.ts';
import { paths } from '../paths.ts';
import { getProject } from '../projects.ts';
import { accountCredential } from './account.ts';
import { linkCredential, type DriveCredential } from './api.ts';
import { getFile, importProblem, isFolder, MAX_FILES, mediaKind, readFolder, type DriveFile } from './drive.ts';
import { requireSpace } from './download.ts';

interface Found {
  file: DriveFile;
  /** Stored account that can read the file. Null when the API key is enough. */
  session: string | null;
}

/**
 * Starts bringing files and whole folders into a project. Names, sizes and
 * permissions are read from Drive again, not taken from the browser.
 */
export async function importFromDrive(
  projectId: string,
  items: ImportItem[],
  session: string | null,
): Promise<ImportResult> {
  await getProject(projectId);
  const result: ImportResult = { assets: [], skipped: [], isTruncated: false };
  const found: Found[] = [];
  const errors: HttpError[] = [];
  const answers = await mapLimited(items, 6, async (item) => {
    try {
      return await expand(item, session);
    } catch (error) {
      if (error instanceof HttpError) return error;
      throw error;
    }
  });
  for (const [index, answer] of answers.entries()) {
    if (answer instanceof HttpError) {
      errors.push(answer);
      result.skipped.push({ id: items[index]!.id, name: null, reason: answer.message });
      continue;
    }
    if (answer.isTruncated) result.isTruncated = true;
    if (answer.files.length === 0) {
      result.skipped.push({ id: items[index]!.id, name: answer.name, reason: 'Klasörde kullanılabilecek dosya yok' });
    }
    found.push(...answer.files);
  }
  if (errors.length === items.length) throw errors[0]!;

  // The lock keeps two quick clicks from adding the same files twice.
  return withLock(`import:${projectId}`, async () => {
    const existing = await listStoredAssets(projectId);
    const known = new Set(existing.filter(({ status }) => status !== 'failed').map(({ origin }) => origin?.id));
    const seen = new Set<string>();
    const accepted: Found[] = [];
    for (const entry of found) {
      // Somebody chose a folder and also a file in it.
      if (seen.has(entry.file.id)) continue;
      seen.add(entry.file.id);
      const reason = known.has(entry.file.id) ? 'Projede zaten var' : refusal(entry.file);
      if (reason !== null) {
        result.skipped.push({ id: entry.file.id, name: entry.file.name, reason });
        continue;
      }
      if (accepted.length === MAX_FILES) {
        result.isTruncated = true;
        break;
      }
      accepted.push(entry);
    }
    // The originals stay, next to lighter copies for the preview.
    const bytes = accepted.reduce((sum, { file }) => sum + Number(file.size), 0);
    if (bytes > 0) await requireSpace(paths.project(projectId), bytes * 1.5);

    const start = Date.now();
    const assets: Asset[] = [];
    for (const [index, { file, session: reader }] of accepted.entries()) {
      const origin = { id: file.id, resourceKey: file.resourceKey ?? null, session: reader };
      const description = { name: file.name, kind: mediaKind(file)!, size: Number(file.size), origin };
      assets.push(await addDriveAsset(projectId, description, start + index));
    }
    return { ...result, assets };
  });
}

function refusal(file: DriveFile): string | null {
  if (mediaKind(file) === null) return 'Video, ses veya fotoğraf değil';
  return importProblem(file) ?? (file.size === undefined ? 'Google bu dosyayı şu anda vermiyor' : null);
}

/** The files behind one chosen item: itself, or everything in the folder. */
async function expand(
  item: ImportItem,
  session: string | null,
): Promise<{ name: string; files: Found[]; isTruncated: boolean }> {
  const credential = credentialFor(item, session);
  const reader = item.access === 'account' ? session : null;
  const root = await getFile(credential, item);
  if (!isFolder(root)) return { name: root.name, files: [{ file: root, session: reader }], isTruncated: false };
  const { files, isTruncated } = await readFolder(credential, root);
  const resolved = await mapLimited(files, 6, async ({ file }) => {
    // A shortcut has neither a size nor a checksum of its own.
    const target = file.shortcutDetails?.targetId;
    if (!target) return { file, session: reader };
    const resourceKey = file.shortcutDetails?.targetResourceKey ?? null;
    return { file: { ...(await getFile(credential, { id: target, resourceKey })), name: file.name }, session: reader };
  });
  return { name: root.name, files: resolved, isTruncated };
}

function credentialFor({ access }: ImportItem, session: string | null): DriveCredential {
  if (access === 'account') {
    if (session === null) {
      throw new HttpError(401, 'google_reconnect', 'Google hesabı bağlı değil. Hesabı yeniden bağlayın.', { detail: null });
    }
    return accountCredential(session);
  }
  const credential = linkCredential();
  if (!credential) {
    throw new HttpError(501, 'google_not_configured', 'Sunucuda GOOGLE_API_KEY tanımlı değil.', { detail: null });
  }
  return credential;
}

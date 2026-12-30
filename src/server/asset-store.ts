import path from 'node:path';
import type { Transcriber } from '../core/analysis.ts';
import type { AssetKind, AssetStatus, MadeSound } from '../core/asset.ts';
import type { DriveReference } from '../core/drive.ts';
import type { SpeechRange } from '../core/sound.ts';
import { HttpError } from './errors.ts';
import { listDirectory, readJson, writeJson } from './files.ts';
import type { PreparedMedia } from './ingest.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';

/** Records of the media of a project, next to the files themselves. */

export interface StoredAsset {
  id: string;
  name: string;
  /** Guessed from the file name until the file has been read. */
  kind: AssetKind;
  status: AssetStatus;
  error: string | null;
  size: number;
  createdAt: string;
  prepared: PreparedMedia | null;
  /** Set for sounds that the AI made for a film. Everything about them is known, so they are never analysed. */
  made?: MadeSound;
  /** Where the file comes from when it was not uploaded. */
  origin?: DriveOrigin;
  /** Set once the picture and the sound were measured. */
  measured?: AnalysisRecord;
  /** Set once the sound was listened to with a speech model. */
  heard?: AnalysisRecord & { model: Transcriber };
  /** When somebody speaks. */
  speech?: SpeechRange[];
}

export interface AnalysisRecord {
  version: number;
  /** Why there is no result. */
  problem: string | null;
}

export interface DriveOrigin extends DriveReference {
  /** Stored account that reads the file. Null when it is shared with everyone. */
  session: string | null;
}

export const assetFile = (projectId: string, assetId: string) => path.join(paths.asset(projectId, assetId), 'asset.json');

export async function readAsset(projectId: string, assetId: string): Promise<StoredAsset> {
  const asset = await readJson<StoredAsset>(assetFile(projectId, assetId));
  if (!asset) throw new HttpError(404, 'asset_not_found', 'Medya bulunamadı. Silinmiş olabilir.');
  return asset;
}

/** The oldest first. */
export async function listStoredAssets(projectId: string): Promise<StoredAsset[]> {
  const ids = await listDirectory(paths.media(projectId));
  const assets = await Promise.all(ids.map((id) => readJson<StoredAsset>(assetFile(projectId, id))));
  return assets.filter((asset) => asset !== null).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Changes a record. Does nothing when the asset has been deleted meanwhile. */
export async function updateAsset(projectId: string, assetId: string, change: Partial<StoredAsset>): Promise<void> {
  const file = assetFile(projectId, assetId);
  await withLock(file, async () => {
    const asset = await readJson<StoredAsset>(file);
    if (asset) await writeJson(file, { ...asset, ...change });
  });
}

import path from 'node:path';
import type { Transcriber } from '../core/analysis.ts';
import type { AssetKind, AssetStatus, MadeSound, QuarterTurns } from '../core/asset.ts';
import type { DriveReference } from '../core/drive.ts';
import type { SpeechRange } from '../core/sound.ts';
import { HttpError } from './errors.ts';
import { listDirectory, readJson, writeJson } from './files.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';
import type { PreparedMedia } from './prepared.ts';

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
  /** What was made of the file, and the folder with it. Older projects have that next to the file itself. */
  prepared: (PreparedMedia & { folder?: string }) | null;
  /** Times its preparation was started since it last came to an end. */
  attempts?: number;
  /** Set for sounds that the AI made for a film. Everything about them is known, so they are never analysed. */
  made?: MadeSound;
  /** Where the file comes from when it was not uploaded. */
  origin?: DriveOrigin;
  /** How the picture is to be turned. The files that are there may still be turned otherwise. */
  turn?: QuarterTurns;
  /** Set once the AI looked which way is up, or somebody turned it. */
  isOriented?: boolean;
  /** Set once the picture and the sound were measured. `turn` is how the picture was turned then. */
  measured?: AnalysisRecord & { turn?: QuarterTurns };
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

/** Where a file of an asset is. `original` is what somebody added, everything else was made of it. */
export function mediaFile(projectId: string, { id, prepared }: StoredAsset, name: string): string {
  return path.join(paths.asset(projectId, id), name === 'original' ? '' : (prepared?.folder ?? ''), name);
}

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

/** Changes a record and returns it. Null when the asset has been deleted meanwhile. */
export async function updateAsset(projectId: string, assetId: string, change: Partial<StoredAsset>): Promise<StoredAsset | null> {
  const file = assetFile(projectId, assetId);
  return withLock(file, async () => {
    const asset = await readJson<StoredAsset>(file);
    if (!asset) return null;
    const next = { ...asset, ...change };
    await writeJson(file, next);
    return next;
  });
}

import path from 'node:path';
import type { Analysis, Listening } from '../core/analysis.ts';
import type { AssetKind, MadeSound, MediaInfo, QuarterTurns } from '../core/asset.ts';
import { mediaFile, type StoredAsset } from '../server/asset-store.ts';
import { readJson } from '../server/files.ts';
import { paths } from '../server/paths.ts';
import type { FootageFile } from './frames.ts';
import type { Observation } from './observe.ts';
import type { Source } from './source.ts';

/** Footage with everything that is known about it, and the files to look at. */
export interface Footage extends Source {
  /** Where everything is written down that is known about it. */
  directory: string;
  /** Null for sound. */
  file: FootageFile | null;
  recordedAt: string | null;
  /** How its picture was turned. */
  turn: QuarterTurns;
  /** Null until somebody watched it. */
  observation: Observation | null;
}

/** What has to be known about an asset to load it, in a form that can be sent to another process. */
export interface FootageRecord {
  id: string;
  label: string;
  name: string;
  kind: AssetKind;
  media: MediaInfo;
  directory: string;
  /** The light copy that was made for the preview. */
  picture: string | null;
  recordedAt: string | null;
  turn: QuarterTurns;
}

export function toRecord(projectId: string, asset: StoredAsset, label: string): FootageRecord {
  const { id, name, kind, prepared } = asset;
  const { media, picture, recordedAt = null, turn = 0 } = prepared!;
  return {
    ...{ id, label, name, kind, media, recordedAt, turn },
    directory: paths.asset(projectId, id),
    picture: picture && mediaFile(projectId, asset, picture),
  };
}

/** Where to look at it. Null for sound. */
export function fileOf({ kind, media, picture }: FootageRecord): FootageFile | null {
  if (kind === 'audio' || !picture) return null;
  const { width, height, duration } = media;
  return { kind, file: picture, duration, width, height };
}

export async function loadFootage(record: FootageRecord): Promise<Footage> {
  const { id, label, name, kind, media, directory, recordedAt, turn } = record;
  const [analysis, listening, notes] = await Promise.all([
    readJson<Analysis>(path.join(directory, 'analysis.json')),
    readJson<Listening>(path.join(directory, 'listening.json')),
    readJson<Observation>(path.join(directory, 'observation.json')),
  ]);
  // What was seen before somebody turned the picture is worth nothing any more.
  const observation = notes && (notes.turn ?? 0) === turn ? notes : null;
  return { label, assetId: id, name, kind, media, analysis, listening, directory, file: fileOf(record), recordedAt, turn, observation };
}

const LETTERS: Record<AssetKind | MadeSound, string> = { video: 'V', image: 'P', audio: 'S', music: 'M', effect: 'E' };

/** V1, V2, P1, S1 … in the order the files were added, and M1 for composed music. Names that were given before stay. */
export function labelAll(
  assets: ReadonlyArray<{ id: string; kind: AssetKind; made?: MadeSound }>,
  known: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const labels: Record<string, string> = {};
  const counts: Record<string, number> = {};
  for (const label of Object.values(known)) {
    const letter = label[0]!;
    counts[letter] = Math.max(counts[letter] ?? 0, Number(label.slice(1)));
  }
  for (const { id, kind, made } of assets) {
    const letter = LETTERS[made ?? kind];
    labels[id] = known[id] ?? `${letter}${(counts[letter] = (counts[letter] ?? 0) + 1)}`;
  }
  return labels;
}

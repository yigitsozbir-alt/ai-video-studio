import type { Analysis, Listening, SpokenLine, SpokenWord } from '../core/analysis.ts';
import type { AssetKind, MediaInfo } from '../core/asset.ts';

/** Footage as the director knows it. */
export interface Source {
  /** V3 for a video, P1 for a photo, S1 for a sound file, M1 for composed music, or the name of a sound effect. */
  label: string;
  assetId: string;
  name: string;
  kind: AssetKind;
  media: MediaInfo;
  analysis: Analysis | null;
  listening: Listening | null;
  /** Second at which a sound effect happens. That moment is placed, and what leads up to it comes before. */
  hit?: number;
}

export type SourceMap = ReadonlyMap<string, Source>;

/** Below this the recognisers disagree so much that neither words nor times can be relied on. */
export const SURE = 0.5;

export const isSure = (line: SpokenLine): boolean => line.certainty >= SURE;

const words = new WeakMap<Listening, SpokenWord[]>();

/** Everything that was surely said, word by word. */
export function wordsOf({ listening }: Pick<Source, 'listening'>): readonly SpokenWord[] {
  if (!listening) return [];
  let found = words.get(listening);
  if (!found) {
    found = listening.lines
      .filter(isSure)
      .flatMap((line) => line.words)
      .toSorted((a, b) => a.start - b.start);
    words.set(listening, found);
  }
  return found;
}

export const hasPicture = ({ kind }: Pick<Source, 'kind'>): boolean => kind !== 'audio';
export const hasSound = ({ media }: Pick<Source, 'media'>): boolean => media.hasAudio;

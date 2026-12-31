import type { SpeechRange } from './sound.ts';

export type AssetKind = 'video' | 'audio' | 'image';
/** `importing`: the file is still on its way from Google Drive. */
export type AssetStatus = 'importing' | 'processing' | 'ready' | 'failed';

export const isPending = (asset: { status: AssetStatus }): boolean =>
  asset.status === 'importing' || asset.status === 'processing';

/** Sounds that the AI made for a film. Everything else is footage. */
export type MadeSound = 'music' | 'effect';

/** Quarter turns clockwise. */
export type QuarterTurns = 0 | 1 | 2 | 3;

export const addTurns = (a: number, b: number): QuarterTurns => ((((a + b) % 4) + 4) % 4) as QuarterTurns;

/** What the timeline needs to know about a source. */
export interface MediaInfo {
  kind: AssetKind;
  /** Seconds. 0 for images. */
  duration: number;
  hasAudio: boolean;
  /** Display size after rotation. 0 for audio. */
  width: number;
  height: number;
  /** 0 when there is no video. */
  fps: number;
  /** An image with see-through parts, such as a logo. */
  isTransparent?: boolean;
}

/** Thumbnails of a source laid out on one sheet, in reading order. */
export interface ThumbnailStrip {
  url: string;
  count: number;
  columns: number;
  width: number;
  height: number;
}

export interface Waveform {
  url: string;
  /** One unsigned byte per peak. */
  peaksPerSecond: number;
}

/** An uploaded file as the browser sees it. */
export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  status: AssetStatus;
  /** 0 to 1 while importing or processing. */
  progress: number;
  error: string | null;
  size: number;
  createdAt: string;
  /** Null for footage. */
  made: MadeSound | null;
  /** How its picture is turned, compared to how it was recorded. */
  turn: QuarterTurns;
  /** How much of that the files do not show yet. They are made anew then. */
  missingTurn: QuarterTurns;
  media: MediaInfo | null;
  /** Light picture source for the preview: an MP4 without sound, or an image. */
  pictureUrl: string | null;
  audioUrl: string | null;
  coverUrl: string | null;
  strip: ThumbnailStrip | null;
  waveform: Waveform | null;
  /** When somebody speaks, in seconds. Null until the sound was analysed. */
  speech: SpeechRange[] | null;
}

export type MediaMap = Readonly<Record<string, MediaInfo | undefined>>;

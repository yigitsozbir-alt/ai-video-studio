export type AssetKind = 'video' | 'audio' | 'image';
export type AssetStatus = 'processing' | 'ready' | 'failed';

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
  /** 0 to 1 while processing. */
  progress: number;
  error: string | null;
  size: number;
  createdAt: string;
  media: MediaInfo | null;
  /** Light picture source for the preview: an MP4 without sound, or an image. */
  pictureUrl: string | null;
  audioUrl: string | null;
  coverUrl: string | null;
  strip: ThumbnailStrip | null;
  waveform: Waveform | null;
}

export type MediaMap = Readonly<Record<string, MediaInfo | undefined>>;

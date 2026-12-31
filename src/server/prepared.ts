import type { MediaInfo, QuarterTurns, ThumbnailStrip } from '../core/asset.ts';
import { clamp } from '../core/time.ts';
import { HttpError } from './errors.ts';

/** What is made of a file, whoever makes it: FFmpeg on a server, or the browser of a phone. */

export interface PreparedMedia {
  media: MediaInfo;
  picture: 'preview.mp4' | 'preview.webp' | null;
  renderPicture: 'original' | 'render.mp4' | 'render.webp' | null;
  hasAudioFile: boolean;
  strip: Omit<ThumbnailStrip, 'url'> | null;
  peaksPerSecond: number | null;
  /** When the camera recorded it, as 2026-07-12T14:03:20. */
  recordedAt?: string | null;
  /** How the picture was turned. Missing when it is as it was recorded. */
  turn?: QuarterTurns;
}

export interface PrepareOptions {
  /** Added to how the camera says that it was held. */
  turn?: QuarterTurns;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

/** Longest side of a photo in the export, in the editor, and of the picture in lists. */
export const PHOTO_LONG_SIDE = 3840;
export const PREVIEW_LONG_SIDE = 1600;
export const COVER_LONG_SIDE = 640;
/** Shines through where a picture is transparent. */
export const BACKGROUND = '#1c1c1f';
export const STRIP_COLUMNS = 10;
export const PEAKS_PER_SECOND = 100;
const STRIP_HEIGHT = 90;
const MAX_STRIP_CELLS = 120;
const MAX_FPS = 60;

export const unreadable = () =>
  new HttpError(422, 'unreadable_media', 'Bu dosya açılamadı. Dosya bozuk olabilir veya biçimi desteklenmiyor.');

interface Size {
  width: number;
  height: number;
}

/** A quarter turn swaps the sides. */
export const turned = ({ width, height }: Size, turn: QuarterTurns): Size =>
  turn % 2 === 1 ? { width: height, height: width } : { width, height };

/** One second in, because many videos open on black. Short ones show their first picture. */
export const coverSecond = (duration: number): number => (duration > 2 ? 1 : 0);

export const stripCell = (width: number, height: number): Size => ({
  width: clamp(Math.round((STRIP_HEIGHT * width) / height), 24, 320),
  height: STRIP_HEIGHT,
});

export const stripCells = (duration: number): number => clamp(Math.round(duration), 1, MAX_STRIP_CELLS);

/** The constant frame rate that suits a video, including those of phones with a varying one. `base` is 0 when there is none. */
export function constantFrameRate({ average, base }: { average: number; base: number }): number {
  if (base >= 1 && base <= MAX_FPS) return base;
  if (average === 0) return 30;
  return [24, 25, 30, 50, 60].find((rate) => average <= rate * 1.02) ?? MAX_FPS;
}

/** Clocks that were never set say 1904, 1970 or 2000. */
export function plausibleDate(text: string | undefined): string | null {
  const [, day, time] = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)/.exec(text ?? '') ?? [];
  if (!day || !time || day < '2000-01-02' || Number.isNaN(Date.parse(`${day}T${time}Z`))) return null;
  return `${day}T${time}`;
}

/** Cameras write several dates into a photo. The first one is when it was taken. */
export function earliestDate(text: string): string | null {
  const dates = text.match(/\d{4}:\d\d:\d\d \d\d:\d\d:\d\d/g) ?? [];
  return dates.map((date) => plausibleDate(date.replace(':', '-').replace(':', '-'))).filter((date) => date !== null).toSorted()[0] ?? null;
}

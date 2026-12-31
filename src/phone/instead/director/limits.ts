import type * as server from '../../../director/limits.ts';

/**
 * Claude’s app shows a page’s pictures as they are only when they have at most
 * 1568 pixels on the long side and 1568 patches of 28 by 28, and four of them at
 * a time. So the sheets are as full as they can be without being made smaller.
 */

export type { SheetFormat, SheetSize, Shape } from '../../../director/limits.ts';

export const FORMATS: typeof server.FORMATS = {
  small: {
    wide: { cell: { width: 320, height: 180 }, columns: 4, rows: 4 },
    square: { cell: { width: 220, height: 276 }, columns: 5, rows: 3 },
    tall: { cell: { width: 180, height: 320 }, columns: 8, rows: 2 },
  },
  story: {
    wide: { cell: { width: 426, height: 240 }, columns: 3, rows: 3 },
    square: { cell: { width: 280, height: 350 }, columns: 5, rows: 2 },
    tall: { cell: { width: 240, height: 426 }, columns: 5, rows: 2 },
  },
  large: {
    wide: { cell: { width: 640, height: 360 }, columns: 2, rows: 2 },
    square: { cell: { width: 384, height: 480 }, columns: 4, rows: 1 },
    tall: { cell: { width: 380, height: 676 }, columns: 4, rows: 1 },
  },
  search: {
    wide: { cell: { width: 460, height: 258 }, columns: 3, rows: 3 },
    square: { cell: { width: 280, height: 350 }, columns: 5, rows: 2 },
    tall: { cell: { width: 228, height: 406 }, columns: 6, rows: 2 },
  },
};

export const LIMITS: typeof server.LIMITS = {
  turns: 18,
  versions: 5,
  sheets: 4,
  isShared: true,
  overview: 64,
  look: 16,
  story: 36,
  changed: 18,
  review: 36,
  watched: 64,
  videos: 8,
  photos: 16,
  recordings: 21,
  suspects: 4,
  searched: 36,
};

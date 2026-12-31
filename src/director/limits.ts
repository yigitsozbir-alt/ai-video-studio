/**
 * How much the director looks at, and how often it may try. A page on a phone
 * has numbers of its own: Claude’s app takes few pictures at a time there, and
 * somebody is waiting with the phone in their hand.
 */

/** How many pictures go on a sheet, and how large they are. */
export interface SheetFormat {
  cell: { width: number; height: number };
  columns: number;
  rows: number;
}

export type SheetSize = 'small' | 'story' | 'large' | 'search';
export type Shape = 'wide' | 'square' | 'tall';

/**
 * Small pictures of footage to tell what happens, pictures of the film in which
 * titles and crops can be seen, large ones to judge details, and those in which
 * the exact place of something is looked for.
 */
export const FORMATS: Record<SheetSize, Record<Shape, SheetFormat>> = {
  small: {
    wide: { cell: { width: 426, height: 240 }, columns: 3, rows: 3 },
    square: { cell: { width: 300, height: 375 }, columns: 4, rows: 2 },
    tall: { cell: { width: 240, height: 426 }, columns: 5, rows: 2 },
  },
  story: {
    wide: { cell: { width: 426, height: 240 }, columns: 3, rows: 3 },
    square: { cell: { width: 320, height: 400 }, columns: 4, rows: 2 },
    tall: { cell: { width: 288, height: 512 }, columns: 4, rows: 2 },
  },
  large: {
    wide: { cell: { width: 640, height: 360 }, columns: 2, rows: 3 },
    square: { cell: { width: 560, height: 700 }, columns: 2, rows: 2 },
    tall: { cell: { width: 400, height: 712 }, columns: 3, rows: 1 },
  },
  search: {
    wide: { cell: { width: 640, height: 640 }, columns: 1, rows: 1 },
    square: { cell: { width: 640, height: 640 }, columns: 1, rows: 1 },
    tall: { cell: { width: 640, height: 640 }, columns: 1, rows: 1 },
  },
};

export const LIMITS = {
  /** Messages of the director until the last version has to do. */
  turns: 60,
  /** Versions of the film that are drawn. */
  versions: 10,
  /** Sheets that can be shown at once. */
  sheets: Number.POSITIVE_INFINITY,
  /** Whether photos and recordings share sheets, instead of being shown one by one. */
  isShared: false,
  /** Pictures of all footage that the director sees first, and how many of it at once later on. */
  overview: 120,
  look: 24,
  /** Pictures of a new film, of what has changed in it, and of all of it for somebody who sees it for the first time. */
  story: 36,
  changed: 24,
  review: 72,
  /** What goes into one question: pictures of videos and the videos that they are from, photos, recordings that may lie on their side, those that seem to, and pictures in which something is looked for. */
  watched: 72,
  videos: 1,
  photos: 8,
  recordings: 24,
  suspects: 8,
  searched: 16,
};

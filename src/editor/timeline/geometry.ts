import type { MediaMap } from '@/core/asset';
import { clipEnd, laneOf, type Clip, type ProjectDocument, type TrackKind } from '@/core/document';
import { settle } from '@/core/follow';
import { clamp } from '@/core/time';
import { findSnap, snapTargets, trimClip, type Edge, type Target } from '@/core/timeline';
import { isMagnetic, locateClip, nearestFreeStart, packClips } from '@/core/tracks';

/* ------------------------------------------------------------------ */
/* Ruler                                                               */
/* ------------------------------------------------------------------ */

const FRAME_STEPS = [1, 2, 5, 10];
const SECOND_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
const LABEL_WIDTH = 84;

/** Distance in frames between labels, and between the small ticks. */
export function rulerSteps(pixelsPerFrame: number, fps: number): { label: number; tick: number } {
  const steps = [...FRAME_STEPS.filter((step) => step < fps), ...SECOND_STEPS.map((seconds) => seconds * fps)];
  const index = steps.findIndex((step) => step * pixelsPerFrame >= LABEL_WIDTH);
  const label = index === -1 ? steps.at(-1)! : steps[index]!;
  // Ticks divide the distance evenly and stay far enough apart to be readable.
  const tick = [10, 5, 4, 3, 2].map((parts) => label / parts).find((step) => Number.isInteger(step) && step * pixelsPerFrame >= 8);
  return { label, tick: tick ?? label };
}

/* ------------------------------------------------------------------ */
/* Thumbnails                                                          */
/* ------------------------------------------------------------------ */

export interface ThumbnailTile {
  /** Position within the clip, in pixels. */
  left: number;
  /** Which picture of the sheet to show. */
  index: number;
}

/**
 * Thumbnails for the part of a clip between `from` and `to` (pixels within the
 * clip). They are fixed to the source, so trimming the start does not move them.
 */
export function thumbnailTiles(options: {
  from: number;
  to: number;
  /** Pixels of source before the first frame of the clip. */
  sourceOffset: number;
  /** Length of the whole source in pixels. */
  sourceWidth: number;
  tileWidth: number;
  count: number;
}): ThumbnailTile[] {
  const { from, to, sourceOffset, sourceWidth, tileWidth, count } = options;
  const tiles: ThumbnailTile[] = [];
  if (to <= from || tileWidth <= 0 || count < 1) return tiles;
  const first = Math.floor((from + sourceOffset) / tileWidth);
  const last = Math.ceil((to + sourceOffset) / tileWidth);
  for (let tile = first; tile < last; tile += 1) {
    const middle = sourceWidth > 0 ? ((tile + 0.5) * tileWidth) / sourceWidth : 0;
    tiles.push({
      left: tile * tileWidth - sourceOffset,
      index: clamp(Math.floor(middle * count), 0, count - 1),
    });
  }
  return tiles;
}

/* ------------------------------------------------------------------ */
/* Dropping                                                            */
/* ------------------------------------------------------------------ */

export interface Row {
  trackId: string;
  kind: TrackKind;
  top: number;
  height: number;
}

/** How far beyond the outermost track the pointer asks for a new one. */
const NEW_TRACK_DISTANCE = 6;

/** The track a clip dropped at height `y` belongs to, or null for a new one. */
export function trackAt(rows: Row[], lane: TrackKind, y: number): string | null {
  const own = rows.filter((row) => row.kind === lane);
  const outermost = lane === 'video' ? own[0] : own.at(-1);
  if (!outermost) return null;
  const isBeyond =
    lane === 'video' ? y < outermost.top - NEW_TRACK_DISTANCE : y > outermost.top + outermost.height + NEW_TRACK_DISTANCE;
  if (isBeyond) return null;
  const distance = (row: Row) => Math.max(row.top - y, y - (row.top + row.height), 0);
  return own.reduce((best, row) => (distance(row) < distance(best) ? row : best)).trackId;
}

export interface Landing {
  /** What to pass on when the clip is dropped. */
  target: Target;
  /** `slot`: the clip will fill this place. `gap`: it goes between two clips. */
  type: 'slot' | 'gap';
  /** Where to draw the marker, in the layout that is on screen. */
  start: number;
  /** Frame that an edge of the clip lines up with. */
  guide: number | null;
}

/** Where a clip ends up when it is dropped at `wanted`. */
export function findLanding(
  document: ProjectDocument,
  clip: Clip,
  wanted: Target,
  options: { playhead: number; snapDistance: number },
): Landing {
  const track = document.tracks.find(({ id }) => id === wanted.trackId && id !== null);
  const others = track?.clips.filter(({ id }) => id !== clip.id) ?? [];
  const start = Math.max(0, Math.round(wanted.start));

  if (track && isMagnetic(document, track)) {
    const packed = packClips(others);
    const index = packed.filter((other) => other.start + other.duration / 2 < start).length;
    const before = others[index - 1];
    return {
      target: { trackId: track.id, start },
      type: others.length === 0 ? 'slot' : 'gap',
      start: before ? clipEnd(before) : 0,
      guide: null,
    };
  }

  const snap =
    options.snapDistance > 0
      ? findSnap(
          [start, start + clip.duration],
          snapTargets(document, options.playhead, clip.id),
          options.snapDistance,
        )
      : null;
  const snapped = Math.max(0, start + (snap?.delta ?? 0));
  const free = track && track.kind === laneOf(clip) ? nearestFreeStart(others, snapped, clip.duration) : snapped;
  return {
    target: { trackId: track?.id ?? null, start: free },
    type: 'slot',
    start: free,
    guide: snap && free === start + snap.delta ? snap.target : null,
  };
}

/** Edges of the other clips that stay where they are while an edge of this one is dragged. */
export function fixedEdges(document: ProjectDocument, clip: Clip, edge: Edge, media: MediaMap): number[] {
  // At the start, the gap only closes on release. At the end, everything that follows moves at once.
  const after = edge === 'end' ? settle(trimClip(document, clip.id, edge, clipEnd(clip) - 1, media), { before: document, media }) : document;
  return document.tracks.flatMap(({ clips }) =>
    clips.flatMap((other) => {
      const now = other.id === clip.id ? undefined : locateClip(after, other.id)?.clip;
      if (!now) return [];
      return [other.start, clipEnd(other)].filter((frame, index) => frame === [now.start, clipEnd(now)][index]);
    }),
  );
}

/* ------------------------------------------------------------------ */
/* Scrolling                                                           */
/* ------------------------------------------------------------------ */

const EDGE = 48;
const FASTEST = 18;

/** Pixels to scroll per animation frame while something is dragged near the edge. */
export function edgeScroll(x: number, left: number, right: number): number {
  if (x < left + EDGE) return -Math.ceil(FASTEST * Math.min(1, (left + EDGE - x) / EDGE));
  if (x > right - EDGE) return Math.ceil(FASTEST * Math.min(1, (x - (right - EDGE)) / EDGE));
  return 0;
}

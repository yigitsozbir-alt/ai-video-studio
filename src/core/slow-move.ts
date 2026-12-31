import type { MediaMap } from './asset.ts';
import {
  ASPECT_RATIOS,
  clipEnd,
  isVisualClip,
  MAX_OFFSET,
  MAX_SCALE,
  type ClipLayout,
  type Motion,
  type MotionKey,
  type Pane,
  type ProjectDocument,
  type VisualClip,
} from './document.ts';
import { fittedSize, type Size } from './framing.ts';
import { motionAt } from './motion.ts';
import { clamp } from './time.ts';
import { updateClip } from './timeline.ts';
import { locateClip } from './tracks.ts';

/** Slow camera moves over a whole clip, the way somebody chooses them by hand. */

export const CAMERA_MOVES = ['in', 'out', 'left', 'right', 'up', 'down'] as const;
/** What is usual when nobody says how far. */
export const MOVE_AMOUNT = 0.08;

export interface SlowMove {
  /** Where the camera goes. in and out are slow zooms. */
  kind: (typeof CAMERA_MOVES)[number];
  /** How far, as a part of the frame. */
  amount: number;
}

export interface Framing {
  /** The picture without the move. */
  layout: ClipLayout;
  move: SlowMove | null;
  /** The camera goes a way of its own, such as after somebody who walks. It is lost with another move. */
  isFree: boolean;
}

const EPSILON = 0.001;

/** How a clip is framed, in the words that `setFraming` understands. */
export function framingOf(clip: VisualClip): Framing {
  const { layout, motion } = clip;
  if (!motion) return { layout, move: null, isFree: false };
  const move = moveOf(motion, layout);
  if (!move) return { layout, move: null, isFree: true };
  const [from, until] = [motion.keys[0]!, motion.keys[1]!];
  const isZoom = move.kind === 'in' || move.kind === 'out';
  const wide = isZoom
    ? from.scale < until.scale
      ? from
      : until
    : { x: (from.x + until.x) / 2, y: (from.y + until.y) / 2, scale: from.scale };
  const rest = { x: (layout.x + wide.x) / wide.scale, y: (layout.y + wide.y) / wide.scale };
  return { layout: { ...layout, x: tidy(rest.x), y: tidy(rest.y) }, move, isFree: false };
}

/** Rounding must not turn an untouched value into one that looks changed. */
const tidy = (value: number) => Math.round(value * 10_000) / 10_000;

function moveOf({ easing, keys }: Motion, layout: ClipLayout): SlowMove | null {
  const [from, until] = keys;
  if (easing !== 'linear' || !from || !until || keys.length > 2) return null;
  const growth = until.scale / from.scale;
  if (Math.abs(growth - 1) > EPSILON) {
    // Only when the same point of the picture stays in the middle of the frame.
    const [a, b] = [from, until].map(({ x, y, scale }) => [(layout.x + x) / scale, (layout.y + y) / scale] as const);
    if (Math.abs(a![0] - b![0]) > 0.01 || Math.abs(a![1] - b![1]) > 0.01) return null;
    return growth > 1 ? { kind: 'in', amount: growth - 1 } : { kind: 'out', amount: 1 / growth - 1 };
  }
  // The picture goes the other way than the camera.
  const [x, y] = [until.x - from.x, until.y - from.y];
  if (Math.abs(y) <= EPSILON && Math.abs(x) > EPSILON) return { kind: x > 0 ? 'left' : 'right', amount: Math.abs(x) };
  if (Math.abs(x) <= EPSILON && Math.abs(y) > EPSILON) return { kind: y > 0 ? 'up' : 'down', amount: Math.abs(y) };
  return null;
}

/** Changes where a picture is, and how the camera goes over it while it is shown. */
export function setFraming(
  document: ProjectDocument,
  clipId: string,
  change: { layout?: Partial<ClipLayout>; move?: SlowMove | null; pane?: Partial<Pane> | null },
  media: MediaMap,
): ProjectDocument {
  const located = locateClip(document, clipId);
  if (!located || !isVisualClip(located.clip)) return document;
  const { clip, track, clipIndex } = located;
  const now = framingOf(clip);
  const pane = change.pane && insideCanvas({ ...((clip.kind !== 'text' && clip.pane) || WHOLE), ...change.pane });
  let view = { layout: now.layout, motion: now.isFree ? clip.motion : null };
  if (pane !== undefined && clip.kind !== 'text') {
    const [from, to] = [clip, { ...clip, pane }].map((one) => sizeOf(one, clip.layout, document, media));
    view = inNewFrame(view.layout, view.motion, from!, to!);
  }
  // A way of its own stays as it is until somebody chooses another move.
  if (now.isFree && change.move === undefined) {
    return updateClip(document, clipId, { layout: { ...view.layout, ...change.layout }, motion: view.motion, pane });
  }

  const rest = now.isFree ? viewInTheMiddle(view, clip.duration) : view.layout;
  const layout = { ...rest, ...change.layout };
  const move = change.move === undefined ? now.move : change.move;
  if (!move) return updateClip(document, clipId, { layout, pane, motion: null });

  const next = track.clips[clipIndex + 1];
  const follows = next && isVisualClip(next) && next.start === clipEnd(clip) ? next.transition : null;
  const stage: Stage = {
    // Transitions show frames before and after the clip.
    from: -(clip.transition?.duration ?? 0),
    until: clip.duration + (follows?.duration ?? 0),
    layout,
    size: sizeOf(pane === undefined || clip.kind === 'text' ? clip : { ...clip, pane }, layout, document, media),
  };
  return updateClip(document, clipId, { layout, pane, motion: slowMotion(move, stage) });
}

const WHOLE: Pane = { x: 0, y: 0, width: 1, height: 1, radius: 0 };

/** A part of the canvas that is not cut off at its edges. */
function insideCanvas(pane: Pane): Pane {
  const [width, height] = [clamp(pane.width, 0.05, 1), clamp(pane.height, 0.05, 1)];
  return { x: clamp(pane.x, 0, 1 - width), y: clamp(pane.y, 0, 1 - height), width, height, radius: clamp(pane.radius, 0, 0.5) };
}

type View = Pick<VisualClip, 'layout' | 'motion'>;

/** Keeps the same part of a picture in view when its frame gets another shape. */
function inNewFrame(layout: ClipLayout, motion: Motion | null, from: Size, to: Size): View {
  const follow = (offset: number, scale: number, before: number, after: number) => {
    const moved = (offset * after) / before;
    // A picture that filled the frame goes on filling it.
    const isFilled = Math.abs(offset) <= (before * scale - 1) / 2 + EPSILON;
    const room = Math.max(0, (after * scale - 1) / 2);
    return isFilled ? clamp(moved, -room, room) : moved;
  };
  const place = (x: number, y: number, scale: number) => ({
    x: follow(x, scale, from.width, to.width),
    y: follow(y, scale, from.height, to.height),
  });
  const rest = place(layout.x, layout.y, layout.scale);
  const keys = motion?.keys.map((key) => {
    const { x, y } = place(layout.x + key.x, layout.y + key.y, layout.scale * key.scale);
    return { ...key, x: x - rest.x, y: y - rest.y };
  });
  return { layout: { ...layout, ...rest }, motion: motion && { ...motion, keys: keys! } };
}

/** What a free camera shows in the middle of the clip. */
function viewInTheMiddle({ layout, motion }: View, duration: number): ClipLayout {
  const { x, y, scale } = motionAt(motion, duration / 2);
  return { ...layout, x: layout.x + x, y: layout.y + y, scale: Math.min(MAX_SCALE, layout.scale * scale) };
}

/** Size of the picture at scale 1, as a part of the frame that it is drawn in. */
function sizeOf(clip: VisualClip, { fit }: ClipLayout, { settings }: ProjectDocument, media: MediaMap): Size {
  // A title has no edges that could come into view.
  if (clip.kind === 'text') return { width: 0, height: 0 };
  const info = media[clip.assetId];
  if (!info) return { width: 1, height: 1 };
  const canvas = ASPECT_RATIOS[settings.aspect];
  const area = { width: canvas.width * (clip.pane?.width ?? 1), height: canvas.height * (clip.pane?.height ?? 1) };
  const size = fittedSize(info, area, fit);
  return { width: size.width / area.width, height: size.height / area.height };
}

interface Stage {
  /** First and last frame of the clip that can be seen. */
  from: number;
  until: number;
  layout: ClipLayout;
  size: Size;
}

function slowMotion({ kind, amount }: SlowMove, { from, until, layout, size }: Stage): Motion {
  const offset = (value: number) => clamp(value, -MAX_OFFSET, MAX_OFFSET);
  /** The picture grows around the middle of the frame, not around its own. */
  const key = (at: number, scale: number, x = 0, y = 0): MotionKey => ({
    at,
    x: offset(layout.x * (scale - 1) + x),
    y: offset(layout.y * (scale - 1) + y),
    scale,
  });
  if (kind === 'in' || kind === 'out') {
    const [start, end] = kind === 'in' ? [1, 1 + amount] : [1 + amount, 1];
    return { easing: 'linear', keys: [key(from, start), key(until, end)] };
  }
  const isAcross = kind === 'left' || kind === 'right';
  // A picture that fills the frame gets larger, until its edges stay outside of it all the way.
  const room = (isAcross ? size.width : size.height) * layout.scale - 2 * Math.abs(isAcross ? layout.x : layout.y);
  const scale = room < 1 - EPSILON ? 1 : Math.max(1, (1 + amount) / room);
  const way = kind === 'left' || kind === 'up' ? amount / 2 : -amount / 2;
  const keyAt = (at: number, side: number) => (isAcross ? key(at, scale, side * way) : key(at, scale, 0, side * way));
  return { easing: 'linear', keys: [keyAt(from, -1), keyAt(until, 1)] };
}

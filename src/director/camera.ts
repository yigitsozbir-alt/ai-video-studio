import { DEFAULT_LAYOUT, type ClipLayout, type Motion, type MotionKey } from '../core/document.ts';
import { fittedSize, panRange, panTo, type Size } from '../core/framing.ts';
import { clamp } from '../core/time.ts';
import type { PictureItem } from './plan.ts';

/** Where the subject is at a second of the source. The middle and the size are parts of the whole picture. */
export interface Sighting {
  second: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface View {
  source: Size;
  /** The part of the frame that the picture is drawn in. */
  area: Size;
  /** Length of the shot. */
  frames: number;
  /** Frames that can be seen before and after it, because of transitions. */
  before: number;
  after: number;
  /** Frame of the shot at which a second of the source is shown. */
  frameAt: (second: number) => number;
  sightings: readonly Sighting[];
}

export interface Camera {
  layout: ClipLayout;
  motion: Motion | null;
  notes: string[];
}

export const LAYOUT_FITS = { fill: 'cover', whole: 'contain', blur: 'blur' } as const;
export const MOVE_AMOUNT = 0.08;

/** The crop stays where it is while the subject moves less than this part of the frame. */
const STAYS = 0.06;
/** A subject that fills more of the height than this is placed by its upper edge, so heads are not cut off. */
const TALL = 0.86;

/** True when the picture does not fit the frame, so it matters which part of it is shown. */
export function isCropped({ fit = 'fill', zoom = 1 }: PictureItem, source: Size, area: Size): boolean {
  const range = panRange(source, area, LAYOUT_FITS[fit], zoom);
  return Math.max(range.x, range.y) > 0.02;
}

export function cameraFor(item: PictureItem, view: View): Camera {
  const { source, area, frames, before, after, frameAt } = view;
  const { zoom = 1, offset, path, move } = item;
  const fit = LAYOUT_FITS[item.fit ?? 'fill'];
  const notes: string[] = [];
  const layout: ClipLayout = {
    ...DEFAULT_LAYOUT,
    fit,
    scale: zoom,
    rotation: item.rotate ?? 0,
    opacity: ('opacity' in item ? item.opacity : undefined) ?? 1,
    x: offset?.x ?? 0,
    y: offset?.y ?? 0,
  };
  if (path) {
    const keys = path.map(({ second, x, y, scale }) => ({ at: Math.round(frameAt(second)), x, y, scale }));
    return { layout, motion: { easing: 'smooth', keys: inOrder(keys) }, notes };
  }

  const direction = move?.kind;
  const amount = move?.amount ?? MOVE_AMOUNT;
  const travels = direction === 'left' || direction === 'right' || direction === 'up' || direction === 'down';
  if (travels && fit !== 'cover' && zoom === 1) notes.push(`move ${direction} needs fit fill, because the whole picture is shown already`);
  const isTravelling = travels && (fit === 'cover' || zoom > 1);
  const isAcross = direction === 'left' || direction === 'right';

  // A camera that travels needs picture on both sides.
  const size = fittedSize(source, area, fit);
  const room = isAcross ? size.width / area.width : size.height / area.height;
  const base = isTravelling ? Math.max(zoom, (1 + amount) / room) : zoom;

  const sightings = offset ? [] : view.sightings.filter(({ width, height }) => width > 0 && height > 0);
  if (sightings.some(({ width }) => (width * size.width * base) / area.width > 1.08)) {
    notes.push('the subject is wider than the frame, so parts of it are cut off; fit whole or blur shows all of it');
  }
  /** Offset that shows the subject, when the picture is enlarged this much. */
  const aim = (at: Pick<Sighting, 'x' | 'y' | 'width' | 'height'>, scale: number) => {
    const isTall = (at.height * size.height * scale) / area.height > TALL;
    return isTall
      ? panTo({ x: at.x, y: at.y - at.height / 2 }, { x: 0.5, y: 0.06 }, source, area, scale, fit)
      : panTo(at, { x: 0.5, y: 0.5 }, source, area, scale, fit);
  };
  const aims = sightings.map((sighting) => ({ at: Math.round(frameAt(sighting.second)), sighting }));
  const spread = (read: (pan: { x: number; y: number }) => number) => {
    const values = aims.map(({ sighting }) => read(aim(sighting, base)));
    return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
  };
  const isFollowing = Math.max(spread(({ x }) => x), spread(({ y }) => y)) > STAYS;
  const middle = averageOf(sightings);

  /** The camera at a frame of the shot. The move goes on through the transitions at both ends. */
  const cameraAt = (frame: number, sighting: typeof middle): MotionKey => {
    const t = clamp((frame + before) / Math.max(1, before + frames + after), 0, 1);
    const zoomed = direction === 'in' ? 1 + amount * t : direction === 'out' ? 1 + amount * (1 - t) : 1;
    const scale = base * zoomed;
    const pan = sighting ? aim(sighting, scale) : { x: offset?.x ?? 0, y: offset?.y ?? 0 };
    if (isTravelling) {
      const range = panRange(source, area, fit, scale);
      const sign = direction === 'left' || direction === 'up' ? -1 : 1;
      // The picture moves against the camera.
      const travelled = sign * amount * (0.5 - t);
      if (isAcross) pan.x = clamp(pan.x, amount / 2 - range.x, range.x - amount / 2) + travelled;
      else pan.y = clamp(pan.y, amount / 2 - range.y, range.y - amount / 2) + travelled;
    }
    return { at: frame, x: round(pan.x), y: round(pan.y), scale: round(zoomed) };
  };

  if (!isFollowing) {
    const start = cameraAt(-before, middle);
    if (!move || (travels && !isTravelling)) return { layout: { ...layout, x: start.x, y: start.y }, motion: null, notes };
    const end = cameraAt(frames + after, middle);
    return { layout: { ...layout, scale: round(base), x: 0, y: 0 }, motion: { easing: 'linear', keys: [start, end] }, notes };
  }
  const keys = aims.map(({ at, sighting }) => cameraAt(at, sighting));
  if (move) {
    keys.unshift(cameraAt(-before, sightings[0]!));
    keys.push(cameraAt(frames + after, sightings.at(-1)!));
  }
  return { layout: { ...layout, scale: round(base), x: 0, y: 0 }, motion: { easing: 'smooth', keys: inOrder(keys) }, notes };
}

function averageOf(sightings: readonly Sighting[]): Omit<Sighting, 'second'> | null {
  if (sightings.length === 0) return null;
  const mean = (read: (sighting: Sighting) => number) => sightings.reduce((sum, one) => sum + read(one), 0) / sightings.length;
  return { x: mean(({ x }) => x), y: mean(({ y }) => y), width: mean(({ width }) => width), height: mean(({ height }) => height) };
}

/** Keys in the order of time. Of two on the same frame the later one stays. */
function inOrder(keys: MotionKey[]): MotionKey[] {
  const sorted = new Map(keys.toSorted((a, b) => a.at - b.at).map((key) => [key.at, key]));
  return [...sorted.values()];
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

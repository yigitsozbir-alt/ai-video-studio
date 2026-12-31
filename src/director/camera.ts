import { DEFAULT_LAYOUT, MAX_OFFSET, MAX_SCALE, type ClipLayout, type Motion, type MotionKey } from '../core/document.ts';
import { fittedSize, panRange, panTo, type Size } from '../core/framing.ts';
import { MOVE_AMOUNT } from '../core/slow-move.ts';
import { clamp } from '../core/time.ts';
import type { PictureItem } from './plan.ts';

interface Point {
  x: number;
  y: number;
}

/** Where the subject is at a second of the source. The box around all of it has its middle at x and y. All values are parts of the whole picture. */
export interface Sighting extends Point {
  second: number;
  width: number;
  height: number;
  /** What matters most of it, such as the face of a person. */
  main: Point;
}

interface View {
  source: Size;
  /** The part of the frame that the picture is drawn in. */
  area: Size;
  fps: number;
  /** Length of the shot. */
  frames: number;
  /** Frames that can be seen before and after it, because of transitions. */
  before: number;
  after: number;
  /** Frame of the shot at which a second of the source is shown. */
  frameAt: (second: number) => number;
  sightings: readonly Sighting[];
  /** Frames of the shot at which the source itself changes to another view. */
  cuts: readonly number[];
}

export interface Camera {
  layout: ClipLayout;
  motion: Motion | null;
  notes: string[];
}

export const LAYOUT_FITS = { fill: 'cover', whole: 'contain', blur: 'blur' } as const;

const MIDDLE: Point = { x: 0.5, y: 0.5 };

/* Parts of the frame. */

/** The subject may be this far from the middle before the crop goes after it. */
const PLAY = 0.12;
/** Air between the subject and the edge of the frame. */
const AIR = 0.05;
/** The same when only a part of the subject fits. */
const TIGHT_PLAY = 0.04;
/** Bends of the way that are smaller than this cannot be seen. */
const STRAIGHT = 0.012;
/** A crop that has to move faster than this per second looks hectic. */
const HECTIC = 0.7;

/** A camera path has room for this many views of a source that is edited already. */
const MOST_CUTS = 60;

/** Losing this much of the frame at each edge is never noticed. */
const TRIM = 0.04;

/** True when the picture does not fit the frame, so it matters which part of it is shown. */
export function isCropped({ fit = 'fill', zoom = 1, placed }: PictureItem, source: Size, area: Size): boolean {
  // Somebody has decided that already.
  if (placed) return false;
  const range = panRange(source, area, LAYOUT_FITS[fit], zoom);
  return Math.max(range.x, range.y) > TRIM;
}

/** Part of the source, across and down, that can be seen at once. Above 1 there is room left at the sides. */
export function windowOf({ fit = 'fill' }: Pick<PictureItem, 'fit'>, source: Size, area: Size, scale: number): Size {
  const size = fittedSize(source, area, LAYOUT_FITS[fit]);
  return { width: area.width / (size.width * scale), height: area.height / (size.height * scale) };
}

export function cameraFor(item: PictureItem, view: View): Camera {
  if (item.placed) return { layout: item.placed.layout, motion: item.placed.motion ?? null, notes: [] };
  const { source, area, frames, before, after, frameAt, fps } = view;
  const { zoom = 1, focus, path, move } = item;
  const fit = LAYOUT_FITS[item.fit ?? 'fill'];
  const notes: string[] = [];
  const opacity = ('opacity' in item ? item.opacity : undefined) ?? 1;
  const layout: ClipLayout = { ...DEFAULT_LAYOUT, fit, scale: zoom, rotation: item.rotate ?? 0, opacity };

  /** The camera with a point of the source in the middle of the frame, or as close to it as the picture allows. */
  const keyAt = (at: number, point: Point, scale: number, base: number): MotionKey => {
    const pan = panTo(point, MIDDLE, source, area, scale, fit);
    const offset = (value: number) => round(clamp(value, -MAX_OFFSET, MAX_OFFSET));
    return { at: Math.round(at), x: offset(pan.x), y: offset(pan.y), scale: round(scale / base) };
  };
  const filmed = (keys: MotionKey[], base: number, easing: Motion['easing']): Camera => {
    const [first, ...others] = inOrder(keys);
    const isStill = others.every(({ x, y, scale }) => x === first!.x && y === first!.y && scale === first!.scale);
    if (isStill) return { layout: { ...layout, scale: round(base * first!.scale), x: first!.x, y: first!.y }, motion: null, notes };
    return { layout: { ...layout, scale: round(base) }, motion: { easing, keys: [first!, ...others] }, notes };
  };

  if (path) return filmed(path.map((key) => keyAt(frameAt(key.second), key, key.zoom ?? zoom, zoom)), zoom, 'smooth');

  const direction = move?.kind;
  const amount = move?.amount ?? MOVE_AMOUNT;
  const isZooming = direction === 'in' || direction === 'out';
  const travels = direction !== undefined && !isZooming;
  const isAcross = direction === 'left' || direction === 'right';

  // A camera that travels needs picture on both sides.
  const whole = windowOf(item, source, area, 1);
  const filling = isAcross ? whole.width : whole.height;
  const isTravelling = travels && (fit === 'cover' || zoom > filling);
  if (travels && !isTravelling) notes.push(`move ${direction} needs fit fill, because the picture is shown from edge to edge already`);
  const base = isTravelling ? Math.min(MAX_SCALE, Math.max(zoom, (1 + amount) * filling)) : zoom;
  const visible = windowOf(item, source, area, base);

  const [start, end] = [-before, frames + after];
  const progressAt = (frame: number) => clamp((frame - start) / Math.max(1, end - start), 0, 1);
  const scaleAt = (frame: number) => base * (direction === 'in' ? 1 + amount * progressAt(frame) : direction === 'out' ? 1 + amount * (1 - progressAt(frame)) : 1);

  const seen = focus
    ? []
    : view.sightings.filter(({ width, height }) => width > 0 && height > 0).map((sighting) => ({ ...sighting, at: frameAt(sighting.second) }));
  notes.push(...cutOffNote(seen, visible));
  const cuts = seen.length === 0 ? [] : view.cuts.filter((cut) => cut > start && cut < end).slice(0, MOST_CUTS);
  const scenes = scenesOf(seen, visible, [start, ...cuts, end]);
  const isFollowing = scenes.length > 1 || scenes[0]!.way.length > 1;
  const fastest = Math.max(...scenes.map(({ way }) => speedOf(way, visible, fps)));
  if (fastest > HECTIC) notes.push(`the crop has to move by ${fastest.toFixed(1)} of the frame per second to stay on the subject, which looks hectic`);

  if (!isFollowing) {
    const middle = focus ?? scenes[0]!.way[0] ?? MIDDLE;
    if (!move || (travels && !isTravelling)) return filmed([keyAt(0, middle, base, base)], base, 'linear');
    if (isZooming) return filmed([keyAt(start, middle, scaleAt(start), base), keyAt(end, middle, scaleAt(end), base)], base, 'linear');
    // The camera passes the subject in the middle of the shot.
    const across = isAcross ? amount * visible.width : 0;
    const down = isAcross ? 0 : amount * visible.height;
    const sign = direction === 'left' || direction === 'up' ? -1 : 1;
    const between = {
      x: clamp(middle.x, (visible.width + across) / 2, 1 - (visible.width + across) / 2),
      y: clamp(middle.y, (visible.height + down) / 2, 1 - (visible.height + down) / 2),
    };
    const at = (side: number): Point => ({ x: between.x + (side * across) / 2, y: between.y + (side * down) / 2 });
    return filmed([keyAt(start, at(-sign), base, base), keyAt(end, at(sign), base, base)], base, 'linear');
  }

  if (isTravelling) notes.push(`move ${direction} is left out, because the crop follows the subject already`);
  const lead = Math.round(fps / 2);
  const keys = scenes.flatMap(({ from, until, way }, index): MotionKey[] => {
    // Beyond the ends of the shot the way goes on, so the camera does not have to start or stop in sight.
    const [first, last] = [index === 0 ? from - lead : from, index === scenes.length - 1 ? until + lead : until - 1];
    const inside = way.filter(({ at }) => at > first && at < last);
    return [{ at: first, ...pointOn(way, first) }, ...inside, { at: last, ...pointOn(way, last) }].map((point) =>
      keyAt(point.at, point, scaleAt(point.at), base),
    );
  });
  return filmed(keys, base, 'smooth');
}

/** Says how much of a subject that does not fit is lost. Whether that matters depends on the picture. */
function cutOffNote(seen: readonly Sighting[], visible: Size): string[] {
  if (seen.length === 0) return [];
  const average = (read: (sighting: Sighting) => number) => seen.reduce((sum, one) => sum + read(one), 0) / seen.length;
  const sides = [
    { name: 'width', shown: visible.width, needed: average(({ width }) => width) },
    { name: 'height', shown: visible.height, needed: average(({ height }) => height) },
  ];
  return sides
    .filter(({ shown, needed }) => needed > shown * 1.1)
    .map(({ name, shown, needed }) => `the subject takes ${percent(needed)} of the ${name} of the source and the crop shows ${percent(shown)}, so parts of it are cut off`);
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

/* ------------------------------------------------------------------ */
/* Following a subject                                                 */
/* ------------------------------------------------------------------ */

type Seen = Sighting & { at: number };
type Waypoint = Point & { at: number };

/** Frames of the shot between two cuts of its source, and the way of the crop there. One waypoint means that it stands still. */
interface Scene {
  from: number;
  until: number;
  way: Waypoint[];
}

function scenesOf(seen: readonly Seen[], visible: Size, borders: readonly number[]): Scene[] {
  return borders.slice(0, -1).map((from, index) => {
    const until = borders[index + 1]!;
    const isLast = index === borders.length - 2;
    const own = seen.filter(({ at }) => (index === 0 || at >= from) && (isLast || at < until)).toSorted((a, b) => a.at - b.at);
    const known = own.filter(({ at }, place) => at !== own[place + 1]?.at);
    return { from, until, way: known.length === 0 ? [{ at: from, ...MIDDLE }] : wayOf(known, visible) };
  });
}

function wayOf(seen: readonly Seen[], visible: Size): Waypoint[] {
  const across = calmestWay(seen.map(({ at, x, width, main }) => ({ at, ...gateOf(x - width / 2, x + width / 2, main.x, visible.width) })));
  const down = calmestWay(seen.map(({ at, y, height, main }) => ({ at, ...gateOf(y - height / 2, y + height / 2, main.y, visible.height) })));
  const way = seen.map(({ at }, index): Waypoint => ({ at, x: across[index]!, y: down[index]! }));
  const straight = straightened(way, visible);
  const isStill = straight.every((point) => distance(point, straight[0]!, visible) < STRAIGHT);
  return isStill ? [straight[0]!] : straight;
}

/** Where the middle of the crop may be on one axis so that the subject is seen well. */
function gateOf(from: number, to: number, main: number, visible: number): { low: number; high: number } {
  const air = AIR * visible;
  const free = visible - (to - from) - 2 * air;
  let middle = (from + to) / 2;
  let play = Math.min(PLAY * visible, free / 2);
  if (free < 0) {
    // Only a part of it fits. That is the part around what matters most, without anything beside the subject.
    middle = clamp(main, from - air + visible / 2, to + air - visible / 2);
    play = TIGHT_PLAY * visible;
  }
  const inside = (value: number) => (visible >= 1 ? 0.5 : clamp(value, visible / 2, 1 - visible / 2));
  return { low: inside(middle - play), high: inside(middle + play) };
}

export interface Gate {
  at: number;
  low: number;
  high: number;
}

/**
 * The way through a row of gates that moves as little as possible, like a string
 * that is pulled tight: it stands still where it can and only bends at the
 * edge of a gate.
 */
export function calmestWay(gates: readonly Gate[]): number[] {
  const [low, high] = [Math.max(...gates.map((gate) => gate.low)), Math.min(...gates.map((gate) => gate.high))];
  if (low <= high) return gates.map(() => (low + high) / 2);
  const way = gates.map((gate) => (gate.low + gate.high) / 2);
  for (let turn = 0; turn < 500; turn += 1) {
    let change = 0;
    for (const [index, gate] of gates.entries()) {
      const [previous, next] = [gates[index - 1], gates[index + 1]];
      const [left, right] = [way[index - 1], way[index + 1]];
      const wished = previous && next ? left! + ((right! - left!) * (gate.at - previous.at)) / (next.at - previous.at) : (left ?? right!);
      const value = clamp(wished, gate.low, gate.high);
      change = Math.max(change, Math.abs(value - way[index]!));
      way[index] = value;
    }
    if (change < 1e-5) break;
  }
  return way;
}

const distance = (a: Point, b: Point, visible: Size) => Math.hypot((a.x - b.x) / visible.width, (a.y - b.y) / visible.height);

/** Leaves out waypoints that lie on the straight line between their neighbours. */
function straightened(way: Waypoint[], visible: Size): Waypoint[] {
  if (way.length < 3) return way;
  const ends = [way[0]!, way.at(-1)!];
  const [farthest, away] = way.slice(1, -1).reduce<[number, number]>(
    ([best, most], point, index) => {
      const off = distance(point, pointOn(ends, point.at), visible);
      return off > most ? [index + 1, off] : [best, most];
    },
    [0, 0],
  );
  if (away < STRAIGHT) return ends;
  return [...straightened(way.slice(0, farthest + 1), visible), ...straightened(way.slice(farthest), visible).slice(1)];
}

/** Position at a frame. Before the first waypoint and after the last one the way goes on straight. */
function pointOn(way: readonly Waypoint[], frame: number): Point {
  if (way.length === 1) return { x: way[0]!.x, y: way[0]!.y };
  const next = clamp(way.findIndex(({ at }) => at > frame), 1, way.length - 1);
  const [a, b] = way.at(-1)!.at <= frame ? [way.at(-2)!, way.at(-1)!] : [way[next - 1]!, way[next]!];
  const t = (frame - a.at) / (b.at - a.at);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** The fastest stretch of a way, in parts of the frame per second. */
function speedOf(way: readonly Waypoint[], visible: Size, fps: number): number {
  return Math.max(0, ...way.slice(1).map((point, index) => (distance(point, way[index]!, visible) * fps) / (point.at - way[index]!.at)));
}

/** Keys in the order of time. Of two on the same frame the later one stays. */
function inOrder(keys: MotionKey[]): MotionKey[] {
  const sorted = new Map(keys.toSorted((a, b) => a.at - b.at).map((key) => [key.at, key]));
  return [...sorted.values()];
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

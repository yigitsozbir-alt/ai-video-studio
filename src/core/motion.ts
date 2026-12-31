import type { ClipEffect, Motion, MotionKey } from './document.ts';
import { clamp } from './time.ts';

export type CameraMove = Omit<MotionKey, 'at'>;

const STILL: CameraMove = { x: 0, y: 0, scale: 1 };

/** The camera move at a frame counted from the start of the clip. */
export function motionAt(motion: Motion | null, frame: number): CameraMove {
  if (!motion) return STILL;
  const { keys, easing } = motion;
  const next = keys.findIndex((key) => key.at > frame);
  const first = keys[0]!;
  const last = keys.at(-1)!;
  if (next === 0) return first;
  if (next === -1) return last;
  const at = (read: (key: MotionKey) => number) => interpolate(keys, next, frame, easing, read);
  // Zooming looks even when every frame multiplies the size by the same factor.
  return { x: at((key) => key.x), y: at((key) => key.y), scale: Math.exp(at((key) => Math.log(key.scale))) };
}

function interpolate(
  keys: MotionKey[],
  next: number,
  frame: number,
  easing: Motion['easing'],
  read: (key: MotionKey) => number,
): number {
  const [from, to] = [keys[next - 1]!, keys[next]!];
  const length = to.at - from.at;
  const t = (frame - from.at) / length;
  const [a, b] = [read(from), read(to)];
  if (easing === 'linear') return a + (b - a) * t;
  // A cubic curve through all keys that stands still at both ends and never overshoots.
  const [startSlope, endSlope] = [slopeAt(keys, next - 1, read) * length, slopeAt(keys, next, read) * length];
  const [t2, t3] = [t * t, t * t * t];
  return (
    (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * startSlope + (3 * t2 - 2 * t3) * b + (t3 - t2) * endSlope
  );
}

/** Slope of a monotone cubic at a key (Fritsch and Butland). */
function slopeAt(keys: MotionKey[], index: number, read: (key: MotionKey) => number): number {
  const [previous, key, next] = [keys[index - 1], keys[index]!, keys[index + 1]];
  if (!previous || !next) return 0;
  const [before, after] = [key.at - previous.at, next.at - key.at];
  const rising = (read(key) - read(previous)) / before;
  const following = (read(next) - read(key)) / after;
  if (rising * following <= 0) return 0;
  const [w1, w2] = [2 * after + before, after + 2 * before];
  return (w1 + w2) / (w1 / rising + w2 / following);
}

/** Moves everything that is timed from the start of a clip, when that start moves by `offset`. */
export function shiftMotion(motion: Motion | null, offset: number): Motion | null {
  if (!motion || offset === 0) return motion;
  return { ...motion, keys: motion.keys.map((key) => ({ ...key, at: key.at - offset })) };
}

export function shiftEffects(effects: ClipEffect[], offset: number): ClipEffect[] {
  if (offset === 0) return effects;
  return effects.map((effect) =>
    // An effect for the whole clip stays one.
    effect.duration === null && effect.at === 0 ? effect : { ...effect, at: effect.at - offset },
  );
}

/** Follows a change of the clip's length or of the frame rate. Keys keep their order. */
export function stretchMotion(motion: Motion | null, ratio: number): Motion | null {
  if (!motion || ratio === 1) return motion;
  const keys: MotionKey[] = [];
  for (const key of motion.keys) {
    const at = Math.round(key.at * ratio);
    const previous = keys.at(-1);
    // Two keys on the same frame would be a jump. The later one wins.
    if (previous && at <= previous.at) keys[keys.length - 1] = { ...key, at: previous.at };
    else keys.push({ ...key, at });
  }
  return { ...motion, keys };
}

export function stretchEffects(effects: ClipEffect[], ratio: number): ClipEffect[] {
  if (ratio === 1) return effects;
  return effects.map((effect) => ({
    ...effect,
    at: Math.round(effect.at * ratio),
    duration: effect.duration === null ? null : Math.max(1, Math.round(effect.duration * ratio)),
  }));
}

/** The strongest one of a kind counts. */
export const effectAmount = (effects: readonly ClipEffect[], kind: ClipEffect['kind']): number =>
  Math.max(0, ...effects.filter((effect) => effect.kind === kind).map(({ amount }) => amount));

/**
 * Makes all effects of a kind stronger or weaker. The first one of its kind
 * lasts as long as the clip, and 0 takes them away.
 */
export function withEffect(effects: readonly ClipEffect[], kind: ClipEffect['kind'], amount: number): ClipEffect[] {
  if (amount <= 0) return effects.filter((effect) => effect.kind !== kind);
  const now = effectAmount(effects, kind);
  if (now === 0) return [...effects.filter((effect) => effect.kind !== kind), { kind, amount, at: 0, duration: null }];
  return effects.map((effect) => (effect.kind === kind ? { ...effect, amount: clamp((effect.amount * amount) / now, 0, 1) } : effect));
}

/** Strength of an effect at a frame, 0 outside of its time. Short ones die away like an impact. */
export function effectLevel(effect: ClipEffect, clipDuration: number, frame: number): number {
  const length = effect.duration ?? Math.max(1, clipDuration - effect.at);
  const t = (frame - effect.at) / length;
  if (t < 0 || t >= 1) return 0;
  return effect.duration === null ? effect.amount : effect.amount * clamp(1 - t, 0, 1) ** 1.5;
}

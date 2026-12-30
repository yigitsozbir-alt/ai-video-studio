import type { DIRECTIONS } from '../core/document.ts';
import { transitionProgress, type TransitionWindow } from '../core/transition.ts';

/** What a transition does to one of the two pictures at one frame. */
export interface TransitionStyle {
  opacity: number;
  /** Fraction of the width and height of the area. */
  x: number;
  y: number;
  scale: number;
  /** Hidden part at the left, top, right and bottom, as fractions. */
  crop: readonly [number, number, number, number];
  /** Radius as a fraction of the short side. */
  blurX: number;
  blurY: number;
  zoomBlur: number;
  /** Colour laid over the picture. */
  cover: { color: 'black' | 'white'; opacity: number } | null;
}

export const PLAIN: TransitionStyle = {
  opacity: 1,
  x: 0,
  y: 0,
  scale: 1,
  crop: [0, 0, 0, 0],
  blurX: 0,
  blurY: 0,
  zoomBlur: 0,
  cover: null,
};

const VECTORS: Record<(typeof DIRECTIONS)[number], readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

const ramp = (from: number, to: number, t: number) => Math.min(1, Math.max(0, (t - from) / (to - from)));
const easeInOut = (t: number, power: number) => (t < 0.5 ? (2 * t) ** power / 2 : 1 - (2 * (1 - t)) ** power / 2);

export function transitionStyle(
  window: TransitionWindow,
  side: 'enter' | 'leave',
  cut: number,
  frame: number,
): TransitionStyle {
  const t = transitionProgress(window, cut, frame);
  const isEntering = side === 'enter';
  const [dx, dy] = VECTORS[window.direction];

  switch (window.kind) {
    case 'dissolve':
      // The picture below stays, so the brightness does not dip half way.
      return { ...PLAIN, opacity: isEntering ? t : 1 };

    case 'black':
    case 'white': {
      const distance = isEntering ? frame + 0.5 - cut : cut - frame - 0.5;
      const amount = 1 - ramp(0, Math.max(1, isEntering ? window.after : window.before), distance);
      const opacity = window.kind === 'black' ? amount : amount ** (isEntering ? 1.6 : 3);
      return { ...PLAIN, cover: { color: window.kind, opacity } };
    }

    case 'push':
    case 'whip': {
      const isWhip = window.kind === 'whip';
      const power = isWhip ? 4 : 3;
      const position = easeInOut(t, power) - (isEntering ? 1 : 0);
      const speed = Math.max(0, 1 - Math.abs(2 * t - 1)) ** (power - 1);
      const blur = isWhip ? 0.09 * speed : 0;
      return {
        ...PLAIN,
        x: dx * position,
        y: dy * position,
        blurX: Math.abs(dx) * blur,
        blurY: Math.abs(dy) * blur,
      };
    }

    case 'wipe': {
      if (!isEntering) return PLAIN;
      const hidden = 1 - easeInOut(t, 2);
      return { ...PLAIN, crop: [dx < 0 ? hidden : 0, dy < 0 ? hidden : 0, dx > 0 ? hidden : 0, dy > 0 ? hidden : 0] };
    }

    case 'zoom': {
      // Both pictures are largest at the cut, where one replaces the other.
      const closeness = isEntering ? ramp(1, 0.5, t) : ramp(0, 0.5, t);
      return {
        ...PLAIN,
        opacity: isEntering ? ramp(0.4, 0.6, t) : 1,
        scale: 1 + 0.9 * closeness ** 3,
        zoomBlur: 0.35 * closeness ** 2,
      };
    }

    case 'blur': {
      const closeness = isEntering ? ramp(1, 0.4, t) : ramp(0, 0.6, t);
      const radius = 0.05 * closeness ** 1.5;
      return { ...PLAIN, opacity: isEntering ? ramp(0.25, 0.75, t) : 1, blurX: radius, blurY: radius };
    }
  }
}

/** A short clip can be in the middle of nothing but one transition, so only one of the two applies. */
export function mergeStyles(a: TransitionStyle, b: TransitionStyle): TransitionStyle {
  if (a === PLAIN) return b;
  if (b === PLAIN) return a;
  return {
    opacity: a.opacity * b.opacity,
    x: a.x + b.x,
    y: a.y + b.y,
    scale: a.scale * b.scale,
    crop: a.crop.map((value, index) => Math.max(value, b.crop[index]!)) as unknown as TransitionStyle['crop'],
    blurX: Math.max(a.blurX, b.blurX),
    blurY: Math.max(a.blurY, b.blurY),
    zoomBlur: Math.max(a.zoomBlur, b.zoomBlur),
    cover: (a.cover?.opacity ?? 0) > (b.cover?.opacity ?? 0) ? a.cover : b.cover,
  };
}

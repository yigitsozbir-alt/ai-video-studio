import type { ClipLayout } from './document.ts';
import { clamp } from './time.ts';

export interface Size {
  width: number;
  height: number;
}

/** Size of the whole source picture at scale 1, before anything outside of the canvas is cut off. */
export function fittedSize(source: Size, area: Size, fit: ClipLayout['fit']): Size {
  if (source.width <= 0 || source.height <= 0) return area;
  const [across, down] = [area.width / source.width, area.height / source.height];
  const scale = fit === 'cover' ? Math.max(across, down) : Math.min(across, down);
  return { width: source.width * scale, height: source.height * scale };
}

/** How far a picture can move without showing its edge, as a fraction of the area. */
export function panRange(source: Size, area: Size, fit: ClipLayout['fit'], scale: number): { x: number; y: number } {
  const size = fittedSize(source, area, fit);
  return {
    x: Math.max(0, (size.width * scale) / area.width - 1) / 2,
    y: Math.max(0, (size.height * scale) / area.height - 1) / 2,
  };
}

/**
 * Offset that brings a point of the source as close to a place on the canvas as
 * the picture allows without showing its edge. All values are fractions.
 */
export function panTo(
  point: { x: number; y: number },
  target: { x: number; y: number },
  source: Size,
  area: Size,
  scale: number,
): { x: number; y: number } {
  const size = fittedSize(source, area, 'cover');
  const range = panRange(source, area, 'cover', scale);
  return {
    x: clamp(target.x - 0.5 - ((point.x - 0.5) * size.width * scale) / area.width, -range.x, range.x),
    y: clamp(target.y - 0.5 - ((point.y - 0.5) * size.height * scale) / area.height, -range.y, range.y),
  };
}

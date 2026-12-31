import type { ClipLayout, ImageClip, VideoClip } from './document.ts';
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

/** Pixels that a clip needs of the whole source picture when it shows it at its largest. */
export function neededSize({ layout, motion, pane }: VideoClip | ImageClip, source: Size, canvas: Size): Size {
  const area = { width: canvas.width * (pane?.width ?? 1), height: canvas.height * (pane?.height ?? 1) };
  const zoom = Math.max(1, ...(motion?.keys.map(({ scale }) => scale) ?? []));
  return scaledDown(source, (fittedSize(source, area, layout.fit).width * layout.scale * zoom) / source.width);
}

/** In whole pixels, and never larger than it was. */
export function scaledDown({ width, height }: Size, scale: number): Size {
  const scaled = (value: number) => Math.max(1, Math.round(value * Math.min(1, scale)));
  return { width: scaled(width), height: scaled(height) };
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
  fit: ClipLayout['fit'] = 'cover',
): { x: number; y: number } {
  const size = fittedSize(source, area, fit);
  const range = panRange(source, area, fit, scale);
  return {
    x: clamp(target.x - 0.5 - ((point.x - 0.5) * size.width * scale) / area.width, -range.x, range.x),
    y: clamp(target.y - 0.5 - ((point.y - 0.5) * size.height * scale) / area.height, -range.y, range.y),
  };
}

/** Thickness of the bars that give the picture another shape: at the sides, and above and below. */
export function letterboxBars(ratio: number | null, width: number, height: number): { across: number; down: number } {
  if (ratio === null) return { across: 0, down: 0 };
  return { across: Math.max(0, (width - height * ratio) / 2), down: Math.max(0, (height - width / ratio) / 2) };
}

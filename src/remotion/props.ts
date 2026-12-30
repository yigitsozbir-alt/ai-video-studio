import type { MediaInfo } from '../core/asset.ts';
import { ASPECT_RATIOS, type ProjectDocument } from '../core/document.ts';
import type { SpeechRange } from '../core/sound.ts';

export const COMPOSITION_ID = 'studio';

/**
 * How effects are drawn, in the preview and in the export alike. Remotion would
 * prefer WebGPU, which leaves pictures empty on servers without a graphics card.
 */
export const EFFECT_BACKEND = 'webgl2';

/** A source as the composition uses it: light copies in the preview, full quality in the export. */
export interface ClipSource {
  picture: string | null;
  audio: string | null;
  media: MediaInfo;
  /** When somebody speaks. Null when nobody listened yet. */
  speech: SpeechRange[] | null;
}

/** Remotion requires props to be a plain object type, which an interface is not. */
export type StudioProps = {
  document: ProjectDocument;
  sources: Record<string, ClipSource | undefined>;
  /** Pixels of the short side of the picture. */
  shortSide: number;
  /** True in the export, which mixes the sound itself. */
  silent: boolean;
};

/** Thickness of the bars that give the picture another shape: at the sides, and above and below. */
export function letterboxBars(ratio: number | null, width: number, height: number): { across: number; down: number } {
  if (ratio === null) return { across: 0, down: 0 };
  return { across: Math.max(0, (width - height * ratio) / 2), down: Math.max(0, (height - width / ratio) / 2) };
}

/** Picture size with the given short side. Always even, as H.264 requires. */
export function outputSize(
  aspect: ProjectDocument['settings']['aspect'],
  shortSide: number,
): { width: number; height: number } {
  const { width, height } = ASPECT_RATIOS[aspect];
  const scale = shortSide / Math.min(width, height);
  const even = (value: number) => Math.round((value * scale) / 2) * 2;
  return { width: even(width), height: even(height) };
}

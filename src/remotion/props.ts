import { ASPECT_RATIOS, type ProjectDocument } from '../core/document.ts';

export const COMPOSITION_ID = 'studio';

/** Addresses of a source: light copies in the preview, full quality in the export. */
export interface ClipSource {
  picture: string | null;
  audio: string | null;
}

/** Remotion requires props to be a plain object type, which an interface is not. */
export type StudioProps = {
  document: ProjectDocument;
  sources: Record<string, ClipSource | undefined>;
  /** Pixels of the short side of the picture. */
  shortSide: number;
};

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

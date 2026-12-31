import type { MediaInfo } from '../core/asset.ts';
import { ASPECT_RATIOS, type ProjectDocument } from '../core/document.ts';
import type { Scene } from '../core/scene.ts';
import type { SpeechRange } from '../core/sound.ts';

export const SCENE_ID = 'scene';

/**
 * How effects are drawn, in the preview and in the export alike. Remotion would
 * prefer WebGPU, which leaves pictures empty on servers without a graphics card.
 */
export const EFFECT_BACKEND = 'webgl2';

/** A picture as it is drawn: light copies in the preview, full quality in the export. */
export interface PictureSource {
  picture: string | null;
  media: MediaInfo;
}

export interface ClipSource extends PictureSource {
  audio: string | null;
  /** When somebody speaks. Null when nobody listened yet. */
  speech: SpeechRange[] | null;
}

/** What the export draws. It mixes the sound itself. Remotion requires a plain object type, which an interface is not. */
export type SceneProps = {
  scene: Scene;
  sources: Record<string, PictureSource | undefined>;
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

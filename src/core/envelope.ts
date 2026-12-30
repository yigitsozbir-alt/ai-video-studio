import type { Clip } from './document.ts';
import { clamp } from './time.ts';

/** Fade level (0 to 1) at a frame counted from the start of the clip. */
export function fadeLevel(clip: Pick<Clip, 'duration' | 'fadeIn' | 'fadeOut'>, frame: number): number {
  let level = 1;
  if (clip.fadeIn > 0) level = Math.min(level, frame / clip.fadeIn);
  if (clip.fadeOut > 0) level = Math.min(level, (clip.duration - frame) / clip.fadeOut);
  return clamp(level, 0, 1);
}

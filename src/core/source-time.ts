import type { MediaMap } from './asset.ts';
import { isPlayingClip, type Clip, type PlayingClip } from './document.ts';
import { sourceFrameCount } from './time.ts';

/**
 * Positions in a source are counted in frames at the project frame rate, like
 * positions on the timeline. A clip that plays at double speed passes two
 * source frames for every frame on the timeline.
 */

export const speedOf = (clip: Clip): number => (isPlayingClip(clip) ? clip.speed : 1);

/** Source position at a frame counted from the start of the clip. */
export function sourceFrameAt(clip: Pick<PlayingClip, 'sourceStart' | 'speed'>, frame: number): number {
  return clip.sourceStart + frame * clip.speed;
}

/** Frame, counted from the start of the clip, at which the source reaches a position. */
export function clipFrameAt(clip: Pick<PlayingClip, 'sourceStart' | 'speed'>, sourceFrame: number): number {
  return (sourceFrame - clip.sourceStart) / clip.speed;
}

/** Seconds of the source that a clip plays. */
export function sourceRange(clip: PlayingClip, fps: number): { start: number; end: number } {
  return { start: clip.sourceStart / fps, end: sourceFrameAt(clip, clip.duration) / fps };
}

/** Rounding errors in positions of sped-up clips must not cost a frame. */
const TOLERANCE = 1e-6;

export interface Handles {
  before: number;
  after: number;
}

/** Frames a clip could last from its first source frame on. Pictures and titles have no end. */
export function longestDuration(clip: Clip, media: MediaMap, fps: number): number {
  if (!isPlayingClip(clip)) return Number.POSITIVE_INFINITY;
  const info = media[clip.assetId];
  // Unknown source: never use more of it than the clip already does.
  if (!info) return clip.duration;
  const left = sourceFrameCount(info.duration, fps) - clip.sourceStart;
  return Math.max(1, Math.floor(left / clip.speed + TOLERANCE));
}

/**
 * Unused frames of the source on both sides of a clip, counted at its speed.
 * Transitions need them, and a clip can grow by as many.
 */
export function handlesOf(clip: Clip, media: MediaMap, fps: number): Handles {
  return {
    before: isPlayingClip(clip) ? Math.floor(clip.sourceStart / clip.speed + TOLERANCE) : Number.POSITIVE_INFINITY,
    after: Math.max(0, longestDuration(clip, media, fps) - clip.duration),
  };
}

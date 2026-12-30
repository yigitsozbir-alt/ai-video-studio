import { clipEnd, isVisualClip, type Clip, type Transition, type VisualClip } from './document.ts';
import type { Handles } from './source-time.ts';

/** A transition as it is drawn: this many frames on either side of the cut. */
export interface TransitionWindow {
  kind: Transition['kind'];
  direction: Transition['direction'];
  before: number;
  after: number;
}

/** These show both pictures at once. The others only touch at the cut. */
export const overlaps = (kind: Transition['kind']): boolean => kind !== 'black' && kind !== 'white';

/**
 * The part of a transition that is possible. Showing two pictures at once needs
 * unused source on both sides of the cut. Where one side has too little, the
 * other side takes over. Null when nothing is left, which is a plain cut.
 */
export function transitionWindow(
  previous: Clip | undefined,
  clip: Clip,
  handles: (clip: Clip) => Handles,
): TransitionWindow | null {
  if (!isVisualClip(clip) || !clip.transition || !previous || clipEnd(previous) !== clip.start) return null;
  const { kind, direction, duration } = clip.transition;
  // Half of each clip at most, so the transitions at its two ends never meet.
  let mostBefore = Math.floor(previous.duration / 2);
  let mostAfter = Math.floor(clip.duration / 2);
  if (overlaps(kind)) {
    mostBefore = Math.min(mostBefore, handles(clip).before);
    mostAfter = Math.min(mostAfter, handles(previous).after);
  }
  const after = Math.min(mostAfter, duration - Math.min(mostBefore, Math.floor(duration / 2)));
  const before = Math.min(mostBefore, duration - after);
  return before + after < 2 ? null : { kind, direction, before, after };
}

/** A clip with the frames it is visible for, transitions included. */
export interface Piece<C extends Clip = Clip> {
  clip: C;
  from: number;
  until: number;
  /** Transition at the start of the clip, and the one at its end. */
  enter: TransitionWindow | null;
  leave: TransitionWindow | null;
}

export function piecesOf<C extends Clip>(clips: C[], handles: (clip: Clip) => Handles): Piece<C>[] {
  const windows = clips.map((clip, index) => transitionWindow(clips[index - 1], clip, handles));
  return clips.map((clip, index) => {
    const enter = windows[index] ?? null;
    const leave = windows[index + 1] ?? null;
    return {
      clip,
      from: clip.start - (enter && overlaps(enter.kind) ? enter.before : 0),
      until: clipEnd(clip) + (leave && overlaps(leave.kind) ? leave.after : 0),
      enter,
      leave,
    };
  });
}

export type VisualPiece = Piece<VisualClip>;

/** Progress from 0 to 1 of a transition around a cut, at a frame of the timeline. */
export function transitionProgress(window: TransitionWindow, cut: number, frame: number): number {
  // The middle of a frame, so the first and the last one already show a part of it.
  const t = (frame + 0.5 - (cut - window.before)) / (window.before + window.after);
  return Math.min(1, Math.max(0, t));
}

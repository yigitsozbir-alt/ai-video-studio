import { clipEnd, type VisualClip } from '../core/document.ts';
import type { Piece } from '../core/transition.ts';
import { mergeStyles, PLAIN, transitionStyle, type TransitionStyle } from './transition-style.ts';

/** What the transitions at both ends of a clip do to it at a frame of the timeline. */
export function pieceStyle({ clip, enter, leave }: Piece<VisualClip>, frame: number): TransitionStyle {
  const end = clipEnd(clip);
  const isEntering = enter !== null && frame < clip.start + enter.after;
  const isLeaving = leave !== null && frame >= end - leave.before;
  return mergeStyles(
    isEntering ? transitionStyle(enter, 'enter', clip.start, frame) : PLAIN,
    isLeaving ? transitionStyle(leave, 'leave', end, frame) : PLAIN,
  );
}

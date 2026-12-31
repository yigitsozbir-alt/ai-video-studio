import type { MediaMap } from './asset.ts';
import { isPlayingClip, type Clip, type PlayingClip, type ProjectDocument } from './document.ts';
import { clipFrameAt, handlesOf } from './source-time.ts';
import { clamp } from './time.ts';
import { piecesOf, type Piece, type TransitionWindow } from './transition.ts';

/** Seconds from and to, in a source. */
export type SpeechRange = readonly [start: number, end: number];
export type SpeechMap = Readonly<Record<string, readonly SpeechRange[] | undefined>>;

/** Seconds between two lines that are not worth a break. */
const JOINED = 0.6;

/** When somebody speaks in a source, from the lines of its transcript. */
export function speechRanges(lines: ReadonlyArray<{ start: number; end: number }>): SpeechRange[] {
  const ranges: Array<[number, number]> = [];
  for (const { start, end } of lines) {
    const last = ranges.at(-1);
    if (last && start - last[1] < JOINED) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return ranges;
}

/** Fade level (0 to 1) at a frame counted from the start of the clip. */
export function fadeLevel(clip: Pick<Clip, 'duration' | 'fadeIn' | 'fadeOut'>, frame: number): number {
  let level = 1;
  if (clip.fadeIn > 0) level = Math.min(level, frame / clip.fadeIn);
  if (clip.fadeOut > 0) level = Math.min(level, (clip.duration - frame) / clip.fadeOut);
  return clamp(level, 0, 1);
}

/** Frames on the timeline. */
export interface Interval {
  from: number;
  to: number;
}

/** Music goes down shortly before a voice and comes back up slowly after it. Seconds. */
const ATTACK = 0.35;
const RELEASE = 0.7;
/** Pauses shorter than this keep the music down, so it does not pump between sentences. */
const PAUSE = 1.4;

/** When somebody speaks on the timeline. Clips that are lowered under speech themselves do not count. */
export function speechIntervals(document: ProjectDocument, speech: SpeechMap): Interval[] {
  const { fps } = document.settings;
  const found: Interval[] = [];
  for (const track of document.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (!isPlayingClip(clip) || clip.muted || clip.volume === 0 || clip.duck < 1) continue;
      for (const [start, end] of speech[clip.assetId] ?? []) {
        const from = Math.max(0, clipFrameAt(clip, start * fps));
        const to = Math.min(clip.duration, clipFrameAt(clip, end * fps));
        if (to > from) found.push({ from: clip.start + from, to: clip.start + to });
      }
    }
  }
  const merged: Interval[] = [];
  for (const interval of found.toSorted((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && interval.from - last.to < PAUSE * fps) last.to = Math.max(last.to, interval.to);
    else merged.push({ ...interval });
  }
  return merged;
}

/** Gain between `depth` and 1 at a frame of the timeline. */
export function duckLevel(speech: readonly Interval[], frame: number, fps: number, depth: number): number {
  if (depth >= 1 || speech.length === 0) return 1;
  // The first interval that ends after this frame, and the one before it.
  let [low, high] = [0, speech.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (speech[middle]!.to > frame) high = middle;
    else low = middle + 1;
  }
  const [previous, next] = [speech[low - 1], speech[low]];
  let presence = 0;
  if (next) presence = clamp(1 - (next.from - frame) / (ATTACK * fps), 0, 1);
  if (previous) presence = Math.max(presence, clamp(1 - (frame - previous.to) / (RELEASE * fps), 0, 1));
  const eased = presence * presence * (3 - 2 * presence);
  return depth ** eased;
}

/** A clip that can be heard, with the crossfades at its ends. */
export type SoundPiece = Piece<PlayingClip>;

/** Everything that can be heard, in the order it starts. */
export function soundPieces(document: ProjectDocument, media: MediaMap): SoundPiece[] {
  const handles = (clip: Clip) => handlesOf(clip, media, document.settings.fps);
  return document.tracks
    .filter((track) => !track.muted)
    .flatMap((track) => piecesOf(track.clips, handles))
    .filter((piece): piece is SoundPiece => {
      const { clip } = piece;
      return isPlayingClip(clip) && !clip.muted && clip.volume > 0 && media[clip.assetId]?.hasAudio !== false;
    })
    .toSorted((a, b) => a.from - b.from);
}

/** Gain of a clip at a frame of the timeline. */
export function soundLevel(piece: SoundPiece, frame: number, speech: readonly Interval[], fps: number): number {
  const { clip, enter, leave } = piece;
  const local = clamp(frame - clip.start, 0, clip.duration);
  let level = clip.volume * fadeLevel(clip, local) * duckLevel(speech, frame, fps, clip.duck);
  if (enter) level *= crossfade(enter.kind, frame - clip.start, enter.after, enter.before);
  if (leave) level *= crossfade(leave.kind, clip.start + clip.duration - frame, leave.before, leave.after);
  return level;
}

/**
 * Rises from 0 to 1 while a clip comes in, or falls while it goes. `distance`
 * counts frames from the cut into the clip, `inside` and `outside` are the parts
 * of the transition on either side of that cut.
 */
function crossfade(kind: TransitionWindow['kind'], distance: number, inside: number, outside: number): number {
  if (kind === 'white') return 1;
  // Black silences both clips at the cut. The others keep the loudness even while both are heard.
  if (kind === 'black') return clamp(distance / Math.max(1, inside), 0, 1);
  return Math.sin((clamp((distance + outside) / (inside + outside), 0, 1) * Math.PI) / 2);
}

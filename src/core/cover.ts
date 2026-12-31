import { captionCues } from './captions.ts';
import { clipEnd, documentDuration, isVisualClip, type ProjectDocument } from './document.ts';
import type { Part } from './scene.ts';
import { mainTrack } from './tracks.ts';

/** Seconds that a moment has to last. */
const SHORTEST = 0.25;

/**
 * Frames that could stand for a film: one from each of `count` equal parts of
 * it, in the middle of a shot and while no words are on the screen.
 */
export function coverFrames(document: ProjectDocument, count: number): number[] {
  const { captions, settings, tracks } = document;
  const clips = mainTrack(document).clips.filter(isVisualClip);
  const changeAt = (frame: number) => clips.find(({ start }) => start === frame)?.transition?.duration ?? 0;
  const shots = clips
    .filter(({ kind }) => kind !== 'text')
    .map((clip) => ({ from: clip.start + changeAt(clip.start), until: clipEnd(clip) - changeAt(clipEnd(clip)) }));
  const titles = tracks.flatMap((track) =>
    track.hidden ? [] : track.clips.filter(({ kind }) => kind === 'text').map((clip) => ({ from: clip.start, until: clipEnd(clip) })),
  );
  const spoken = captions && !captions.hidden ? captionCues(document).map(({ from, to }) => ({ from, until: to })) : [];
  const calm = [...titles, ...spoken].reduce(without, shots);

  const length = documentDuration(document) / count;
  const parts = Array.from({ length: count }, (_, index) => ({ from: index * length, until: (index + 1) * length }));
  const best = parts.flatMap((part) => {
    const moments = calm
      .map(({ from, until }) => ({ from: Math.max(from, part.from), until: Math.min(until, part.until) }))
      .filter(({ from, until }) => until - from >= SHORTEST * settings.fps);
    return moments.toSorted((a, b) => lengthOf(b) - lengthOf(a)).slice(0, 1);
  });
  // With words all the time, a picture with words has to do.
  return (best.length > 0 ? best : parts).map(({ from, until }) => Math.floor((from + until) / 2));
}

const lengthOf = ({ from, until }: Part): number => until - from;

const without = (stretches: Part[], taken: Part): Part[] =>
  stretches
    .flatMap(({ from, until }) => [
      { from, until: Math.min(until, taken.from) },
      { from: Math.max(from, taken.until), until },
    ])
    .filter(({ from, until }) => until > from);

import {
  clipEnd,
  createTrack,
  isPlayingClip,
  isVisualClip,
  laneOf,
  type Clip,
  type ProjectDocument,
  type Track,
} from './document.ts';
import { shiftEffects, shiftMotion } from './motion.ts';
import { clamp } from './time.ts';

/** Where clips lie, and what has to hold between them. */

export interface ClipLocation {
  track: Track;
  trackIndex: number;
  clip: Clip;
  clipIndex: number;
}

export function locateClip(document: ProjectDocument, clipId: string): ClipLocation | null {
  for (const [trackIndex, track] of document.tracks.entries()) {
    const clipIndex = track.clips.findIndex((clip) => clip.id === clipId);
    const clip = track.clips[clipIndex];
    if (clip) return { track, trackIndex, clip, clipIndex };
  }
  return null;
}

export function mainTrack(document: ProjectDocument): Track {
  const main = document.tracks.findLast((track) => track.kind === 'video');
  if (!main) throw new Error('document has no video track');
  return main;
}

/** True for the track whose clips are kept back to back. */
export function isMagnetic(document: ProjectDocument, track: Track): boolean {
  return document.settings.magnet && track.id === mainTrack(document).id;
}

/** Lays clips back to back in array order. */
export function packClips(clips: Clip[]): Clip[] {
  let cursor = 0;
  let changed = false;
  const packed = clips.map((clip) => {
    const start = cursor;
    cursor += clip.duration;
    if (clip.start === start) return clip;
    changed = true;
    return { ...clip, start };
  });
  return changed ? packed : clips;
}

/** The start closest to `desired` where `duration` frames fit between the clips. */
export function nearestFreeStart(clips: Clip[], desired: number, duration: number): number {
  let best = Number.POSITIVE_INFINITY;
  let gapStart = 0;
  const consider = (gapEnd: number) => {
    if (gapEnd - gapStart < duration) return;
    const candidate = clamp(desired, gapStart, gapEnd - duration);
    if (Math.abs(candidate - desired) < Math.abs(best - desired)) best = candidate;
  };
  for (const clip of clips) {
    consider(clip.start);
    gapStart = clipEnd(clip);
  }
  consider(Number.POSITIVE_INFINITY);
  return best;
}

export function isFree(clips: Clip[], start: number, duration: number): boolean {
  return clips.every((clip) => clipEnd(clip) <= start || clip.start >= start + duration);
}

export function insertByStart(clips: Clip[], clip: Clip): Clip[] {
  const index = clips.findIndex((other) => other.start >= clip.start);
  return index === -1 ? [...clips, clip] : clips.toSpliced(index, 0, clip);
}

export function clampFades<T extends Clip>(clip: T): T {
  const fadeIn = Math.min(clip.fadeIn, clip.duration);
  const fadeOut = Math.min(clip.fadeOut, clip.duration - fadeIn);
  return fadeIn === clip.fadeIn && fadeOut === clip.fadeOut ? clip : { ...clip, fadeIn, fadeOut };
}

/**
 * What is timed from the start of a clip stays on the same frames of the picture
 * when that start moves by `offset`.
 */
export function shiftStart<T extends Clip>(clip: T, offset: number): T {
  const next = { ...clip };
  if (isPlayingClip(next)) next.sourceStart = Math.max(0, next.sourceStart + offset * next.speed);
  if (isVisualClip(next)) next.motion = shiftMotion(next.motion, offset);
  if (next.kind === 'video' || next.kind === 'image') next.effects = shiftEffects(next.effects, offset);
  return next;
}

/** Closes the gaps of the magnetic track. Tracks other than the main one disappear when they become empty. */
export function tidyTracks(document: ProjectDocument): ProjectDocument {
  const main = mainTrack(document);
  let changed = false;
  const tracks: Track[] = [];
  for (const track of document.tracks) {
    if (track.id === main.id) {
      const clips = document.settings.magnet ? packClips(track.clips) : track.clips;
      if (clips !== track.clips) changed = true;
      tracks.push(clips === track.clips ? track : { ...track, clips });
    } else if (track.clips.length > 0) {
      tracks.push(track);
    } else {
      changed = true;
    }
  }
  return changed ? { ...document, tracks } : document;
}

export function replaceTrack(document: ProjectDocument, trackId: string, change: (track: Track) => Track): ProjectDocument {
  return { ...document, tracks: document.tracks.map((track) => (track.id === trackId ? change(track) : track)) };
}

/** New overlay tracks go on top, new audio tracks at the bottom. */
export function addTrackWith(document: ProjectDocument, clip: Clip, settings?: Pick<Track, 'muted' | 'hidden'>): ProjectDocument {
  const track = { ...createTrack(laneOf(clip)), ...settings, clips: [clip] };
  return {
    ...document,
    tracks: track.kind === 'video' ? [track, ...document.tracks] : [...document.tracks, track],
  };
}

/** Puts a clip at exactly its start, on the first secondary track with room. */
export function placeInLane(document: ProjectDocument, clip: Clip): ProjectDocument {
  const main = mainTrack(document);
  const lane = document.tracks.filter((track) => track.kind === laneOf(clip) && track.id !== main.id);
  // Overlays fill the track nearest to the main one first.
  return placeOnFirstFree(document, clip, laneOf(clip) === 'video' ? lane.toReversed() : lane);
}

/** Puts a clip that has no room on its own track on another one, where it is seen and heard as before. */
export function placeBeside(document: ProjectDocument, clip: Clip, trackId: string): ProjectDocument {
  const index = document.tracks.findIndex(({ id }) => id === trackId);
  const { kind, muted, hidden } = document.tracks[index]!;
  // A picture must not end up behind the ones that it was in front of.
  const others = kind === 'video' ? document.tracks.slice(0, index).toReversed() : document.tracks.filter((track) => track.kind === kind);
  return placeOnFirstFree(document, clip, others.filter((track) => track.muted === muted && track.hidden === hidden), { muted, hidden });
}

function placeOnFirstFree(document: ProjectDocument, clip: Clip, tracks: Track[], settings?: Pick<Track, 'muted' | 'hidden'>): ProjectDocument {
  const track = tracks.find(({ clips }) => isFree(clips, clip.start, clip.duration));
  return track
    ? replaceTrack(document, track.id, () => ({ ...track, clips: insertByStart(track.clips, clip) }))
    : addTrackWith(document, clip, settings);
}

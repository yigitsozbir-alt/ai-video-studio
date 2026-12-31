import type { MediaMap } from './asset.ts';
import { captionCues, type Cue } from './captions.ts';
import {
  assetOf,
  documentDuration,
  isPlayingClip,
  isVisualClip,
  type CaptionStyle,
  type Clip,
  type Look,
  type ProjectDocument,
  type VisualClip,
} from './document.ts';
import { stableId } from './ids.ts';
import { handlesOf } from './source-time.ts';
import { mainTrack } from './tracks.ts';
import { piecesOf, type Piece } from './transition.ts';

/** Frames of the timeline, up to but without the last one. */
export interface Part {
  from: number;
  until: number;
}

export interface ScenePiece<C extends VisualClip = VisualClip> extends Piece<C> {
  /** On the main track, whose transitions cover what is below. */
  isMain: boolean;
}

/**
 * Everything that is seen of a film or of a part of it, with times that count
 * from its first frame. The composition gets nothing else to draw, so two parts
 * with equal scenes look the same, wherever in a film they lie.
 */
export interface Scene extends Pick<ProjectDocument['settings'], 'aspect' | 'background' | 'fps' | 'language'> {
  /** Frames. */
  length: number;
  look: Look | null;
  /** From the bottom to the top. */
  pieces: ScenePiece[];
  captions: { style: CaptionStyle; cues: Cue[] } | null;
}

export function sceneOf(
  document: ProjectDocument,
  media: MediaMap,
  { from, until }: Part = { from: 0, until: documentDuration(document) },
): Scene {
  const { captions, look, settings, tracks } = document;
  const { aspect, background, fps, language } = settings;
  const main = mainTrack(document);
  const pieces = tracks
    .filter((track) => track.kind === 'video' && !track.hidden)
    // Tracks are listed from top to bottom.
    .toReversed()
    .flatMap((track) =>
      piecesOf(track.clips.filter(isVisualClip), (clip) => handlesOf(clip, media, fps)).map((piece) => ({
        ...piece,
        isMain: track === main,
      })),
    )
    .filter((piece) => piece.from < until && piece.until > from)
    .map((piece) => ({
      ...piece,
      ...{ from: piece.from - from, until: piece.until - from },
      clip: { ...withoutSound(piece.clip), start: piece.clip.start - from },
    }));
  const cues = captions && !captions.hidden ? captionCues(document).filter((cue) => cue.from < until && cue.to > from) : [];
  return {
    ...{ aspect, background, fps, language, look, pieces },
    length: until - from,
    captions: captions && cues.length > 0 ? { style: captions.style, cues: cues.map((cue) => shiftCue(cue, -from)) } : null,
  };
}

/** A louder or a quieter clip looks the same. */
function withoutSound<C extends VisualClip>(clip: C): C {
  if (clip.kind === 'text') return clip;
  return { ...clip, volume: 1, muted: true, ...(clip.kind === 'video' ? { duck: 1 } : {}) };
}

const shiftCue = (cue: Cue, by: number): Cue => ({
  ...cue,
  ...{ from: cue.from + by, to: cue.to + by },
  words: cue.words.map((word) => ({ ...word, from: word.from + by, to: word.to + by })),
});

/** Seconds. Every part costs a moment of its own, and the smallest change costs a whole one. */
const SHORTEST = 4;
const LONGEST = 12;
/** A long shot can be divided once in so many seconds. */
const STEP = 4;

/**
 * Divides a film into parts that are drawn on their own: several at the same
 * time, and after a change only those that look different from before.
 *
 * Parts begin at cuts. Which of them is decided by what is shown there and not
 * by the time, so soon after a scene that came or went the parts are the same
 * as before.
 */
export function partsOf(document: ProjectDocument): Part[] {
  const { fps } = document.settings;
  const places = mainTrack(document).clips.flatMap((clip) =>
    Array.from({ length: Math.ceil(clip.duration / (STEP * fps)) }, (_, index) => ({
      at: clip.start + index * STEP * fps,
      rank: rankOf(clip, index),
    })),
  );
  const end = documentDuration(document);
  const parts: Part[] = [];
  for (let from = 0; from < end; from = parts.at(-1)!.until) {
    const latest = from + LONGEST * fps;
    const near = places.filter(({ at }) => at >= from + SHORTEST * fps && at <= latest);
    const best = near.toSorted((a, b) => (a.rank < b.rank ? -1 : 1))[0];
    parts.push({ from, until: end <= latest ? end : (best?.at ?? latest) });
  }
  return parts;
}

const rankOf = (clip: Clip, index: number): string =>
  stableId(`${assetOf(clip) ?? clip.id}/${isPlayingClip(clip) ? clip.sourceStart : ''}/${index}`);

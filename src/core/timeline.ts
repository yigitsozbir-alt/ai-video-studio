import type { MediaInfo, MediaMap } from './asset.ts';
import { retimeLine } from './captions.ts';
import {
  ASPECT_RATIOS,
  ASPECT_RATIO_IDS,
  assetOf,
  clipEnd,
  createTrack,
  DEFAULT_CAPTION_STYLE,
  DEFAULT_LAYOUT,
  DEFAULT_TEXT_STYLE,
  documentDuration,
  isPlayingClip,
  isVisualClip,
  laneOf,
  MAX_OFFSET,
  MAX_SCALE,
  MAX_SPEED,
  MAX_VOLUME,
  MIN_SCALE,
  MIN_SPEED,
  NEUTRAL_COLOR,
  NEUTRAL_LOOK,
  type AspectRatio,
  type AudioClip,
  type Captions,
  type CaptionStyle,
  type Clip,
  type ClipEffect,
  type ClipLayout,
  type ColorCorrection,
  type FrameRate,
  type Look,
  type MediaClip,
  type Motion,
  type Pane,
  type ProjectDocument,
  type ProjectSettings,
  type TextClip,
  type TextStyle,
  type Track,
  type Transition,
  type VideoClip,
} from './document.ts';
import { createId } from './ids.ts';
import { shiftEffects, shiftMotion, stretchEffects, stretchMotion, withEffect } from './motion.ts';
import { handlesOf, longestDuration } from './source-time.ts';
import { clamp, sourceFrameCount } from './time.ts';

/**
 * Every edit is a pure function from document to document. Unchanged parts keep
 * their identity, and an edit that changes nothing returns the same object, so
 * callers can compare by reference.
 */

const IMAGE_SECONDS = 5;
const TITLE_SECONDS = 3;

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

function hasPictures(document: ProjectDocument): boolean {
  return document.tracks.some((track) => track.clips.some((clip) => clip.kind === 'video' || clip.kind === 'image'));
}

/* ------------------------------------------------------------------ */
/* Placement helpers                                                   */
/* ------------------------------------------------------------------ */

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

function isFree(clips: Clip[], start: number, duration: number): boolean {
  return clips.every((clip) => clipEnd(clip) <= start || clip.start >= start + duration);
}

function insertByStart(clips: Clip[], clip: Clip): Clip[] {
  const index = clips.findIndex((other) => other.start >= clip.start);
  return index === -1 ? [...clips, clip] : clips.toSpliced(index, 0, clip);
}

function clampFades<T extends Clip>(clip: T): T {
  const fadeIn = Math.min(clip.fadeIn, clip.duration);
  const fadeOut = Math.min(clip.fadeOut, clip.duration - fadeIn);
  return fadeIn === clip.fadeIn && fadeOut === clip.fadeOut ? clip : { ...clip, fadeIn, fadeOut };
}

/**
 * What is timed from the start of a clip stays on the same frames of the picture
 * when that start moves by `offset`.
 */
function shiftStart<T extends Clip>(clip: T, offset: number): T {
  const next = { ...clip };
  if (isPlayingClip(next)) next.sourceStart = Math.max(0, next.sourceStart + offset * next.speed);
  if (isVisualClip(next)) next.motion = shiftMotion(next.motion, offset);
  if (next.kind === 'video' || next.kind === 'image') next.effects = shiftEffects(next.effects, offset);
  return next;
}

/**
 * Restores the rules that hold between edits: the magnetic track has no gaps,
 * and tracks other than the main one disappear when they become empty.
 */
export function settle(document: ProjectDocument): ProjectDocument {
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

function replaceTrack(document: ProjectDocument, trackId: string, change: (track: Track) => Track): ProjectDocument {
  return { ...document, tracks: document.tracks.map((track) => (track.id === trackId ? change(track) : track)) };
}

/** New overlay tracks go on top, new audio tracks at the bottom. */
function addTrackWith(document: ProjectDocument, clip: Clip): ProjectDocument {
  const track = { ...createTrack(laneOf(clip)), clips: [clip] };
  return {
    ...document,
    tracks: track.kind === 'video' ? [track, ...document.tracks] : [...document.tracks, track],
  };
}

/**
 * Where a clip lands. `trackId: null` asks for a new track. The start is a wish:
 * clips never overlap, so the nearest free position is used.
 */
export interface Target {
  trackId: string | null;
  start: number;
}

export function placeClip(document: ProjectDocument, clip: Clip, target: Target): ProjectDocument {
  const start = Math.max(0, Math.round(target.start));
  const track = document.tracks.find((candidate) => candidate.id === target.trackId);
  if (!track || track.kind !== laneOf(clip)) {
    return settle(addTrackWith(document, { ...clip, start }));
  }
  if (isMagnetic(document, track)) {
    const clips = packClips(track.clips);
    const index = clips.filter((other) => other.start + other.duration / 2 < start).length;
    return settle(
      replaceTrack(document, track.id, () => ({ ...track, clips: clips.toSpliced(index, 0, { ...clip, start }) })),
    );
  }
  const free = nearestFreeStart(track.clips, start, clip.duration);
  return settle(
    replaceTrack(document, track.id, () => ({ ...track, clips: insertByStart(track.clips, { ...clip, start: free }) })),
  );
}

/* ------------------------------------------------------------------ */
/* Adding media                                                        */
/* ------------------------------------------------------------------ */

export function createClip(assetId: string, info: MediaInfo, fps: number): MediaClip {
  const base = {
    id: createId(),
    assetId,
    start: 0,
    duration: info.kind === 'image' ? IMAGE_SECONDS * fps : sourceFrameCount(info.duration, fps),
    sourceStart: 0,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
  };
  const picture = {
    layout: { ...DEFAULT_LAYOUT },
    motion: null,
    transition: null,
    pane: null,
    color: null,
    effects: [],
  };
  if (info.kind === 'image') return { kind: 'image', ...base, ...picture };
  const playback = { speed: 1, duck: 1 };
  return info.kind === 'audio'
    ? { kind: 'audio', ...base, ...playback }
    : { kind: 'video', ...base, ...playback, ...picture };
}

export function createTitle(text: string, fps: number, change: Partial<Omit<TextClip, 'kind' | 'text'>> = {}): TextClip {
  return {
    kind: 'text',
    id: createId(),
    start: 0,
    duration: TITLE_SECONDS * fps,
    fadeIn: 0,
    fadeOut: 0,
    layout: { ...DEFAULT_LAYOUT },
    motion: null,
    transition: null,
    text,
    style: { ...DEFAULT_TEXT_STYLE },
    animation: 'rise',
    ...change,
  };
}

/** Adds a title at the playhead, on top of the picture. It does not make the video longer. */
export function addTitle(document: ProjectDocument, text: string, at: number): AddResult {
  const { fps } = document.settings;
  const end = documentDuration(document) || Number.POSITIVE_INFINITY;
  const length = TITLE_SECONDS * fps;
  // In the last second nobody could read it, so there it starts earlier.
  const start = Math.max(0, end - at < fps ? end - length : Math.round(at));
  const duration = Math.min(length, end - start);
  const clip = createTitle(text, fps, { start, duration, fadeOut: Math.min(duration, Math.round(fps * 0.3)) });
  return { document: placeInLane(document, clip), clipId: clip.id };
}

function closestAspect(width: number, height: number): AspectRatio {
  const distance = (id: AspectRatio) =>
    Math.abs(Math.log(ASPECT_RATIOS[id].width / ASPECT_RATIOS[id].height) - Math.log(width / height));
  // Few want a film in 4:3, so it takes a picture of exactly that shape.
  const usual = ASPECT_RATIO_IDS.filter((id) => id !== '4:3' || distance(id) < 0.03);
  return usual.reduce((best, id) => (distance(id) < distance(best) ? id : best));
}

/** 50 and 60 fps sources map to half their rate, which halves export time. */
function closestFrameRate(fps: number): FrameRate {
  const single = fps > 31 ? fps / 2 : fps;
  return ([24, 25, 30] as const).reduce((best, rate) =>
    Math.abs(rate - single) < Math.abs(best - single) ? rate : best,
  );
}

/** Lets the first picture decide the format, unless the user already chose one. */
function adoptFormat(document: ProjectDocument, info: MediaInfo, media: MediaMap): ProjectDocument {
  if (!document.settings.autoFormat || hasPictures(document) || info.width === 0 || info.height === 0) {
    return document;
  }
  const withAspect = {
    ...document,
    settings: { ...document.settings, aspect: closestAspect(info.width, info.height) },
  };
  return info.kind === 'video' && info.fps > 0
    ? changeFrameRate(withAspect, closestFrameRate(info.fps), media)
    : withAspect;
}

export interface AddResult {
  document: ProjectDocument;
  clipId: string;
}

/**
 * Adds an asset where a user would expect it without choosing a place: pictures
 * go to the end of the main track, sound starts at the playhead.
 */
export function addAsset(
  document: ProjectDocument,
  assetId: string,
  media: MediaMap,
  options: { at: number; overlay?: boolean },
): AddResult | null {
  const info = media[assetId];
  if (!info) return null;
  const at = Math.max(0, Math.round(options.at));

  if (info.kind === 'audio') {
    const clip = createClip(assetId, info, document.settings.fps);
    // Music is usually longer than the video. Cut it where the picture ends.
    const pictureEnd = Math.max(
      0,
      ...document.tracks.filter((track) => track.kind === 'video').flatMap((track) => track.clips.map(clipEnd)),
    );
    if (at < pictureEnd) clip.duration = Math.min(clip.duration, pictureEnd - at);
    return { document: placeInLane(document, { ...clip, start: at }), clipId: clip.id };
  }

  const prepared = adoptFormat(document, info, media);
  const clip = createClip(assetId, info, prepared.settings.fps);
  if (options.overlay && hasPictures(prepared)) {
    return { document: placeInLane(prepared, { ...clip, start: at }), clipId: clip.id };
  }
  const main = mainTrack(prepared);
  const end = main.clips.reduce((latest, other) => Math.max(latest, clipEnd(other)), 0);
  return {
    document: settle(
      replaceTrack(prepared, main.id, (track) => ({ ...track, clips: [...track.clips, { ...clip, start: end }] })),
    ),
    clipId: clip.id,
  };
}

/** Puts a clip at exactly its start, on the first secondary track with room. */
function placeInLane(document: ProjectDocument, clip: Clip): ProjectDocument {
  const main = mainTrack(document);
  const lane = document.tracks.filter((track) => track.kind === laneOf(clip) && track.id !== main.id);
  // Overlays fill the track nearest to the main one first.
  const candidates = laneOf(clip) === 'video' ? lane.toReversed() : lane;
  const track = candidates.find((candidate) => isFree(candidate.clips, clip.start, clip.duration));
  return track
    ? replaceTrack(document, track.id, () => ({ ...track, clips: insertByStart(track.clips, clip) }))
    : addTrackWith(document, clip);
}

/** Adds an asset at a place the user pointed at. */
export function addAssetAt(
  document: ProjectDocument,
  assetId: string,
  media: MediaMap,
  target: Target,
): AddResult | null {
  const info = media[assetId];
  if (!info) return null;
  const prepared = info.kind === 'audio' ? document : adoptFormat(document, info, media);
  const clip = createClip(assetId, info, prepared.settings.fps);
  return { document: placeClip(prepared, clip, target), clipId: clip.id };
}

/* ------------------------------------------------------------------ */
/* Editing clips                                                       */
/* ------------------------------------------------------------------ */

export function moveClip(document: ProjectDocument, clipId: string, target: Target): ProjectDocument {
  const located = locateClip(document, clipId);
  if (!located) return document;
  const { track, clip } = located;
  // A clip that is alone on the outermost track already has a track of its own.
  const outermost = track.kind === 'video' ? document.tracks[0] : document.tracks.at(-1);
  if (target.trackId === null && track.clips.length === 1 && track === outermost && track !== mainTrack(document)) {
    target = { ...target, trackId: track.id };
  }
  const without = replaceTrack(document, track.id, () => ({
    ...track,
    clips: track.clips.filter((other) => other.id !== clipId),
  }));
  const moved = placeClip(without, clip, target);
  const landed = locateClip(moved, clipId);
  const isUnchanged =
    landed !== null &&
    landed.track.id === track.id &&
    landed.clip.start === clip.start &&
    landed.clipIndex === located.clipIndex;
  return isUnchanged ? document : moved;
}

export type Edge = 'start' | 'end';

/**
 * Drags one edge of a clip to `frame`. The other edge stays where it is.
 *
 * On the magnetic track the result may overlap a neighbour until `settle` packs
 * it, so the editor can keep the handle under the pointer while dragging and
 * close the gap on release.
 */
export function trimClip(
  document: ProjectDocument,
  clipId: string,
  edge: Edge,
  frame: number,
  media: MediaMap,
): ProjectDocument {
  const located = locateClip(document, clipId);
  if (!located) return document;
  const { track, clip, clipIndex } = located;
  const magnetic = isMagnetic(document, track);
  const handles = handlesOf(clip, media, document.settings.fps);
  const wanted = Math.round(frame);
  let next: Clip;

  if (edge === 'end') {
    const following = magnetic ? undefined : track.clips[clipIndex + 1];
    const longest = clipEnd(clip) + handles.after;
    const end = clamp(wanted, clip.start + 1, Math.min(longest, following?.start ?? Number.POSITIVE_INFINITY));
    next = { ...clip, duration: end - clip.start };
  } else {
    const previous = magnetic ? undefined : track.clips[clipIndex - 1];
    const trackLimit = magnetic ? Number.NEGATIVE_INFINITY : previous ? clipEnd(previous) : 0;
    const start = clamp(wanted, Math.max(clip.start - handles.before, trackLimit), clipEnd(clip) - 1);
    next = shiftStart({ ...clip, start, duration: clipEnd(clip) - start }, start - clip.start);
  }
  if (next.start === clip.start && next.duration === clip.duration) return document;
  const clips = track.clips.with(clipIndex, clampFades(next));
  return replaceTrack(document, track.id, () => ({ ...track, clips }));
}

export function canSplit(clip: Clip, frame: number): boolean {
  return frame > clip.start && frame < clipEnd(clip);
}

export interface SplitResult {
  document: ProjectDocument;
  /** The part that begins at the cut. */
  rightId: string;
}

export function splitClip(document: ProjectDocument, clipId: string, frame: number): SplitResult | null {
  const located = locateClip(document, clipId);
  const cut = Math.round(frame);
  if (!located || !canSplit(located.clip, cut)) return null;
  const { track, clip, clipIndex } = located;
  const offset = cut - clip.start;
  const left = clampFades({ ...clip, duration: offset, fadeOut: 0 });
  const right = clampFades(
    withoutTransition(
      shiftStart({ ...clip, id: createId(), start: cut, duration: clip.duration - offset, fadeIn: 0 }, offset),
    ),
  );
  return {
    document: replaceTrack(document, track.id, () => ({
      ...track,
      clips: track.clips.toSpliced(clipIndex, 1, left, right),
    })),
    rightId: right.id,
  };
}

/** A piece that did not come in with a transition before does not get one from its copy or its other half. */
function withoutTransition(clip: Clip): Clip {
  return isVisualClip(clip) && clip.transition ? { ...clip, transition: null } : clip;
}

/** Removes a clip. With `ripple`, later clips on the same track move up. */
export function removeClip(document: ProjectDocument, clipId: string, { ripple = false } = {}): ProjectDocument {
  const located = locateClip(document, clipId);
  if (!located) return document;
  const { track, clip, clipIndex } = located;
  const clips = track.clips
    .toSpliced(clipIndex, 1)
    .map((other, index) => (ripple && index >= clipIndex ? { ...other, start: other.start - clip.duration } : other));
  return settle(replaceTrack(document, track.id, () => ({ ...track, clips })));
}

/** Removes every clip that uses an asset, for when the asset itself is deleted. */
export function removeAssetClips(document: ProjectDocument, assetId: string): ProjectDocument {
  if (!usesAsset(document, assetId)) return document;
  const { captions } = document;
  return settle({
    ...document,
    captions: captions && { ...captions, lines: captions.lines.filter((line) => line.assetId !== assetId) },
    tracks: document.tracks.map((track) => ({
      ...track,
      clips: track.clips.filter((clip) => assetOf(clip) !== assetId),
    })),
  });
}

export function usesAsset(document: ProjectDocument, assetId: string): boolean {
  return (
    document.tracks.some((track) => track.clips.some((clip) => assetOf(clip) === assetId)) ||
    (document.captions?.lines.some((line) => line.assetId === assetId) ?? false)
  );
}

/** Places a copy right after the original, or in the nearest free space. */
export function duplicateClip(document: ProjectDocument, clipId: string): AddResult | null {
  const located = locateClip(document, clipId);
  if (!located) return null;
  const { track, clip, clipIndex } = located;
  const copy = withoutTransition({ ...clip, id: createId() });
  if (isMagnetic(document, track)) {
    const clips = track.clips.toSpliced(clipIndex + 1, 0, copy);
    return { document: settle(replaceTrack(document, track.id, () => ({ ...track, clips }))), clipId: copy.id };
  }
  return { document: placeClip(document, copy, { trackId: track.id, start: clipEnd(clip) }), clipId: copy.id };
}

/** Changes to one clip. What does not fit its kind is ignored. */
export interface ClipPatch {
  volume?: number;
  muted?: boolean;
  duck?: number;
  fadeIn?: number;
  fadeOut?: number;
  layout?: Partial<ClipLayout>;
  motion?: Motion | null;
  transition?: Transition | null;
  /** Null removes every correction. */
  color?: Partial<ColorCorrection> | null;
  /** Strength of all effects of a kind. */
  effect?: Pick<ClipEffect, 'kind' | 'amount'>;
  pane?: Pane | null;
  text?: string;
  style?: Partial<TextStyle>;
  animation?: TextClip['animation'];
}

export function updateClip(document: ProjectDocument, clipId: string, patch: ClipPatch): ProjectDocument {
  const located = locateClip(document, clipId);
  if (!located) return document;
  const { track, clip, clipIndex } = located;
  const next = structuredClone(clip);
  // The fade being edited yields to the other one, so neither jumps.
  if (patch.fadeIn !== undefined) next.fadeIn = clamp(Math.round(patch.fadeIn), 0, clip.duration - next.fadeOut);
  if (patch.fadeOut !== undefined) next.fadeOut = clamp(Math.round(patch.fadeOut), 0, clip.duration - next.fadeIn);
  if (next.kind !== 'text') {
    if (patch.volume !== undefined) next.volume = clamp(patch.volume, 0, MAX_VOLUME);
    if (patch.muted !== undefined) next.muted = patch.muted;
  }
  if (isPlayingClip(next) && patch.duck !== undefined) next.duck = clamp(patch.duck, 0, 1);
  if (isVisualClip(next)) {
    if (patch.layout) next.layout = clampLayout({ ...next.layout, ...patch.layout });
    if (patch.motion !== undefined) next.motion = patch.motion;
    if (patch.transition !== undefined) next.transition = patch.transition;
  }
  if (next.kind === 'video' || next.kind === 'image') {
    if (patch.color !== undefined) next.color = patch.color && tidyColor({ ...(next.color ?? NEUTRAL_COLOR), ...patch.color });
    if (patch.effect) next.effects = withEffect(next.effects, patch.effect.kind, patch.effect.amount);
    if (patch.pane !== undefined) next.pane = patch.pane;
  }
  if (next.kind === 'text') {
    if (patch.text !== undefined && patch.text.trim() !== '') next.text = patch.text.slice(0, 500);
    if (patch.style) next.style = { ...next.style, ...patch.style };
    if (patch.animation !== undefined) next.animation = patch.animation;
  }
  return replaceTrack(document, track.id, () => ({ ...track, clips: track.clips.with(clipIndex, next) }));
}

function clampLayout(layout: ClipLayout): ClipLayout {
  return {
    fit: layout.fit,
    scale: clamp(layout.scale, MIN_SCALE, MAX_SCALE),
    x: clamp(layout.x, -MAX_OFFSET, MAX_OFFSET),
    y: clamp(layout.y, -MAX_OFFSET, MAX_OFFSET),
    rotation: clamp(layout.rotation, -180, 180),
    opacity: clamp(layout.opacity, 0, 1),
  };
}

function clampColor<T extends ColorCorrection>(color: T): T {
  const next = { ...color };
  for (const key of Object.keys(NEUTRAL_COLOR) as (keyof ColorCorrection)[]) {
    const limit = key === 'exposure' ? 3 : 1;
    next[key] = clamp(next[key], -limit, limit) as T[keyof ColorCorrection];
  }
  return next;
}

/** Null when it changes nothing, so such clips are drawn without the extra work. */
function tidyColor(color: ColorCorrection): ColorCorrection | null {
  return Object.values(color).every((value) => value === 0) ? null : clampColor(color);
}

/** Changes the speed and keeps the part of the source that is shown, so the clip gets shorter or longer. */
export function setClipSpeed(
  document: ProjectDocument,
  clipId: string,
  speed: number,
  media: MediaMap,
): ProjectDocument {
  const located = locateClip(document, clipId);
  if (!located || !isPlayingClip(located.clip)) return document;
  const { track, clip, clipIndex } = located;
  const nextSpeed = clamp(speed, MIN_SPEED, MAX_SPEED);
  if (nextSpeed === clip.speed) return document;
  const ratio = clip.speed / nextSpeed;
  const wanted = Math.max(1, Math.round(clip.duration * ratio));
  const following = isMagnetic(document, track) ? undefined : track.clips[clipIndex + 1];
  const room = following ? following.start - clip.start : Number.POSITIVE_INFINITY;
  const next: Clip = { ...clip, speed: nextSpeed, duration: wanted };
  next.duration = Math.min(wanted, room, longestDuration(next, media, document.settings.fps));
  next.fadeIn = Math.round(clip.fadeIn * ratio);
  next.fadeOut = Math.round(clip.fadeOut * ratio);
  if (next.kind === 'video') {
    next.motion = stretchMotion(next.motion, ratio);
    next.effects = stretchEffects(next.effects, ratio);
  }
  return settle(
    replaceTrack(document, track.id, () => ({ ...track, clips: track.clips.with(clipIndex, clampFades(next)) })),
  );
}

/** Moves the sound of a video clip to an audio track, in sync with the picture. */
export function detachAudio(document: ProjectDocument, clipId: string, media: MediaMap): AddResult | null {
  const located = locateClip(document, clipId);
  if (!located || located.clip.kind !== 'video' || located.clip.muted) return null;
  const { clip } = located;
  if (!media[clip.assetId]?.hasAudio) return null;
  const audio: Clip = { ...soundOf(clip), id: createId() };
  return { document: placeInLane(updateClip(document, clipId, { muted: true }), audio), clipId: audio.id };
}

/** What is left of a video when only its sound is wanted. */
export function soundOf(clip: VideoClip): AudioClip {
  const { id, assetId, start, duration, sourceStart, volume, muted, fadeIn, fadeOut, speed, duck } = clip;
  return { kind: 'audio', id, assetId, start, duration, sourceStart, volume, muted, fadeIn, fadeOut, speed, duck };
}

/* ------------------------------------------------------------------ */
/* Look and captions                                                   */
/* ------------------------------------------------------------------ */

/** Null removes the look. */
export function updateLook(document: ProjectDocument, patch: Partial<Look> | null): ProjectDocument {
  if (patch === null) return document.look === null ? document : { ...document, look: null };
  return { ...document, look: clampColor({ ...(document.look ?? NEUTRAL_LOOK), ...patch }) };
}

export function updateCaptions(
  document: ProjectDocument,
  patch: { hidden?: boolean; style?: Partial<CaptionStyle>; lines?: Captions['lines'] },
): ProjectDocument {
  const current = document.captions ?? { hidden: false, style: DEFAULT_CAPTION_STYLE, lines: [] };
  return {
    ...document,
    captions: { ...current, ...patch, style: { ...current.style, ...patch.style } },
  };
}

/** Adds lines that are not there yet, in the style that the captions have already. */
export function addCaptionLines(document: ProjectDocument, { style, lines }: Pick<Captions, 'style' | 'lines'>): ProjectDocument {
  const current = document.captions ?? { hidden: false, style, lines: [] };
  const known = new Set(current.lines.map(({ id }) => id));
  const added = lines.filter(({ id }) => !known.has(id));
  return { ...document, captions: { ...current, hidden: false, lines: [...current.lines, ...added] } };
}

/** Changes the wording of a caption. An empty text removes the line. */
export function updateCaptionLine(document: ProjectDocument, lineId: string, text: string): ProjectDocument {
  const { captions } = document;
  const line = captions?.lines.find(({ id }) => id === lineId);
  const cleaned = text.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!captions || !line || line.text === cleaned) return document;
  return updateCaptions(document, {
    lines:
      cleaned === ''
        ? captions.lines.filter(({ id }) => id !== lineId)
        : captions.lines.map((other) => (other.id === lineId ? retimeLine(line, cleaned) : other)),
  });
}

/* ------------------------------------------------------------------ */
/* Tracks and settings                                                 */
/* ------------------------------------------------------------------ */

export function updateTrack(
  document: ProjectDocument,
  trackId: string,
  patch: Partial<Pick<Track, 'muted' | 'hidden'>>,
): ProjectDocument {
  return replaceTrack(document, trackId, (track) => ({ ...track, ...patch }));
}

export function updateSettings(
  document: ProjectDocument,
  patch: Partial<Pick<ProjectSettings, 'aspect' | 'background' | 'magnet'>>,
): ProjectDocument {
  const settings = { ...document.settings, ...patch };
  // Choosing a format by hand must not be undone by the next clip.
  if (patch.aspect) settings.autoFormat = false;
  return settle({ ...document, settings });
}

export function setFrameRate(document: ProjectDocument, fps: FrameRate, media: MediaMap): ProjectDocument {
  const changed = changeFrameRate(document, fps, media);
  return { ...changed, settings: { ...changed.settings, autoFormat: false } };
}

/**
 * Converts every position to another frame rate. Edges are rounded rather than
 * durations, so clips that touched still touch.
 */
function changeFrameRate(document: ProjectDocument, fps: FrameRate, media: MediaMap): ProjectDocument {
  if (fps === document.settings.fps) return document;
  const ratio = fps / document.settings.fps;
  const convert = (frames: number) => Math.round(frames * ratio);
  const tracks = document.tracks.map((track) => {
    let previousEnd = 0;
    const clips = track.clips.map((clip) => {
      const start = Math.max(previousEnd, convert(clip.start));
      const next: Clip = {
        ...clip,
        start,
        duration: Math.max(1, convert(clipEnd(clip)) - start),
        fadeIn: convert(clip.fadeIn),
        fadeOut: convert(clip.fadeOut),
      };
      if (isPlayingClip(next)) {
        next.sourceStart = convert(next.sourceStart);
        const info = media[next.assetId];
        if (info) {
          // Rounding may ask for one frame more than the source has.
          const total = sourceFrameCount(info.duration, fps);
          next.sourceStart = Math.min(next.sourceStart, Math.max(0, total - next.speed));
          next.duration = Math.min(next.duration, Math.max(1, Math.floor((total - next.sourceStart) / next.speed)));
        }
      }
      if (isVisualClip(next)) {
        next.motion = stretchMotion(next.motion, ratio);
        if (next.transition) {
          next.transition = { ...next.transition, duration: Math.max(2, convert(next.transition.duration)) };
        }
      }
      if (next.kind === 'video' || next.kind === 'image') next.effects = stretchEffects(next.effects, ratio);
      previousEnd = clipEnd(next);
      return clampFades(next);
    });
    return { ...track, clips };
  });
  return settle({ ...document, settings: { ...document.settings, fps }, tracks });
}

/* ------------------------------------------------------------------ */
/* Snapping                                                            */
/* ------------------------------------------------------------------ */

/** Frames worth snapping to: the beginning, the playhead and all clip edges. */
export function snapTargets(document: ProjectDocument, playhead: number, excludeClipId?: string): number[] {
  const targets = new Set([0, playhead]);
  for (const track of document.tracks) {
    for (const clip of track.clips) {
      if (clip.id === excludeClipId) continue;
      targets.add(clip.start);
      targets.add(clipEnd(clip));
    }
  }
  return [...targets];
}

export interface Snap {
  /** Correction to add to the dragged position. */
  delta: number;
  /** The frame the edge lines up with, for drawing a guide. */
  target: number;
}

/** Finds the smallest correction that brings one of `edges` onto a target. */
export function findSnap(edges: number[], targets: number[], tolerance: number): Snap | null {
  let best: Snap | null = null;
  for (const edge of edges) {
    for (const target of targets) {
      const delta = target - edge;
      if (Math.abs(delta) > tolerance) continue;
      if (best === null || Math.abs(delta) < Math.abs(best.delta)) best = { delta, target };
    }
  }
  return best;
}

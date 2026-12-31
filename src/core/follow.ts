import type { MediaMap } from './asset.ts';
import { clipEnd, isPlayingClip, isVisualClip, type AudioClip, type Clip, type ProjectDocument } from './document.ts';
import { createId, stableId } from './ids.ts';
import { hitOf } from './sound-effects.ts';
import { clipFrameAt, longestDuration, sourceFrameAt, speedOf } from './source-time.ts';
import { clamp } from './time.ts';
import { clampFades, locateClip, mainTrack, placeBeside, shiftStart, tidyTracks } from './tracks.ts';

/**
 * Keeps a film together while its main track changes.
 *
 * Without gaps on the main track, a change to one shot moves all that come after
 * it. What lies on the other tracks goes along: titles, pictures and effects stay
 * with the shot they belong to and leave together with it, and a voice stays in
 * sync with its picture. What runs on over several shots, such as music, keeps
 * its place in time. What ended together with the film still does.
 */

/** Seconds that a clip may reach over the edges of a shot and still belong to it alone. */
const OVERHANG = 1;
/** Seconds that a title stays at least, if its shot leaves room for that. */
const LEAST_TITLE = 1;
/** Seconds in which a sound goes that is cut off, and the largest part of it that this may take. */
const SOFT_END = { seconds: 1.5, part: 0.25 };

export interface Change {
  /** The film before the change. */
  before: ProjectDocument;
  /** Without it, no clip gets longer. */
  media?: MediaMap;
  /** The clip that was taken to another place. */
  movedId?: string;
}

/**
 * Restores the rules that hold between edits: the magnetic track has no gaps,
 * everything else follows it, and empty tracks disappear.
 */
export function settle(document: ProjectDocument, change?: Change): ProjectDocument {
  const tidy = tidyTracks(document);
  if (!change || !tidy.settings.magnet) return tidy;
  const [old, now] = [mainTrack(change.before).clips, mainTrack(tidy).clips];
  const isSame = old.length === now.length && old.every((clip, index) => clip.id === now[index]!.id && isSameTime(clip, now[index]!));
  return isSame ? tidy : new Following(document, tidy, change).run();
}

/** A clip of the main track before and after the change. */
interface Shot {
  was: Clip;
  /** Null when it was deleted. */
  is: Clip | null;
  /** True when it was taken to another place. */
  isMoved: boolean;
  /** Frames taken off the beginning of a still picture. For videos, the source tells. */
  head: number;
}

type KeptShot = Shot & { is: Clip };

const isKept = (shot: Shot): shot is KeptShot => shot.is !== null;
const isInPlace = (shot: Shot): shot is KeptShot => isKept(shot) && !shot.isMoved;

class Following {
  readonly #document: ProjectDocument;
  readonly #media: MediaMap;
  readonly #fps: number;
  readonly #movedId: string | undefined;
  /** The clips of the other tracks before the change. */
  readonly #before: ReadonlyMap<string, Clip>;
  readonly #shots: Shot[];
  /** Where the pictures ended, and where they end now. */
  readonly #end: number;
  readonly #newEnd: number;
  /** Where the last shot ends, also if it now lies on another track. */
  readonly #last: number;

  constructor(loose: ProjectDocument, tidy: ProjectDocument, { before, media = {}, movedId }: Change) {
    this.#document = tidy;
    this.#media = media;
    this.#fps = tidy.settings.fps;
    this.#movedId = movedId;
    const old = mainTrack(before);
    this.#before = new Map(before.tracks.filter((track) => track !== old).flatMap(({ clips }) => clips.map((clip) => [clip.id, clip])));
    this.#shots = old.clips.map((was): Shot => {
      const trimmed = locateClip(loose, was.id)?.clip;
      // Where the end stayed, somebody took hold of the start.
      const head = trimmed && clipEnd(trimmed) === clipEnd(was) ? trimmed.start - was.start : 0;
      return { was, is: locateClip(tidy, was.id)?.clip ?? null, isMoved: was.id === movedId, head };
    });
    this.#end = endOf(old.clips);
    this.#newEnd = endOf(mainTrack(tidy).clips);
    this.#last = Math.max(this.#newEnd, endOf(this.#shots.filter(isKept).map(({ is }) => is)));
  }

  run(): ProjectDocument {
    const main = mainTrack(this.#document);
    const displaced: Array<{ clip: Clip; trackId: string }> = [];
    const tracks = this.#document.tracks.map((track) => {
      if (track === main) return track;
      const placed = track.clips.flatMap((clip) => this.#follow(clip)).toSorted((a, b) => a.start - b.start);
      const clips = untangle(placed, this.#movedId, (clip) => displaced.push({ clip, trackId: track.id }));
      const isSame = clips.length === track.clips.length && clips.every((clip, index) => clip === track.clips[index]);
      return isSame ? track : { ...track, clips };
    });
    if (tracks.every((track, index) => track === this.#document.tracks[index])) return this.#document;
    return tidyTracks(displaced.reduce((document, { clip, trackId }) => placeBeside(document, clip, trackId), { ...this.#document, tracks }));
  }

  /** What becomes of a clip on another track. */
  #follow(clip: Clip): Clip[] {
    const before = this.#before.get(clip.id);
    // What is new, or was moved by the change itself, is where it belongs.
    if (!before || !isSameTime(before, clip)) return [clip];
    const ownPicture = clip.kind === 'audio' ? this.#followOwnPicture(clip) : null;
    const placed = ownPicture ?? this.#followShot(clip) ?? this.#stay(clip);
    return placed.length === 1 && isSameTime(placed[0]!, clip) ? [clip] : placed;
  }

  /* ---------------------------------------------------------------- */
  /* Moments                                                           */
  /* ---------------------------------------------------------------- */

  /** Where the picture is now that was at a frame, or where it would be if it were not cut off. */
  #pictureAt({ was, is, head }: KeptShot, frame: number): number {
    const offset = frame - was.start;
    const now = isPlayingClip(was) && isPlayingClip(is) ? clipFrameAt(is, sourceFrameAt(was, offset)) : offset - head;
    return is.start + Math.round(now);
  }

  /** Where a moment of a shot is now. Outside of the shot, the distance to it stays the same. */
  #along(shot: KeptShot, frame: number): number {
    const { was, is } = shot;
    if (frame <= was.start) return is.start - (was.start - frame);
    if (frame >= clipEnd(was)) return clipEnd(is) + (frame - clipEnd(was));
    return clamp(this.#pictureAt(shot, frame), is.start, clipEnd(is));
  }

  /** True where a shot begins or ends. What starts or ends there does so because of the cut. */
  #isCut(frame: number, edge: 'start' | 'end'): boolean {
    return this.#shots.some(({ was }) => frame === (edge === 'start' ? was.start : clipEnd(was)));
  }

  /** Where a moment of the film is now. When its shot is gone, this is the cut that is left there. */
  #inTime(frame: number, edge: 'start' | 'end'): number {
    // Without any picture, there is nothing left to follow.
    if (this.#newEnd === 0) return frame;
    if (frame > this.#end || (frame === this.#end && edge === 'start')) return this.#newEnd + (frame - this.#end);
    // At a cut, something starts with the shot behind it and ends with the one before it.
    const index = this.#shots.findLastIndex(({ was }) => (edge === 'start' ? was.start <= frame : was.start < frame));
    const shot = this.#shots[index];
    if (shot && isInPlace(shot) && frame <= clipEnd(shot.was)) return this.#along(shot, frame);
    const previous = this.#shots.slice(0, index + 1).findLast(isInPlace);
    return previous ? clipEnd(previous.is) : 0;
  }

  /* ---------------------------------------------------------------- */
  /* The sound of a shot                                               */
  /* ---------------------------------------------------------------- */

  /** For sound that was recorded together with a picture of the film. Null for all other sound. */
  #followOwnPicture(clip: AudioClip): Clip[] | null {
    const beside = this.#shots.filter(({ was }) => isInSync(clip, was));
    const below = beside.filter(({ was }) => overlap(clip, was) > 0);
    if (below.length > 0) return this.#keepWords(clip, below);
    const [shot] = beside;
    // Ahead of its picture it ends at the cut, and after it, it begins there.
    if (shot) return isKept(shot) ? this.#sync(clip, shot, this.#along(shot, clip.start), this.#along(shot, clipEnd(clip))) : [];
    const paced = this.#shots.filter(({ was }) => isAtOwnPace(clip, was)).toSorted((a, b) => delayOf(clip, a.was) - delayOf(clip, b.was))[0];
    return paced ? this.#keepPace(clip, paced) : null;
  }

  /** What is heard together with its picture stays in sync, and nothing of it is lost. */
  #keepWords(clip: AudioClip, shots: Shot[]): Clip[] {
    if (!shots.some(isKept)) {
      // Somebody took it out of the picture, so it is wanted without it.
      const isDetached = shots.some(({ was }) => isPlayingClip(was) && was.muted);
      return isDetached ? [{ ...clip, start: this.#inTime(clip.start, 'start') }] : [];
    }
    // Below several shots of one take it is cut like them, so every part stays with its own picture.
    const parts = shots.flatMap((shot, index) => {
      if (!isKept(shot)) return [];
      const next = shots[index + 1];
      const from = index === 0 ? clip.start : shot.was.start;
      const to = next ? next.was.start : clipEnd(clip);
      const part = clampFades({
        ...shiftStart(clip, from - clip.start),
        ...{ start: from, duration: to - from },
        ...{ fadeIn: index === 0 ? clip.fadeIn : 0, fadeOut: next ? 0 : clip.fadeOut },
      });
      const start = index === 0 ? this.#pictureAt(shot, from) : shot.is.start;
      const cut = shot.isMoved ? clipEnd(shot.is) : this.#inTime(to, 'end');
      return this.#sync(part, shot, start, next ? cut : this.#pictureAt(shot, to)).map((placed) => ({ placed, shotId: shot.was.id }));
    });

    const joined: typeof parts = [];
    for (const part of parts.toSorted((a, b) => a.placed.start - b.placed.start)) {
      const previous = joined.at(-1);
      if (previous && goesOn(previous.placed, part.placed)) {
        const { duration, fadeOut } = part.placed;
        previous.placed = { ...previous.placed, duration: previous.placed.duration + duration, fadeOut };
      } else {
        joined.push({ ...part });
      }
    }
    // A part that could be taken for the whole must not be followed as such a second time.
    const keepsId = (index: number, placed: Clip) => index === 0 && (joined.length === 1 || !isSameTime(placed, clip));
    return joined.map(({ placed, shotId }, index) => (keepsId(index, placed) ? placed : { ...placed, id: this.#idFor(clip.id, shotId) }));
  }

  /** The sound of a slow or fast shot at a speed of its own lasts as long as the picture, around the same moment. */
  #keepPace(clip: AudioClip, shot: Shot): Clip[] {
    if (!isKept(shot)) return [];
    const { was, is } = shot;
    const start = this.#along(shot, clip.start);
    const later = middleOf(is) - middleOf(was) - (is.start - start + is.duration / 2 - (was.start - clip.start + was.duration / 2)) * clip.speed;
    return this.#put(clip, start, this.#along(shot, clipEnd(clip)), { speed: clip.speed, sourceStart: Math.max(0, clip.sourceStart + later) });
  }

  /** Puts a sound between two frames, so that it is heard there together with its picture. */
  #sync(clip: AudioClip, { was, is }: KeptShot, start: number, end: number): Clip[] {
    if (!isPlayingClip(was) || !isPlayingClip(is)) return [];
    const drift = clip.sourceStart - sourceFrameAt(was, clip.start - was.start);
    return this.#put(clip, start, end, { speed: is.speed, sourceStart: sourceFrameAt(is, start - is.start) + drift });
  }

  /** The same one for the same cut, so what is shown while somebody drags is not made anew with every move. */
  #idFor(clipId: string, shotId: string): string {
    const id = stableId(`${clipId}/${shotId}`);
    return this.#before.has(id) ? createId() : id;
  }

  /* ---------------------------------------------------------------- */
  /* Everything else                                                   */
  /* ---------------------------------------------------------------- */

  /** For what lies on one shot. Null for what runs on over several of them. */
  #followShot(clip: Clip): Clip[] | null {
    const lead = leadOf(clip, this.#fps);
    const shot = lead === null ? this.#shotBelow(clip) : this.#shotAt(clip.start + lead);
    if (!shot) return null;
    if (!isKept(shot)) return [];
    const { was, is } = shot;

    if (lead !== null) {
      const start = this.#along(shot, clip.start + lead) - lead;
      return this.#put(clip, start, start + clip.duration);
    }

    const [startsWithIt, endsWithIt] = [clip.start === was.start, clipEnd(clip) === clipEnd(was)];
    // Also what reaches over the edges of its shot stays at a cut, unless the shot goes somewhere else.
    const isAtOther = (frame: number, edge: 'start' | 'end') => !shot.isMoved && this.#isCut(frame, edge);
    let start = !startsWithIt && isAtOther(clip.start, 'start') ? this.#inTime(clip.start, 'start') : this.#along(shot, clip.start);
    // There is nothing before the beginning, but a title still needs its time.
    if (!isPlayingClip(clip)) start = Math.max(0, start);
    let end = start + clip.duration;
    // It does not stay longer than its shot, unless it did so before. If need be, it comes earlier.
    if (isVisualClip(clip)) end = Math.min(end, clipEnd(is) + Math.max(0, clipEnd(clip) - clipEnd(was)));
    if (endsWithIt) end = clipEnd(is);
    else if (isAtOther(clipEnd(clip), 'end')) end = this.#inTime(clipEnd(clip), 'end');
    if (isVisualClip(clip)) start = Math.min(start, Math.max(is.start, end - Math.min(clip.duration, this.#fps * LEAST_TITLE)));
    return this.#put(clip, start, end);
  }

  #shotAt(moment: number): Shot | undefined {
    // Positions are rounded, so what happens at a cut may be a frame ahead of it.
    return this.#shots.findLast(({ was }) => was.start <= moment + 1 && clipEnd(was) > moment);
  }

  #shotBelow(clip: Clip): Shot | undefined {
    const shot = mostOn(clip, this.#shots);
    const outside = shot ? clip.duration - overlap(clip, shot.was) : Number.POSITIVE_INFINITY;
    // Even if the film has only one shot, its music belongs to the film.
    const isMusic = clip.kind === 'audio' && clip.start <= 0 && clipEnd(clip) >= this.#end;
    return outside <= this.#fps * OVERHANG && outside < clip.duration / 2 && !isMusic ? shot : undefined;
  }

  /** What belongs to the film as a whole keeps its place in time, and its length unless it ends at a cut. */
  #stay(clip: Clip): Clip[] {
    if (this.#newEnd === 0) return [clip];
    // What begins or ends with the film still does.
    const start = clip.start <= 0 ? clip.start : this.#inTime(clip.start, 'start');
    let end = start + clip.duration;
    if (clipEnd(clip) === this.#end) end = this.#newEnd;
    else if (this.#isCut(clipEnd(clip), 'end')) end = this.#inTime(clipEnd(clip), 'end');
    return this.#put(clip, start, end > start ? end : start + clip.duration);
  }

  /** Puts a clip between two frames, as far as its source and the film reach. */
  #put(clip: Clip, start: number, end: number, source?: Pick<AudioClip, 'sourceStart' | 'speed'>): Clip[] {
    let next: Clip = { ...clip, start };
    if (source && next.kind === 'audio') {
      const atSpeed = (frames: number) => Math.round((frames * speedOf(clip)) / source.speed);
      next = { ...next, ...source, duration: atSpeed(clip.duration), fadeIn: atSpeed(clip.fadeIn), fadeOut: atSpeed(clip.fadeOut) };
    }
    const missing = Math.max(0, -start, isPlayingClip(next) ? Math.ceil(-next.sourceStart / next.speed - 1e-6) : 0);
    if (missing > 0) next = { ...shiftStart(next, missing), start: start + missing, duration: Math.max(1, next.duration - missing) };

    const whole = next.duration;
    const longest = end - next.start > whole ? longestDuration(next, this.#media, this.#fps) : whole;
    // What did not go on after the last picture does not do so now.
    const last = clipEnd(clip) <= this.#end ? this.#last : Number.POSITIVE_INFINITY;
    next.duration = Math.min(end - next.start, longest, last - next.start);
    if (next.duration < 1) return [];
    if (next.kind === 'audio' && !source && next.duration < whole && next.fadeOut === 0) {
      next.fadeOut = Math.round(Math.min(this.#fps * SOFT_END.seconds, next.duration * SOFT_END.part));
    }
    return [clampFades(next)];
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const endOf = (clips: readonly Clip[]): number => clips.reduce((latest, clip) => Math.max(latest, clipEnd(clip)), 0);

/** Frames that two clips have in common. Negative when there is a gap between them. */
const overlap = (a: Clip, b: Clip): number => Math.min(clipEnd(a), clipEnd(b)) - Math.max(a.start, b.start);

const mostOn = (clip: Clip, shots: readonly Shot[]): Shot | undefined =>
  shots.reduce<Shot | undefined>((best, shot) => (best && overlap(clip, best.was) >= overlap(clip, shot.was) ? best : shot), undefined);

const sourceStartOf = (clip: Clip): number => (isPlayingClip(clip) ? clip.sourceStart : 0);

/** Source position in the middle of a clip. */
const middleOf = (clip: Clip): number => sourceStartOf(clip) + (clip.duration * speedOf(clip)) / 2;

/** True when two states of a clip play the same frames at the same time. */
const isSameTime = (a: Clip, b: Clip): boolean =>
  a.start === b.start && a.duration === b.duration && speedOf(a) === speedOf(b) && Math.abs(sourceStartOf(a) - sourceStartOf(b)) < 1e-6;

/** Frames from the start of a sound effect until it happens. Null for everything else. */
function leadOf(clip: Clip, fps: number): number | null {
  if (clip.kind !== 'audio') return null;
  const hit = hitOf(clip.assetId);
  return hit === null ? null : clamp(Math.round(clipFrameAt(clip, hit * fps)), 0, clip.duration);
}

/** True for what is heard in a picture, and for what comes right before or after that. */
function isInSync(sound: AudioClip, picture: Clip): boolean {
  if (picture.kind !== 'video' || picture.assetId !== sound.assetId || picture.speed !== sound.speed) return false;
  const isTouching = overlap(sound, picture) >= 0;
  return isTouching && Math.abs(sound.sourceStart - sourceFrameAt(picture, sound.start - picture.start)) <= sound.speed;
}

/** True for the sound of a slow or fast shot that runs beside it at another speed. */
function isAtOwnPace(sound: AudioClip, picture: Clip): boolean {
  if (picture.kind !== 'video' || picture.assetId !== sound.assetId || picture.speed === sound.speed || overlap(sound, picture) <= 0) return false;
  return sound.sourceStart < sourceFrameAt(picture, picture.duration) && picture.sourceStart < sourceFrameAt(sound, sound.duration);
}

/** Frames of the source between what is heard and what is seen in the middle of a picture. */
const delayOf = (sound: AudioClip, picture: Clip): number =>
  Math.abs(sourceFrameAt(sound, picture.start + picture.duration / 2 - sound.start) - middleOf(picture));

/** True when the second clip continues the first one without a break. */
const goesOn = (a: Clip, b: Clip): boolean =>
  clipEnd(a) === b.start && isPlayingClip(a) && isPlayingClip(b) && a.speed === b.speed && Math.abs(sourceFrameAt(a, a.duration) - b.sourceStart) <= b.speed / 2;

/**
 * Leaves no overlaps in clips that are in order. A picture makes room for the
 * next one as long as half of it stays. Otherwise one of them has to go to
 * another track, but not the one that somebody just put here.
 */
function untangle(clips: readonly Clip[], movedId: string | undefined, displace: (clip: Clip) => void): Clip[] {
  const kept: Clip[] = [];
  for (const clip of clips) {
    const previous = kept.at(-1);
    if (!previous || clipEnd(previous) <= clip.start) {
      kept.push(clip);
    } else if (isVisualClip(previous) && previous.id !== movedId && clip.start - previous.start >= previous.duration / 2) {
      kept.splice(-1, 1, clampFades({ ...previous, duration: clip.start - previous.start }), clip);
    } else if (clip.id === movedId) {
      displace(previous);
      kept.splice(-1, 1, clip);
    } else {
      displace(clip);
    }
  }
  return kept;
}

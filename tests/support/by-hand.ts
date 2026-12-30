import fc from 'fast-check';
import type { MediaMap } from '../../src/core/asset.ts';
import { captionCues, type Cue } from '../../src/core/captions.ts';
import { clipEnd, documentDuration, isPlayingClip, isVisualClip, type ProjectDocument } from '../../src/core/document.ts';
import { effectLevel, motionAt } from '../../src/core/motion.ts';
import { fadeLevel } from '../../src/core/sound.ts';
import { sourceFrameAt } from '../../src/core/source-time.ts';
import {
  addTitle,
  detachAudio,
  duplicateClip,
  moveClip,
  removeClip,
  setClipSpeed,
  settle,
  splitClip,
  trimClip,
  updateClip,
  updateSettings,
  updateTrack,
} from '../../src/core/timeline.ts';

/** Random changes that a person could make on the timeline, and a comparison of what comes out. */

const unit = fc.integer({ min: 0, max: 999 }).map((value) => value / 1000);
export const anyStep = fc.record({ kind: fc.integer({ min: 0, max: 16 }), which: unit, amount: unit, other: unit });
export type Step = Record<'kind' | 'which' | 'amount' | 'other', number>;

/** Something a person can do in the editor. */
export function changeByHand(document: ProjectDocument, { kind, which, amount, other }: Step, media: MediaMap): ProjectDocument {
  const clips = document.tracks.flatMap((track) => track.clips.map((clip) => ({ clip, track })));
  const chosen = clips[Math.floor(which * clips.length)];
  if (!chosen) return document;
  const { clip, track } = chosen;
  const length = documentDuration(document);
  switch (kind) {
    case 0:
      return settle(trimClip(document, clip.id, 'end', clip.start + Math.round(clip.duration * (0.3 + amount)), media));
    case 1:
      return settle(trimClip(document, clip.id, 'start', clip.start + Math.round(clip.duration * (amount - 0.3)), media));
    case 2:
      return splitClip(document, clip.id, clip.start + Math.round(clip.duration * amount))?.document ?? document;
    case 3:
      return clips.length > 3 ? removeClip(document, clip.id, { ripple: other > 0.5 }) : document;
    case 4:
      return moveClip(document, clip.id, { trackId: track.id, start: Math.round(amount * length) });
    case 5:
      return moveClip(document, clip.id, { trackId: document.tracks[Math.floor(other * document.tracks.length)]!.id, start: Math.round(amount * length) });
    case 6:
      return duplicateClip(document, clip.id)?.document ?? document;
    case 7:
      return updateClip(document, clip.id, { volume: amount * 4 });
    case 8:
      return updateClip(document, clip.id, { muted: amount > 0.3 });
    case 9:
      return updateClip(document, clip.id, { fadeIn: amount * 40, fadeOut: other * 40 });
    case 10:
      return updateClip(document, clip.id, { layout: { scale: 0.5 + amount * 2, x: other - 0.5, fit: 'cover' } });
    case 11:
      return isPlayingClip(clip) ? setClipSpeed(document, clip.id, 0.5 + amount * 2, media) : updateClip(document, clip.id, { text: 'Yeni yazı', style: { size: 0.05 + amount / 5 } });
    case 12:
      return addTitle(document, 'Başlık', Math.round(amount * length)).document;
    case 13:
      return updateTrack(document, track.id, amount > 0.5 ? { muted: other > 0.5 } : { hidden: other > 0.5 });
    case 14:
      return updateSettings(document, { magnet: amount > 0.5 });
    case 15:
      return detachAudio(document, clip.id, media)?.document ?? document;
    default:
      return updateClip(document, clip.id, { color: { exposure: amount }, duck: other });
  }
}

/* ------------------------------------------------------------------ */
/* An independent look at the result                                   */
/* ------------------------------------------------------------------ */

interface Thing {
  what: string;
  values: number[];
}

/** What can be seen at a frame, from the back to the front, and what can be heard. */
interface Moment {
  pictures: Thing[];
  sounds: Thing[];
  caption: string;
}

function momentOf(document: ProjectDocument, media: MediaMap, cues: Cue[], frame: number): Moment {
  const pictures: Thing[] = [];
  const sounds: Thing[] = [];
  const main = document.tracks.findLast(({ kind }) => kind === 'video')!;
  for (const track of [...document.tracks].toReversed()) {
    const index = track.clips.findIndex((one) => one.start <= frame && clipEnd(one) > frame);
    const clip = track.clips[index];
    if (!clip) continue;
    const at = frame - clip.start;
    const fade = fadeLevel(clip, at);
    const second = isPlayingClip(clip) ? sourceFrameAt(clip, at) / 25 : 0;
    if (isVisualClip(clip) && !track.hidden && !(clip.kind === 'text' && clip.text.trim() === '')) {
      const { layout } = clip;
      const move = motionAt(clip.motion, at);
      const place = [layout.scale * move.scale, layout.x + move.x, layout.y + move.y, layout.opacity, fade];
      if (clip.kind === 'text') pictures.push({ what: `${clip.text} ${clip.style.color} ${clip.animation} ${at}`, values: [Math.min(0.6, clip.style.size * layout.scale) * 10, ...place.slice(1)] });
      else {
        const isCut = index > 0 && clipEnd(track.clips[index - 1]!) === clip.start;
        const look = [clip.assetId, layout.fit, clip.pane, clip.color, track === main && isCut ? clip.transition : null];
        const effects = ['shake', 'glow', 'leak'].map((kind) => clip.effects.filter((one) => one.kind === kind).reduce((sum, one) => sum + effectLevel(one, clip.duration, at), 0));
        pictures.push({ what: JSON.stringify(look), values: [second, ...effects, ...place] });
      }
    }
    if (isPlayingClip(clip) && !track.muted && !clip.muted && clip.volume >= 0.001 && media[clip.assetId]?.hasAudio !== false) {
      // Decibels matter, not the number itself.
      sounds.push({ what: clip.assetId, values: [second, Math.log10(clip.volume + 0.02), clip.duck, fade] });
    }
  }
  const cue = cues.find(({ from, to }) => from <= frame && to > frame);
  return { pictures, sounds, caption: cue?.words.map(({ text }) => text).join(' ') ?? '' };
}

const isNear = (a: Thing, b: Thing) => a.what === b.what && a.values.every((value, index) => Math.abs(value - b.values[index]!) < 0.025);

function isAlike(a: Moment, b: Moment): boolean {
  if (a.caption !== b.caption || a.pictures.length !== b.pictures.length || a.sounds.length !== b.sounds.length) return false;
  // The order of the sounds has no meaning, not even when one is heard twice.
  const left = [...b.sounds];
  const isHeard = (sound: Thing) => {
    const index = left.findIndex((other) => isNear(sound, other));
    if (index >= 0) left.splice(index, 1);
    return index >= 0;
  };
  return a.pictures.every((picture, index) => isNear(picture, b.pictures[index]!)) && a.sounds.every(isHeard);
}

/** Every third frame at which two films look or sound different. */
export function differences(before: ProjectDocument, after: ProjectDocument, media: MediaMap): string[] {
  const length = documentDuration(before);
  if (documentDuration(after) !== length) return [`length ${length} became ${documentDuration(after)}`];
  const found: string[] = [];
  // Where a sound was turned on again, the words in it get captions too.
  const captioned = new Set(before.captions?.lines.map(({ assetId }) => assetId));
  const expected = new Set(after.captions?.lines.filter(({ assetId }) => captioned.has(assetId)).map(({ id }) => id));
  const [oldCues, newCues] = [captionCues(before), captionCues(after).filter(({ lineId }) => expected.has(lineId))];
  for (let frame = 0; frame < length; frame += 3) {
    const [old, now] = [momentOf(before, media, oldCues, frame), momentOf(after, media, newCues, frame)];
    if (!isAlike(old, now)) found.push(`${frame}: ${JSON.stringify(old)} became ${JSON.stringify(now)}`);
  }
  return found;
}

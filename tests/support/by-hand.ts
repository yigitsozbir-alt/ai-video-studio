import fc from 'fast-check';
import type { MediaMap } from '../../src/core/asset.ts';
import { captionCues, type Cue } from '../../src/core/captions.ts';
import {
  clipEnd,
  DIRECTIONS,
  documentDuration,
  EFFECT_KINDS,
  FONT_IDS,
  isPlayingClip,
  isVisualClip,
  NEUTRAL_LOOK,
  TEXT_ANIMATIONS,
  TRANSITION_KINDS,
  type ProjectDocument,
} from '../../src/core/document.ts';
import { settle } from '../../src/core/follow.ts';
import { effectLevel, motionAt } from '../../src/core/motion.ts';
import { CAMERA_MOVES, setFraming } from '../../src/core/slow-move.ts';
import { fadeLevel } from '../../src/core/sound.ts';
import { sourceFrameAt } from '../../src/core/source-time.ts';
import {
  addTitle,
  detachAudio,
  duplicateClip,
  moveClip,
  removeClip,
  setClipSpeed,
  splitClip,
  trimClip,
  updateCaptionLine,
  updateCaptions,
  updateClip,
  updateLook,
  updateSettings,
  updateTrack,
  type Edge,
} from '../../src/core/timeline.ts';
import { mainTrack } from '../../src/core/tracks.ts';

/** Random changes that a person could make on the timeline, and a comparison of what comes out. */

const unit = fc.integer({ min: 0, max: 999 }).map((value) => value / 1000);
export const anyStep = fc.record({ kind: fc.integer({ min: 0, max: 25 }), which: unit, amount: unit, other: unit });
export type Step = Record<'kind' | 'which' | 'amount' | 'other', number>;

const oneOf = <Item>(items: readonly Item[], part: number): Item => items[Math.floor(part * items.length)]!;

/** Something a person can do in the editor. */
export function changeByHand(document: ProjectDocument, { kind, which, amount, other }: Step, media: MediaMap): ProjectDocument {
  const clips = document.tracks.flatMap((track) => track.clips.map((clip) => ({ clip, track })));
  const chosen = clips[Math.floor(which * clips.length)];
  if (!chosen) return document;
  const { clip, track } = chosen;
  const length = documentDuration(document);
  const trim = (edge: Edge, frame: number) => settle(trimClip(document, clip.id, edge, frame, media), { before: document, media });
  switch (kind) {
    case 0:
      return trim('end', clip.start + Math.round(clip.duration * (0.3 + amount)));
    case 1:
      return trim('start', clip.start + Math.round(clip.duration * (amount - 0.3)));
    case 2:
      return splitClip(document, clip.id, clip.start + Math.round(clip.duration * amount))?.document ?? document;
    case 3:
      return clips.length > 3 ? removeClip(document, clip.id, { ripple: other > 0.5 }) : document;
    case 4:
      return moveClip(document, clip.id, { trackId: track.id, start: Math.round(amount * length) }, media);
    case 5:
      return moveClip(document, clip.id, { trackId: oneOf(document.tracks, other).id, start: Math.round(amount * length) }, media);
    case 6:
      return duplicateClip(document, clip.id, media)?.document ?? document;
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
    case 16:
      return updateClip(document, clip.id, { color: { exposure: amount }, duck: other });
    case 17:
      if (clip.kind === 'text') return document;
      return setFraming(document, clip.id, { move: amount < 0.1 ? null : { kind: oneOf(CAMERA_MOVES, other), amount: amount / 2 } }, media);
    case 18:
      return updateClip(document, clip.id, { effect: { kind: oneOf(EFFECT_KINDS, other), amount: amount < 0.2 ? 0 : amount } });
    case 19: {
      const half = { x: other < 0.5 ? 0 : 0.5, y: 0, width: 0.5, height: 1, radius: 0 };
      const corner = { x: 0.66, y: other / 2, width: 0.3, height: 0.3, radius: 0.06 };
      return setFraming(document, clip.id, { pane: amount < 0.1 ? null : amount < 0.5 ? half : corner }, media);
    }
    case 20:
      return setFraming(document, clip.id, { layout: { fit: oneOf(['contain', 'cover', 'blur'] as const, other), rotation: amount < 0.8 ? 0 : 90 } }, media);
    case 21: {
      // Between two clips of the main track is where the editor offers it.
      const isCut = track.id === mainTrack(document).id && track.clips.some((one) => clipEnd(one) === clip.start);
      if (!isCut || amount < 0.1) return isCut ? updateClip(document, clip.id, { transition: null }) : document;
      const duration = 2 + Math.round(amount * 40);
      return updateClip(document, clip.id, { transition: { kind: oneOf(TRANSITION_KINDS, other), duration, direction: oneOf(DIRECTIONS, amount) } });
    }
    case 22: {
      const style = { font: oneOf(FONT_IDS, other), weight: 700, spacing: amount / 4, lineHeight: 1 + other / 2, uppercase: amount > 0.5 };
      return updateClip(document, clip.id, { style, animation: oneOf(TEXT_ANIMATIONS, amount) });
    }
    case 23:
      return updateLook(document, amount < 0.1 ? null : { contrast: amount - 0.5, shadowHue: Math.round(other * 360), shadowTone: 0.2, letterbox: other > 0.5 ? 2 : null });
    case 24: {
      const lines = document.captions?.lines ?? [];
      const line = lines[Math.floor(which * lines.length)];
      if (!line) return document;
      return updateCaptionLine(document, line.id, amount < 0.2 ? '' : `${line.text.slice(1)}${other > 0.5 ? ' ekleme' : ''}`);
    }
    default:
      if (!document.captions) return document;
      if (amount < 0.1) return updateCaptions(document, { hidden: !document.captions.hidden });
      return updateCaptions(document, { style: { y: 0.3 + other / 2, wordsAtOnce: other > 0.5 ? 3 : null, highlight: other > 0.7 ? '#ffd23f' : null } });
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
      if (clip.kind === 'text') {
        const { size, spacing, lineHeight, ...style } = clip.style;
        const letters = [Math.min(0.6, size * layout.scale) * 10, spacing, lineHeight];
        pictures.push({ what: `${clip.text} ${JSON.stringify(style)} ${clip.animation} ${at}`, values: [...letters, ...place.slice(1)] });
      }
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
  const looks = [before, after].map(({ look }) => JSON.stringify(look ?? NEUTRAL_LOOK));
  if (looks[0] !== looks[1]) found.push(`look ${looks[0]} became ${looks[1]}`);
  const styles = [before, after].map(({ captions }) => (captions && !captions.hidden ? JSON.stringify(captions.style) : null));
  if (styles[0] !== null && styles[0] !== styles[1]) found.push(`captions ${styles[0]} became ${styles[1]}`);
  // Where a sound was turned on again, the words in it get captions too.
  const captioned = new Set(before.captions?.lines.map(({ assetId }) => assetId));
  const expected = new Set(after.captions?.lines.filter(({ assetId }) => captioned.has(assetId)).map(({ id }) => id));
  const cuesOf = (document: ProjectDocument) => (document.captions?.hidden ? [] : captionCues(document));
  const [oldCues, newCues] = [cuesOf(before), cuesOf(after).filter(({ lineId }) => expected.has(lineId))];
  for (let frame = 0; frame < length; frame += 3) {
    const [old, now] = [momentOf(before, media, oldCues, frame), momentOf(after, media, newCues, frame)];
    if (!isAlike(old, now)) found.push(`${frame}: ${JSON.stringify(old)} became ${JSON.stringify(now)}`);
  }
  return found;
}

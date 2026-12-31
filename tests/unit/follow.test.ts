import { describe, expect, it } from 'vitest';
import type { MediaMap } from '../../src/core/asset.ts';
import { clipEnd, isPlayingClip, type Clip, type ProjectDocument, type VideoClip } from '../../src/core/document.ts';
import { settle } from '../../src/core/follow.ts';
import { soundEffectId } from '../../src/core/sound-effects.ts';
import { speedOf } from '../../src/core/source-time.ts';
import {
  addAsset,
  createTitle,
  detachAudio,
  duplicateClip,
  moveClip,
  removeClip,
  setClipSpeed,
  trimClip,
  updateSettings,
  type Edge,
} from '../../src/core/timeline.ts';
import { locateClip, mainTrack } from '../../src/core/tracks.ts';
import { clip, documentWith, media as footage, MUSIC, PHOTO, VIDEO } from './helpers.ts';

const WHOOSH = soundEffectId('whoosh');
const media: MediaMap = { ...footage, [WHOOSH]: { ...footage[MUSIC], duration: 0.9 } };

const shot = (id: string, start: number, duration: number, sourceStart: number, change: Partial<VideoClip> = {}) =>
  clip({ asset: VIDEO, id, start, duration, sourceStart, ...change });
const title = (id: string, start: number, end: number) => createTitle(id, 30, { id, start, duration: end - start });
const logo = (id: string, start: number, end: number) => clip({ asset: PHOTO, id, start, duration: end - start });
const music = (id: string, start: number, end: number, change: Partial<VideoClip> = {}) => clip({ asset: MUSIC, id, start, duration: end - start, ...change });
const soundOf = (assetId: string, id: string, start: number, end: number, sourceStart = 0) => ({ ...music(id, start, end, { sourceStart }), assetId }) as Clip;
const voice = (id: string, start: number, end: number, sourceStart: number) => soundOf(VIDEO, id, start, end, sourceStart);

/** Three shots of 100 frames, from parts of the footage that do not go together. */
const threeShots = () => [shot('a', 0, 100, 0), shot('b', 100, 100, 130), shot('c', 200, 100, 20)];

/** What lies over the pictures and what lies below them, each on a track of its own. */
function film({ above = [], below = [], shots = threeShots() }: { above?: Clip[]; below?: Clip[]; shots?: Clip[] }): ProjectDocument {
  const tracks = [{ kind: 'video' as const, clips: above }, { kind: 'video' as const, clips: shots }, { kind: 'audio' as const, clips: below }];
  return documentWith(tracks.filter(({ clips }) => clips.length > 0));
}

const trim = (document: ProjectDocument, id: string, edge: Edge, frame: number) =>
  settle(trimClip(document, id, edge, frame, media), { before: document, media });
/** Ten seconds more at the end. */
const withOneMore = (document: ProjectDocument) => addAsset(document, VIDEO, media, { at: 0 })!.document;
const take = (document: ProjectDocument, id: string, start: number, trackId: string | null = mainTrack(document).id) =>
  moveClip(document, id, { trackId, start }, media);

/** First frame and end of a clip. Null when it is gone. */
function span(document: ProjectDocument, id: string): [number, number] | null {
  const found = locateClip(document, id)?.clip;
  return found ? [found.start, clipEnd(found)] : null;
}

/** Every sound of an asset as start, end and the source position at its start. */
const heard = (document: ProjectDocument, assetId = VIDEO) =>
  document.tracks
    .filter(({ kind }) => kind === 'audio')
    .flatMap(({ clips }) => clips)
    .flatMap((one) => (isPlayingClip(one) && one.assetId === assetId ? [[one.start, clipEnd(one), one.sourceStart]] : []))
    .toSorted((x, y) => x[0]! - y[0]!);

describe('what lies on one shot', () => {
  const withTitle = (start: number, end: number) => film({ above: [title('t', start, end)] });

  it('moves up with it', () => {
    expect(span(removeClip(withTitle(220, 260), 'a'), 't')).toEqual([120, 160]);
    expect(span(trim(withTitle(220, 260), 'b', 'end', 150), 't')).toEqual([170, 210]);
  });

  it('leaves with it', () => {
    const document = film({ above: [title('t', 120, 180), title('u', 220, 260)], below: [music('m', 0, 300), music('n', 210, 250)] });
    const without = removeClip(document, 'c');
    expect(span(without, 'u')).toBeNull();
    expect(span(without, 'n')).toBeNull();
    expect(span(without, 't')).toEqual([120, 180]);
    expect(span(without, 'm')).toEqual([0, 200]);
  });

  it('stays on the same picture', () => {
    expect(span(trim(withTitle(150, 180), 'b', 'start', 130), 't')).toEqual([120, 150]);
    expect(span(trim(withTitle(150, 180), 'b', 'start', 90), 't')).toEqual([160, 190]);
    // At double speed, the middle of the shot comes after a quarter of its old length.
    expect(span(setClipSpeed(withTitle(150, 170), 'b', 2, media), 't')).toEqual([125, 145]);
  });

  it('stays on the same part of a photo', () => {
    const document = film({ above: [title('t', 150, 180)], shots: [shot('a', 0, 100, 0), logo('b', 100, 200), shot('c', 200, 100, 20)] });
    expect(span(trim(document, 'b', 'start', 130), 't')).toEqual([120, 150]);
    expect(span(trim(document, 'b', 'start', 80), 't')).toEqual([170, 200]);
    expect(span(trim(document, 'b', 'end', 250), 't')).toEqual([150, 180]);
  });

  it('starts with the shot when its own moment is cut off', () => {
    expect(span(trim(withTitle(110, 150), 'b', 'start', 140), 't')).toEqual([100, 140]);
  });

  it('is over when the shot is over, but can still be read', () => {
    expect(span(trim(withTitle(120, 190), 'b', 'end', 160), 't')).toEqual([120, 160]);
    expect(span(trim(withTitle(150, 190), 'b', 'end', 160), 't')).toEqual([130, 160]);
    expect(span(trim(withTitle(150, 190), 'b', 'end', 110), 't')).toEqual([100, 110]);
    // It went on for a moment, so it still does.
    expect(span(trim(withTitle(160, 215), 'b', 'end', 150), 't')).toEqual([135, 165]);
  });

  it('gets longer with the shot if it lasted until its end', () => {
    expect(span(trim(withTitle(150, 200), 'b', 'end', 240), 't')).toEqual([150, 240]);
    expect(span(trim(withTitle(150, 199), 'b', 'end', 240), 't')).toEqual([150, 199]);
  });

  it('stays at a cut, also if that is one of the next shot', () => {
    // The second shot is so short that everything here belongs to the third one.
    const shots = [shot('a', 0, 100, 0), shot('b', 100, 20, 130), shot('c', 120, 100, 20)];
    const document = film({ above: [title('t', 100, 180)], shots });
    expect(span(removeClip(document, 'b'), 't')).toEqual([100, 180]);
    expect(span(trim(document, 'b', 'end', 110), 't')).toEqual([100, 180]);
    // Elsewhere, it is the distance to its shot that counts.
    expect(span(trim(film({ above: [title('t', 90, 180)] }), 'a', 'end', 60), 't')).toEqual([50, 140]);
    const before = film({ above: [title('t', 20, 120)], shots });
    expect(span(removeClip(before, 'b'), 't')).toEqual([20, 100]);
    expect(span(take(document, 'c', 0), 't')).toEqual([0, 80]);
  });

  it('is not cut off at the beginning of the film', () => {
    expect(span(removeClip(withTitle(90, 150), 'a'), 't')).toEqual([0, 60]);
  });

  it('goes where the shot goes', () => {
    expect(span(take(withTitle(150, 180), 'b', 290), 't')).toEqual([250, 280]);
    const above = withTitle(150, 180);
    // Above the other pictures, too. The rest closes the gap below.
    const lifted = take(above, 'b', 100, null);
    expect([span(lifted, 'b'), span(lifted, 't'), span(lifted, 'c')]).toEqual([[100, 200], [150, 180], [100, 200]]);
    const further = take(above, 'b', 190, null);
    expect([span(further, 'b'), span(further, 't')]).toEqual([[190, 290], [240, 270]]);
  });

  it('makes room for what comes before it', () => {
    const document = withTitle(150, 180);
    expect(span(duplicateClip(document, 'a', media)!.document, 't')).toEqual([250, 280]);
    const { document: both, clipId } = duplicateClip(document, 'b', media)!;
    expect([span(both, 't'), span(both, clipId)]).toEqual([[150, 180], [200, 300]]);
  });
});

describe('sound effects', () => {
  // It rises for 0.45 s and then happens, here at the cut to b.
  const document = film({ below: [soundOf(WHOOSH, 'w', 86, 113)] });
  const effect = (from: ProjectDocument) => heard(from, WHOOSH);

  it('stay on their cut', () => {
    expect(effect(document)).toEqual([[86, 113, 0]]);
    expect(effect(trim(document, 'a', 'end', 60))).toEqual([[46, 73, 0]]);
    expect(effect(setClipSpeed(document, 'a', 2, media))).toEqual([[36, 63, 0]]);
    // Most of it is heard before the shot, but it belongs to it.
    expect(effect(take(document, 'b', 290))).toEqual([[186, 213, 0]]);
  });

  it('leave with the shot that they introduce', () => {
    expect(effect(removeClip(document, 'b'))).toEqual([]);
  });

  it('are still in time at the beginning of the film', () => {
    expect(effect(removeClip(document, 'a'))).toEqual([[0, 13, 14]]);
  });
});

describe('what runs on over several shots', () => {
  const sound = (document: ProjectDocument, id = 'm') => locateClip(document, id)!.clip;

  it('ends with the film', () => {
    const document = film({ above: [logo('l', 0, 300)], below: [music('m', 0, 300)] });
    const shorter = removeClip(document, 'b');
    expect([span(shorter, 'm'), span(shorter, 'l')]).toEqual([[0, 200], [0, 200]]);
    const longer = withOneMore(document);
    expect([span(longer, 'm'), span(longer, 'l')]).toEqual([[0, 600], [0, 600]]);
    // There is no more music than that.
    const short = film({ below: [music('m', 0, 300, { sourceStart: 1450 })] });
    expect(span(withOneMore(short), 'm')).toEqual([0, 350]);
  });

  it('fades out when it is cut off', () => {
    expect(sound(removeClip(film({ below: [music('m', 0, 300)] }), 'b')).fadeOut).toBe(45);
    expect(sound(removeClip(film({ below: [music('m', 0, 300, { fadeOut: 20 })] }), 'b')).fadeOut).toBe(20);
    expect(sound(withOneMore(film({ below: [music('m', 0, 300)] }))).fadeOut).toBe(0);
  });

  it('keeps its place in time', () => {
    const document = film({ above: [title('t', 40, 260)], below: [music('m', 150, 290)] });
    expect(span(removeClip(document, 'a'), 'm')).toEqual([50, 190]);
    // It starts at the cut that is left of its shot, and nothing of it is lost.
    const longer = film({ below: [music('m', 150, 290)], shots: [...threeShots(), shot('d', 300, 100, 60)] });
    expect(span(removeClip(longer, 'b'), 'm')).toEqual([100, 240]);
    expect(span(trim(document, 'b', 'end', 180), 't')).toEqual([40, 260]);
  });

  it('stays at the cuts at which it starts and ends', () => {
    const shots = [...threeShots(), shot('d', 300, 100, 60)];
    const document = film({ above: [title('t', 100, 300)], below: [music('m', 100, 400)], shots });
    expect(span(trim(document, 'a', 'end', 70), 't')).toEqual([70, 270]);
    expect(span(trim(document, 'c', 'end', 250), 't')).toEqual([100, 250]);
    expect(span(removeClip(document, 'b'), 't')).toEqual([100, 200]);
    expect(span(removeClip(document, 'b'), 'm')).toEqual([100, 300]);
    expect(span(take(document, 'b', 390), 't')).toEqual([100, 200]);
  });

  it('is music, even under a single shot', () => {
    const document = film({ above: [title('t', 20, 60)], below: [music('m', 0, 100)], shots: [shot('a', 0, 100, 0)] });
    expect(span(withOneMore(document), 'm')).toEqual([0, 400]);
    const empty = removeClip(document, 'a');
    expect([span(empty, 't'), span(empty, 'm')]).toEqual([null, [0, 100]]);
  });

  it('goes on after the last picture if it did so before', () => {
    expect(span(removeClip(film({ below: [music('m', 0, 500)] }), 'b'), 'm')).toEqual([0, 500]);
  });
});

describe('the sound of a shot', () => {
  const detached = (id: string, shots = threeShots()) => detachAudio(film({ shots }), id, media)!.document;

  it('stays in sync, and nothing of it is lost', () => {
    const document = detached('b');
    expect(heard(document)).toEqual([[100, 200, 130]]);
    expect(heard(removeClip(document, 'a'))).toEqual([[0, 100, 130]]);
    // It starts under the shot before, or goes on under the next one.
    expect(heard(trim(document, 'b', 'start', 130))).toEqual([[70, 170, 130]]);
    expect(heard(trim(document, 'b', 'end', 150))).toEqual([[100, 200, 130]]);
    expect(heard(take(document, 'b', 290))).toEqual([[200, 300, 130]]);
  });

  it('is over with the film', () => {
    expect(heard(trim(detached('c'), 'c', 'end', 270))).toEqual([[200, 270, 20]]);
    expect(heard(trim(detached('a'), 'a', 'start', 30))).toEqual([[0, 70, 30]]);
  });

  it('is as fast as its picture', () => {
    const fast = setClipSpeed(detached('b'), 'b', 2, media);
    expect(heard(fast)).toEqual([[100, 150, 130]]);
    expect(speedOf(fast.tracks.at(-1)!.clips[0]!)).toBe(2);
    const back = setClipSpeed(fast, 'b', 1, media);
    expect(heard(back)).toEqual([[100, 200, 130]]);
  });

  it('stays without the picture if somebody took it out', () => {
    expect(heard(removeClip(detached('b'), 'b'))).toEqual([[100, 200, 130]]);
    expect(heard(removeClip(detached('c'), 'c'))).toEqual([[200, 300, 20]]);
    // Where the shot is heard itself, it is only an addition to it.
    expect(heard(removeClip(film({ below: [voice('v', 100, 200, 130)] }), 'b'))).toEqual([]);
  });

  it('comes before and after the picture', () => {
    const document = film({ below: [voice('lead', 180, 200, 0), voice('tail', 200, 215, 230)] });
    expect(heard(document)).toEqual([[180, 200, 0], [200, 215, 230]]);
    expect(heard(removeClip(document, 'a'))).toEqual([[80, 100, 0], [100, 115, 230]]);
    expect(heard(removeClip(document, 'b'))).toEqual([[80, 100, 0]]);
    expect(heard(removeClip(document, 'c'))).toEqual([]);
    // The cut moves, so another part is heard before it.
    expect(heard(trim(document, 'c', 'start', 210))).toEqual([[180, 200, 10], [200, 215, 230]]);
    expect(heard(trim(document, 'b', 'end', 190))).toEqual([[170, 190, 0], [190, 205, 220]]);
  });

  it('is cut like the pictures of its take', () => {
    const muted = { muted: true };
    const take = [shot('x', 0, 60, 0, muted), shot('y', 60, 60, 60, muted), shot('z', 120, 60, 120, muted)];
    const document = film({ below: [voice('v', 0, 180, 0)], shots: take });
    expect(heard(removeClip(document, 'y'))).toEqual([[0, 60, 0], [60, 120, 120]]);
    expect(heard(removeClip(document, 'x'))).toEqual([[0, 120, 60]]);
    expect(heard(trim(document, 'x', 'end', 40))).toEqual([[0, 40, 0], [40, 160, 60]]);
    expect(heard(moveClip(document, 'x', { trackId: mainTrack(document).id, start: 170 }, media))).toEqual([[0, 120, 60], [120, 180, 0]]);
    // Where nothing is missing in between, it stays in one piece.
    const same = trim(document, 'z', 'end', 200);
    expect(heard(same)).toEqual([[0, 180, 0]]);
    expect(span(same, 'v')).toEqual([0, 180]);
  });

  it('is not heard twice when a picture in between goes', () => {
    const shots = [shot('x', 0, 60, 0, { muted: true }), logo('p', 60, 80), shot('z', 80, 60, 80, { muted: true })];
    const document = film({ below: [voice('v', 0, 140, 0)], shots });
    expect(heard(removeClip(document, 'p'))).toEqual([[0, 60, 0], [60, 120, 80]]);
  });

  it('can have a speed of its own', () => {
    const slow = [shot('a', 0, 100, 0), shot('b', 100, 100, 130, { speed: 0.5, muted: true }), shot('c', 200, 100, 20)];
    const document = film({ below: [voice('v', 100, 200, 105)], shots: slow });
    expect(heard(removeClip(document, 'a'))).toEqual([[0, 100, 105]]);
    // It lasts as long as the picture, around the same moment, and is not faded out like something that is cut off.
    const shorter = trim(document, 'b', 'end', 160);
    expect(heard(shorter)).toEqual([[100, 160, 115]]);
    expect(locateClip(shorter, 'v')!.clip.fadeOut).toBe(0);
    expect(heard(removeClip(document, 'b'))).toEqual([]);
  });
});

describe('room on the tracks', () => {
  it('shortens a title for the next one', () => {
    const document = film({ above: [title('t', 150, 215), title('u', 220, 260)] });
    const trimmed = trim(document, 'c', 'start', 215);
    expect([span(trimmed, 't'), span(trimmed, 'u')]).toEqual([[150, 205], [205, 245]]);
    expect(trimmed.tracks).toHaveLength(2);
  });

  it('puts sound that is heard at the same time on another track', () => {
    const document = detachAudio(detachAudio(film({}), 'b', media)!.document, 'c', media)!.document;
    const quiet = { ...document, tracks: document.tracks.map((track) => (track.kind === 'audio' ? { ...track, muted: true } : track)) };
    for (const before of [document, quiet]) {
      const trimmed = trim(before, 'c', 'start', 230);
      expect(heard(trimmed)).toEqual([[100, 200, 130], [170, 270, 20]]);
      expect(trimmed.tracks.map(({ muted }) => muted)).toEqual([false, before === quiet, before === quiet]);
    }
  });

  it('never shortens what somebody just put there', () => {
    const document = film({ above: [title('t', 210, 250)], shots: threeShots() });
    const lifted = moveClip(document, 'b', { trackId: document.tracks[0]!.id, start: 50 }, media);
    expect([span(lifted, 'b'), span(lifted, 't')]).toEqual([[50, 150], [110, 150]]);
    expect(lifted.tracks).toHaveLength(3);
  });
});

describe('settle', () => {
  const document = film({ above: [title('t', 150, 180)], below: [music('m', 0, 300)] });

  it('returns the same film if nothing has changed', () => {
    expect(settle(document, { before: document, media })).toBe(document);
    const louder = { ...document, tracks: document.tracks.map((track) => ({ ...track, muted: true })) };
    expect(settle(louder, { before: document, media })).toBe(louder);
  });

  it('leaves alone what the change does not reach', () => {
    const trimmed = trim(document, 'c', 'end', 250);
    expect(locateClip(trimmed, 't')!.track).toBe(document.tracks[0]);
  });

  it('does not follow without the magnet', () => {
    const loose = updateSettings(document, { magnet: false });
    expect(span(removeClip(loose, 'a'), 't')).toEqual([150, 180]);
    // Once it is on again, the gap closes and everything moves up.
    const closed = updateSettings(removeClip(loose, 'a'), { magnet: true });
    expect([span(closed, 'b'), span(closed, 't'), span(closed, 'm')]).toEqual([[0, 100], [50, 80], [0, 200]]);
  });
});

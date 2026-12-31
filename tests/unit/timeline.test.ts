import { describe, expect, it } from 'vitest';
import {
  assetOf,
  clipEnd,
  createDocument,
  documentDuration,
  documentSchema,
  type ProjectDocument,
  type VideoClip,
} from '../../src/core/document.ts';
import { settle } from '../../src/core/follow.ts';
import {
  addAsset,
  addAssetAt,
  addTitle,
  adoptTurn,
  detachAudio,
  duplicateClip,
  findSnap,
  moveClip,
  removeAssetClips,
  removeClip,
  setFrameRate,
  snapTargets,
  splitClip,
  trimClip,
  updateClip,
  updateSettings,
} from '../../src/core/timeline.ts';
import { locateClip, mainTrack, nearestFreeStart } from '../../src/core/tracks.ts';
import { clip, documentWith, frameMap, media, MUSIC, PHOTO, SHORT_VIDEO, VIDEO } from './helpers.ts';

const mainClips = (document: ProjectDocument) => mainTrack(document).clips;
const spans = (clips: { start: number; duration: number }[]) => clips.map((item) => [item.start, clipEnd(item)]);

function twoClips(settings?: Partial<ProjectDocument['settings']>) {
  const first = clip({ asset: VIDEO, id: 'clipfirst1', start: 0, duration: 100, sourceStart: 50 });
  const second = clip({ asset: SHORT_VIDEO, id: 'clipsecond', start: 100, duration: 60, sourceStart: 10 });
  return documentWith([{ kind: 'video', clips: [first, second] }], settings);
}

describe('adding media', () => {
  it('appends videos to the main track in the order they are added', () => {
    let document = createDocument('Test');
    document = addAsset(document, VIDEO, media, { at: 0 })!.document;
    document = addAsset(document, SHORT_VIDEO, media, { at: 0 })!.document;
    expect(spans(mainClips(document))).toEqual([[0, 300], [300, 420]]);
    expect(mainClips(document).map(assetOf)).toEqual([VIDEO, SHORT_VIDEO]);
    expect(document.tracks).toHaveLength(1);
  });

  it('puts an overlay on its own track at the playhead', () => {
    const start = addAsset(createDocument('Test'), VIDEO, media, { at: 0 })!.document;
    const { document, clipId } = addAsset(start, PHOTO, media, { at: 45, overlay: true })!;
    expect(document.tracks.map((track) => track.kind)).toEqual(['video', 'video']);
    expect(document.tracks[0]!.clips[0]).toMatchObject({ id: clipId, start: 45, duration: 150 });
  });

  it('starts music at the playhead and ends it with the picture', () => {
    const start = addAsset(createDocument('Test'), VIDEO, media, { at: 0 })!.document;
    const { document } = addAsset(start, MUSIC, media, { at: 60 })!;
    expect(spans(document.tracks[1]!.clips)).toEqual([[60, 300]]);
    expect(documentDuration(document)).toBe(300);
  });

  it('keeps music at full length when there is no picture yet', () => {
    const { document } = addAsset(createDocument('Test'), MUSIC, media, { at: 0 })!;
    expect(documentDuration(document)).toBe(1800);
  });

  it('uses a second audio track when the first one is occupied', () => {
    let document = addAsset(createDocument('Test'), VIDEO, media, { at: 0 })!.document;
    document = addAsset(document, MUSIC, media, { at: 0 })!.document;
    document = addAsset(document, MUSIC, media, { at: 30 })!.document;
    expect(document.tracks.map((track) => track.kind)).toEqual(['video', 'audio', 'audio']);
  });

  it('takes the format of the first picture, once', () => {
    const portrait = { ...media, phoneclip001: { ...media[VIDEO], width: 1080, height: 1920, fps: 23.976 } };
    let document = addAsset(createDocument('Test'), 'phoneclip001', portrait, { at: 0 })!.document;
    expect(document.settings).toMatchObject({ aspect: '9:16', fps: 24 });
    expect(mainClips(document)[0]!.duration).toBe(240);
    document = addAsset(document, VIDEO, portrait, { at: 0 })!.document;
    expect(document.settings).toMatchObject({ aspect: '9:16', fps: 24 });
  });

  it('only takes the old shape of television for footage of exactly that shape', () => {
    const aspectFor = (width: number, height: number) =>
      addAsset(createDocument('Test'), VIDEO, { [VIDEO]: { ...media[VIDEO], width, height } }, { at: 0 })!.document.settings.aspect;
    expect([aspectFor(1440, 1080), aspectFor(640, 480), aspectFor(3000, 2000), aspectFor(1920, 1200), aspectFor(1200, 1100)]).toEqual(['4:3', '4:3', '16:9', '16:9', '1:1']);
  });

  it('follows the first picture when that is turned', () => {
    const tall = { ...media, phoneclip001: { ...media[VIDEO], width: 1080, height: 1920 } };
    const first = addAsset(createDocument('Test'), 'phoneclip001', tall, { at: 0 })!.document;
    const { document } = addAsset(first, SHORT_VIDEO, tall, { at: 0 })!;
    expect(document.settings.aspect).toBe('9:16');
    expect(adoptTurn(document, 'phoneclip001', media[VIDEO])).toEqual({ ...document, settings: { ...document.settings, aspect: '16:9' } });
    // Nothing changes for any other file, or once somebody chose the format.
    expect(adoptTurn(document, SHORT_VIDEO, media[VIDEO])).toBe(document);
    expect(adoptTurn(document, 'phoneclip001', tall.phoneclip001)).toBe(document);
    const chosen = updateSettings(document, { aspect: '9:16' });
    expect(adoptTurn(chosen, 'phoneclip001', media[VIDEO])).toBe(chosen);
    const empty = createDocument('Test');
    expect(adoptTurn(empty, VIDEO, media[VIDEO])).toBe(empty);
  });

  it('respects a format the user chose before adding media', () => {
    const square = updateSettings(createDocument('Test'), { aspect: '1:1' });
    expect(addAsset(square, VIDEO, media, { at: 0 })!.document.settings.aspect).toBe('1:1');
  });

  it('ignores unknown assets', () => {
    expect(addAsset(createDocument('Test'), 'missing00001', media, { at: 0 })).toBeNull();
    expect(addAssetAt(createDocument('Test'), 'missing00001', media, { trackId: null, start: 0 })).toBeNull();
  });
});

describe('splitting', () => {
  it('cuts a clip in two without changing what is shown', () => {
    const document = twoClips();
    const { document: result, rightId } = splitClip(document, 'clipfirst1', 40)!;
    expect(mainClips(result).slice(0, 2)).toMatchObject([
      { id: 'clipfirst1', start: 0, duration: 40, sourceStart: 50 },
      { id: rightId, start: 40, duration: 60, sourceStart: 90 },
    ]);
    expect(frameMap(mainTrack(result))).toEqual(frameMap(mainTrack(document)));
  });

  it('refuses to cut at or outside the edges', () => {
    for (const frame of [0, 100, 160, -5]) expect(splitClip(twoClips(), 'clipfirst1', frame)).toBeNull();
  });

  it('keeps the fade-in on the left part and the fade-out on the right part', () => {
    const faded = updateClip(updateClip(twoClips(), 'clipfirst1', { fadeIn: 30 }), 'clipfirst1', { fadeOut: 20 });
    const { document } = splitClip(faded, 'clipfirst1', 10)!;
    expect(mainClips(document).slice(0, 2)).toMatchObject([
      { fadeIn: 10, fadeOut: 0 },
      { fadeIn: 0, fadeOut: 20 },
    ]);
  });
});

describe('trimming', () => {
  it('moves the end but never past the source', () => {
    const shorter = trimClip(twoClips(), 'clipfirst1', 'end', 70, media);
    expect(mainClips(settle(shorter))).toMatchObject([{ duration: 70 }, { start: 70, duration: 60 }]);
    const longest = trimClip(twoClips(), 'clipfirst1', 'end', 9999, media);
    expect(mainClips(longest)[0]!.duration).toBe(250); // 300 source frames minus 50 already skipped
  });

  it('moves the start together with the source position', () => {
    const later = settle(trimClip(twoClips(), 'clipfirst1', 'start', 30, media));
    expect(mainClips(later)).toMatchObject([{ start: 0, duration: 70, sourceStart: 80 }, { start: 70 }]);
    const earliest = settle(trimClip(twoClips(), 'clipfirst1', 'start', -9999, media));
    expect(mainClips(earliest)).toMatchObject([{ start: 0, duration: 150, sourceStart: 0 }, { start: 150 }]);
  });

  it('always leaves at least one frame', () => {
    expect(mainClips(trimClip(twoClips(), 'clipfirst1', 'end', -50, media))[0]!.duration).toBe(1);
    expect(mainClips(trimClip(twoClips(), 'clipfirst1', 'start', 500, media))[0]!.duration).toBe(1);
  });

  it('stops at the neighbours when the magnet is off', () => {
    const document = twoClips({ magnet: false });
    expect(mainClips(trimClip(document, 'clipfirst1', 'end', 140, media))[0]!.duration).toBe(100);
    expect(mainClips(trimClip(document, 'clipsecond', 'start', 80, media))[1]!.start).toBe(100);
    const shorter = trimClip(document, 'clipfirst1', 'end', 60, media);
    expect(spans(mainClips(settle(shorter)))).toEqual([[0, 60], [100, 160]]);
  });

  it('lets an image grow without limit', () => {
    const document = documentWith([{ kind: 'video', clips: [clip({ asset: PHOTO, id: 'photoclip1' })] }]);
    expect(mainClips(trimClip(document, 'photoclip1', 'end', 5000, media))[0]!.duration).toBe(5000);
  });

  it('does not grow a clip whose source is unknown', () => {
    expect(trimClip(twoClips(), 'clipfirst1', 'end', 200, {})).toEqual(twoClips());
  });

  it('shortens fades that no longer fit', () => {
    const faded = updateClip(updateClip(twoClips(), 'clipfirst1', { fadeIn: 40 }), 'clipfirst1', { fadeOut: 40 });
    const trimmed = mainClips(trimClip(faded, 'clipfirst1', 'end', 50, media))[0]!;
    expect(trimmed.fadeIn + trimmed.fadeOut).toBe(50);
  });
});

describe('moving', () => {
  const three = (magnet: boolean) =>
    documentWith(
      [
        {
          kind: 'video',
          clips: ['a', 'b', 'c'].map((name, index) =>
            clip({ asset: VIDEO, id: `clip${name}00000`, start: index * 100, duration: 100, sourceStart: index * 100 }),
          ),
        },
      ],
      { magnet },
    );
  const order = (document: ProjectDocument) => mainClips(document).map((item) => item.id[4]).join('');

  it('reorders on the magnetic track once a neighbour is half covered', () => {
    const track = 'track000x';
    expect(order(moveClip(three(true), 'clipa00000', { trackId: track, start: 40 }, media))).toBe('abc');
    expect(order(moveClip(three(true), 'clipa00000', { trackId: track, start: 60 }, media))).toBe('bac');
    expect(order(moveClip(three(true), 'clipa00000', { trackId: track, start: 900 }, media))).toBe('bca');
    expect(order(moveClip(three(true), 'clipc00000', { trackId: track, start: 0 }, media))).toBe('cab');
  });

  it('returns the same document when nothing changes', () => {
    const document = three(true);
    expect(moveClip(document, 'clipb00000', { trackId: 'track000x', start: 110 }, media)).toBe(document);
  });

  it('uses the nearest free position when the magnet is off', () => {
    const document = removeClip(three(false), 'clipb00000');
    expect(spans(mainClips(document))).toEqual([[0, 100], [200, 300]]);
    const moved = moveClip(document, 'clipc00000', { trackId: 'track000x', start: 40 }, media);
    expect(spans(mainClips(moved))).toEqual([[0, 100], [100, 200]]);
  });

  it('moves a clip to a new track and closes the gap behind it', () => {
    const document = moveClip(three(true), 'clipb00000', { trackId: null, start: 130 }, media);
    expect(document.tracks).toHaveLength(2);
    expect(document.tracks[0]!.clips).toMatchObject([{ id: 'clipb00000', start: 130 }]);
    expect(spans(mainClips(document))).toEqual([[0, 100], [100, 200]]);
  });

  it('drops the overlay track when its last clip leaves', () => {
    const lifted = moveClip(three(true), 'clipb00000', { trackId: null, start: 130 }, media);
    const returned = moveClip(lifted, 'clipb00000', { trackId: mainTrack(lifted).id, start: 100 }, media);
    expect(returned.tracks).toHaveLength(1);
    expect(order(returned)).toBe('abc');
  });

  it('does not create a second track for a clip that already has its own', () => {
    const lifted = moveClip(three(true), 'clipb00000', { trackId: null, start: 130 }, media);
    const again = moveClip(lifted, 'clipb00000', { trackId: null, start: 150 }, media);
    expect(again.tracks[0]!.id).toBe(lifted.tracks[0]!.id);
    expect(again.tracks[0]!.clips[0]!.start).toBe(150);
  });

  it('never puts sound on a video track', () => {
    const document = addAsset(three(true), MUSIC, media, { at: 0 })!;
    const moved = moveClip(document.document, document.clipId, { trackId: 'track000x', start: 20 }, media);
    expect(moved.tracks.map((track) => track.kind)).toEqual(['video', 'audio']);
  });
});

describe('removing and duplicating', () => {
  it('closes the gap on the magnetic track', () => {
    expect(spans(mainClips(removeClip(twoClips(), 'clipfirst1')))).toEqual([[0, 60]]);
  });

  it('leaves a gap without the magnet unless ripple is asked for', () => {
    const document = twoClips({ magnet: false });
    expect(spans(mainClips(removeClip(document, 'clipfirst1')))).toEqual([[100, 160]]);
    expect(spans(mainClips(removeClip(document, 'clipfirst1', { ripple: true })))).toEqual([[0, 60]]);
  });

  it('keeps the main track even when it is empty', () => {
    const document = removeClip(removeClip(twoClips(), 'clipfirst1'), 'clipsecond');
    expect(document.tracks).toHaveLength(1);
    expect(documentDuration(document)).toBe(0);
  });

  it('places a duplicate after the original', () => {
    const { document, clipId } = duplicateClip(twoClips(), 'clipfirst1', media)!;
    expect(mainClips(document).map((item) => item.id)).toEqual(['clipfirst1', clipId, 'clipsecond']);
    expect(spans(mainClips(document))).toEqual([[0, 100], [100, 200], [200, 260]]);
  });

  it('removes all clips of a deleted asset', () => {
    const { document } = duplicateClip(twoClips(), 'clipfirst1', media)!;
    expect(mainClips(removeAssetClips(document, VIDEO)).map((item) => item.id)).toEqual(['clipsecond']);
  });
});

describe('adding a title', () => {
  const film = documentWith([{ kind: 'video', clips: [clip({ asset: VIDEO, duration: 300 })] }]);
  const titleAt = (at: number, document = film) => {
    const added = addTitle(document, 'Son', at);
    const { clip: title } = locateClip(added.document, added.clipId)!;
    return { from: title.start, to: clipEnd(title), length: documentDuration(added.document), fadeOut: title.fadeOut };
  };

  it('never makes the video longer', () => {
    expect(titleAt(60)).toEqual({ from: 60, to: 150, length: 300, fadeOut: 9 });
    expect(titleAt(250)).toEqual({ from: 250, to: 300, length: 300, fadeOut: 9 });
    // Nobody could read it in the last moment, so it starts earlier.
    expect(titleAt(290)).toEqual({ from: 210, to: 300, length: 300, fadeOut: 9 });
    expect(titleAt(300)).toEqual({ from: 210, to: 300, length: 300, fadeOut: 9 });
  });

  it('works in a very short and in an empty video', () => {
    const short = documentWith([{ kind: 'video', clips: [clip({ asset: VIDEO, duration: 5 })] }]);
    expect(titleAt(3, short)).toEqual({ from: 0, to: 5, length: 5, fadeOut: 5 });
    expect(titleAt(0, createDocument('Boş'))).toMatchObject({ from: 0, to: 90, length: 90 });
  });
});

describe('clip properties', () => {
  it('limits values to their valid range', () => {
    const document = updateClip(twoClips(), 'clipfirst1', { volume: 11, layout: { scale: 0, opacity: 4, x: -70 } });
    expect(mainClips(document)[0]).toMatchObject({ volume: 9, layout: { scale: 0.1, opacity: 1, x: -20 } });
    expect(documentSchema.safeParse(document).success).toBe(true);
  });

  it('change the colours one by one and leave nothing behind when all are back', () => {
    const change = (document: ProjectDocument, color: Parameters<typeof updateClip>[2]['color']) => updateClip(document, 'clipfirst1', { color });
    const warm = change(change(twoClips(), { temperature: 0.4 }), { exposure: 5 });
    expect(mainClips(warm)[0]).toMatchObject({ color: { temperature: 0.4, exposure: 3, contrast: 0 } });
    expect(mainClips(change(warm, { temperature: 0, exposure: 0 }))[0]).toMatchObject({ color: null });
    expect(mainClips(change(warm, null))[0]).toMatchObject({ color: null });
  });

  it('set the strength of an effect without losing the others', () => {
    const set = (document: ProjectDocument, kind: 'shake' | 'glow', amount: number) => updateClip(document, 'clipfirst1', { effect: { kind, amount } });
    const both = set(set(twoClips(), 'shake', 0.3), 'glow', 0.6);
    expect(mainClips(both)[0]).toMatchObject({ effects: [{ kind: 'shake', amount: 0.3, at: 0, duration: null }, { kind: 'glow', amount: 0.6 }] });
    expect(mainClips(set(both, 'shake', 0))[0]).toMatchObject({ effects: [{ kind: 'glow', amount: 0.6 }] });
    expect(documentSchema.safeParse(both).success).toBe(true);
  });

  it('never lets the fades exceed the clip', () => {
    let document = updateClip(twoClips(), 'clipfirst1', { fadeIn: 70 });
    document = updateClip(document, 'clipfirst1', { fadeOut: 70 });
    expect(mainClips(document)[0]).toMatchObject({ fadeIn: 70, fadeOut: 30 });
  });

  it('detaches audio in sync and mutes the picture', () => {
    const { document } = detachAudio(twoClips(), 'clipfirst1', media)!;
    expect(mainClips(document)[0]).toMatchObject({ muted: true });
    expect(document.tracks[1]!.clips).toMatchObject([
      { kind: 'audio', assetId: VIDEO, start: 0, duration: 100, sourceStart: 50, muted: false },
    ]);
    expect(documentSchema.safeParse(document).success).toBe(true);
  });

  it('cannot detach audio that does not exist or was already detached', () => {
    expect(detachAudio(twoClips(), 'clipsecond', media)).toBeNull();
    const { document } = detachAudio(twoClips(), 'clipfirst1', media)!;
    expect(detachAudio(document, 'clipfirst1', media)).toBeNull();
  });
});

describe('settings', () => {
  it('closes gaps when the magnet is switched on', () => {
    const loose = removeClip(twoClips({ magnet: false }), 'clipfirst1');
    expect(spans(mainClips(updateSettings(loose, { magnet: true })))).toEqual([[0, 60]]);
  });

  it('keeps cuts tight when the frame rate changes', () => {
    const document = setFrameRate(splitClip(twoClips({ magnet: false }), 'clipfirst1', 37)!.document, 25, media);
    const clips = mainClips(document);
    expect(clips[0]!.start).toBe(0);
    expect(clipEnd(clips[0]!)).toBe(clips[1]!.start);
    expect(clipEnd(clips[1]!)).toBe(clips[2]!.start);
    expect(documentDuration(document)).toBe(Math.round((160 * 25) / 30));
  });
});

describe('frame rate rounding', () => {
  it('never asks for more frames than the source has', () => {
    // 3 and 297 frames at 30 fps are 2.5 and 247.5 at 25 fps: both round up.
    const document = documentWith([
      { kind: 'video', clips: [clip({ asset: VIDEO, id: 'clipfirst1', sourceStart: 3, duration: 297 })] },
    ]);
    const converted = mainClips(setFrameRate(document, 25, media))[0] as VideoClip;
    expect(converted.sourceStart + converted.duration).toBe(250);
  });

  it('keeps single-frame clips apart when frames get scarcer', () => {
    const slivers = [0, 1, 2, 3, 4].map((start) =>
      clip({ asset: VIDEO, id: `sliver000${start}`, start, duration: 1, sourceStart: start }),
    );
    const document = documentWith([{ kind: 'video', clips: slivers }], { magnet: false, fps: 60 });
    const converted = setFrameRate(document, 24, media);
    expect(documentSchema.safeParse(converted).success).toBe(true);
    expect(mainClips(converted)).toHaveLength(5);
  });
});

describe('snapping', () => {
  it('offers clip edges and the playhead, without the dragged clip', () => {
    expect(snapTargets(twoClips(), 33, 'clipfirst1').toSorted((a, b) => a - b)).toEqual([0, 33, 100, 160]);
  });

  it('picks the smallest correction within the tolerance', () => {
    expect(findSnap([95, 195], [0, 100, 198], 6)).toEqual({ delta: 3, target: 198 });
    expect(findSnap([90], [100], 6)).toBeNull();
  });
});

describe('nearestFreeStart', () => {
  const clips = [clip({ asset: VIDEO, start: 50, duration: 50 }), clip({ asset: VIDEO, start: 120, duration: 80 })];
  it.each([
    { desired: 0, duration: 50, expected: 0 },
    { desired: 10, duration: 50, expected: 0 },
    { desired: 60, duration: 20, expected: 30 },
    { desired: 95, duration: 20, expected: 100 },
    { desired: 130, duration: 60, expected: 200 },
    { desired: 500, duration: 60, expected: 500 },
  ])('$duration frames near $desired go to $expected', ({ desired, duration, expected }) => {
    expect(nearestFreeStart(clips, desired, duration)).toBe(expected);
  });
});

import { describe, expect, it } from 'vitest';
import {
  createTrack,
  documentSchema,
  type Clip,
  type Motion,
  type Transition,
} from '../../src/core/document.ts';
import { fittedSize, panTo } from '../../src/core/framing.ts';
import { effectLevel, motionAt } from '../../src/core/motion.ts';
import { duckLevel, soundLevel, soundPieces, speechIntervals } from '../../src/core/sound.ts';
import { handlesOf, sourceFrameAt } from '../../src/core/source-time.ts';
import { createTitle, setClipSpeed, splitClip, trimClip, updateClip } from '../../src/core/timeline.ts';
import { piecesOf } from '../../src/core/transition.ts';
import { clip, documentWith, frameMap, media, MUSIC, PHOTO, SHORT_VIDEO, VIDEO } from './helpers.ts';

const transition = (kind: Transition['kind'], duration: number): Transition => ({ kind, duration, direction: 'left' });

describe('older documents', () => {
  it('get neutral values for everything that was added later', () => {
    const old = {
      version: 1,
      name: 'Eski proje',
      settings: { aspect: '16:9', fps: 30, background: '#000000', magnet: true, autoFormat: false },
      tracks: [
        {
          id: 'track0000001',
          kind: 'video',
          muted: false,
          hidden: false,
          clips: [
            {
              id: 'clip00000001',
              kind: 'video',
              assetId: VIDEO,
              start: 0,
              duration: 30,
              sourceStart: 5,
              volume: 1,
              muted: false,
              fadeIn: 0,
              fadeOut: 0,
              layout: { fit: 'contain', scale: 1, x: 0, y: 0, rotation: 0, opacity: 1 },
            },
          ],
        },
      ],
    };
    const document = documentSchema.parse(old);
    expect(document).toMatchObject({ look: null, captions: null, settings: { loudness: null } });
    expect(document.tracks[0]!.clips[0]).toMatchObject({
      speed: 1,
      duck: 1,
      motion: null,
      transition: null,
      pane: null,
      color: null,
      effects: [],
    });
  });
});

describe('speed', () => {
  const one = (change: Parameters<typeof clip>[0]) => documentWith([{ kind: 'video', clips: [clip(change)] }]);

  it('keeps the part of the source that is shown', () => {
    const document = one({ asset: VIDEO, sourceStart: 30, duration: 60 });
    const id = document.tracks[0]!.clips[0]!.id;
    const fast = setClipSpeed(document, id, 2, media).tracks[0]!.clips[0]!;
    expect(fast).toMatchObject({ sourceStart: 30, duration: 30, speed: 2 });
    const slow = setClipSpeed(document, id, 0.5, media).tracks[0]!.clips[0]!;
    expect(slow).toMatchObject({ sourceStart: 30, duration: 120, speed: 0.5 });
  });

  it('cuts at the picture under the playhead', () => {
    const document = one({ asset: VIDEO, sourceStart: 10, duration: 40, speed: 1.5 });
    const before = frameMap(document.tracks[0]!);
    const cut = splitClip(document, document.tracks[0]!.clips[0]!.id, 13)!;
    expect(cut.document.tracks[0]!.clips).toHaveLength(2);
    expect(frameMap(cut.document.tracks[0]!)).toEqual(before);
  });

  it('lets a clip grow as far as its source reaches at that speed', () => {
    // 300 frames in the source, of which 100 lie before the clip.
    const document = one({ asset: VIDEO, sourceStart: 100, duration: 10, speed: 2 });
    const { id } = document.tracks[0]!.clips[0]!;
    expect(trimClip(document, id, 'end', 9999, media).tracks[0]!.clips[0]!.duration).toBe(100);
    const wide = trimClip(document, id, 'start', -9999, media).tracks[0]!.clips[0]!;
    expect(wide).toMatchObject({ start: -50, duration: 60, sourceStart: 0 });
  });
});

describe('camera moves', () => {
  const zoom: Motion = { easing: 'linear', keys: [{ at: 0, x: 0, y: 0, scale: 1 }, { at: 10, x: 0.5, y: 0, scale: 4 }] };

  it('hold still outside of their keys and zoom evenly in between', () => {
    expect(motionAt(zoom, -5)).toMatchObject({ x: 0, scale: 1 });
    expect(motionAt(zoom, 50)).toMatchObject({ x: 0.5, scale: 4 });
    expect(motionAt(zoom, 5).x).toBeCloseTo(0.25);
    expect(motionAt(zoom, 5).scale).toBeCloseTo(2);
  });

  it('start and end gently, and do not overshoot on the way', () => {
    const smooth: Motion = {
      easing: 'smooth',
      keys: [0, 0.1, 0.8, 0.82].map((x, index) => ({ at: index * 10, x, y: 0, scale: 1 })),
    };
    const path = Array.from({ length: 31 }, (_, frame) => motionAt(smooth, frame).x);
    for (let index = 1; index < path.length; index += 1) expect(path[index]!).toBeGreaterThanOrEqual(path[index - 1]! - 1e-9);
    expect(path[1]! - path[0]!).toBeLessThan(0.01);
    expect(Math.max(...path)).toBeLessThanOrEqual(0.82 + 1e-9);
  });

  it('stay on the same picture when a clip is cut', () => {
    const document = documentWith([{ kind: 'video', clips: [clip({ asset: PHOTO, duration: 20, motion: zoom })] }]);
    const before = Array.from({ length: 20 }, (_, frame) => motionAt(zoom, frame).scale);
    const { clips } = splitClip(document, document.tracks[0]!.clips[0]!.id, 7)!.document.tracks[0]!;
    const after = clips.flatMap((item) =>
      Array.from({ length: item.duration }, (_, frame) => motionAt((item as typeof item & { motion: Motion }).motion, frame).scale),
    );
    after.forEach((scale, index) => expect(scale).toBeCloseTo(before[index]!));
  });
});

describe('effects', () => {
  it('die away like an impact, or last as long as the clip', () => {
    const hit = { kind: 'shake' as const, amount: 0.8, at: 10, duration: 20 };
    expect(effectLevel(hit, 100, 9)).toBe(0);
    expect(effectLevel(hit, 100, 10)).toBeCloseTo(0.8);
    expect(effectLevel(hit, 100, 20)).toBeLessThan(0.4);
    expect(effectLevel(hit, 100, 30)).toBe(0);
    expect(effectLevel({ ...hit, at: 0, duration: null }, 100, 99)).toBe(0.8);
  });
});

describe('transitions', () => {
  const windowOf = (first: Clip, second: Clip) =>
    piecesOf([first, { ...second, start: first.duration }], (item) => handlesOf(item, media, 30))[1]!.enter;

  it('are centred on the cut when both sources have frames to spare', () => {
    const window = windowOf(
      clip({ asset: VIDEO, duration: 60 }),
      clip({ asset: VIDEO, sourceStart: 100, duration: 60, transition: transition('dissolve', 20) }),
    );
    expect(window).toMatchObject({ before: 10, after: 10 });
  });

  it('move to the side that has frames, and shrink when neither has enough', () => {
    const startsAtZero = clip({ asset: VIDEO, sourceStart: 0, duration: 60, transition: transition('dissolve', 20) });
    expect(windowOf(clip({ asset: VIDEO, duration: 60 }), startsAtZero)).toMatchObject({ before: 0, after: 20 });
    const usedUp = clip({ asset: SHORT_VIDEO, duration: 120 });
    expect(windowOf(usedUp, startsAtZero)).toBeNull();
    // Black needs no second picture, so it works without spare frames.
    expect(windowOf(usedUp, { ...startsAtZero, transition: transition('black', 20) } as Clip)).toMatchObject({ before: 10, after: 10 });
  });

  it('are plain cuts after a gap', () => {
    const second = clip({ asset: VIDEO, start: 61, sourceStart: 90, duration: 30, transition: transition('dissolve', 20) });
    const pieces = piecesOf([clip({ asset: VIDEO, duration: 60 }), second], (item) => handlesOf(item, media, 30));
    expect(pieces[1]!.enter).toBeNull();
  });

  it('do not multiply when a clip is cut', () => {
    const document = documentWith([
      { kind: 'video', clips: [clip({ asset: VIDEO, sourceStart: 50, duration: 60, transition: transition('push', 10) })] },
    ]);
    const { clips } = splitClip(document, document.tracks[0]!.clips[0]!.id, 30)!.document.tracks[0]!;
    expect(clips.map((item) => (item.kind === 'video' ? item.transition?.kind : null))).toEqual(['push', undefined]);
  });
});

describe('framing', () => {
  const portrait = { width: 1080, height: 1920 };
  const source = { width: 1920, height: 1080 };

  it('keeps a subject in view without showing the edge of the picture', () => {
    expect(fittedSize(source, portrait, 'cover').height).toBe(1920);
    const middle = panTo({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, source, portrait, 1);
    expect(middle.x).toBeCloseTo(0);
    const left = panTo({ x: 0.3, y: 0.5 }, { x: 0.5, y: 0.5 }, source, portrait, 1);
    // 20 % of a picture that is 3413 pixels wide, on a canvas of 1080 pixels.
    expect(left.x).toBeCloseTo((0.2 * 1920 * (1920 / 1080)) / 1080);
    const corner = panTo({ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, source, portrait, 1);
    expect(corner.x).toBeCloseTo((1920 * (1920 / 1080) - 1080) / 2 / 1080);
    expect(corner.y).toBeCloseTo(0);
  });
});

describe('sound', () => {
  const voice = clip({ asset: VIDEO, start: 60, sourceStart: 30, duration: 120 });
  const music = clip({ asset: MUSIC, duration: 600, volume: 0.5, duck: 0.25 });
  const document = documentWith([
    { kind: 'video', clips: [voice] },
    { kind: 'audio', clips: [music] },
  ]);
  const speech = { [VIDEO]: [[2, 3], [3.5, 4], [9, 9.5]] as const };

  it('knows when somebody speaks on the timeline', () => {
    // Seconds 2 to 4 of the source are frames 60 to 120 there, 30 later on the timeline. The pause is too short to count.
    expect(speechIntervals(document, speech)).toEqual([{ from: 90, to: 150 }]);
  });

  it('lowers music under speech, and only there', () => {
    const intervals = speechIntervals(document, speech);
    const piece = soundPieces(document, media).find((item) => item.clip.assetId === MUSIC)!;
    expect(soundLevel(piece, 0, intervals, 30)).toBe(0.5);
    expect(soundLevel(piece, 120, intervals, 30)).toBeCloseTo(0.125);
    expect(soundLevel(piece, 400, intervals, 30)).toBe(0.5);
    const voicePiece = soundPieces(document, media).find((item) => item.clip.assetId === VIDEO)!;
    expect(soundLevel(voicePiece, 120, intervals, 30)).toBe(1);
  });

  it('moves the level without jumps', () => {
    const intervals = [{ from: 100, to: 130 }, { from: 300, to: 310 }];
    let previous = duckLevel(intervals, 0, 30, 0.2);
    for (let frame = 0.25; frame < 400; frame += 0.25) {
      const level = duckLevel(intervals, frame, 30, 0.2);
      expect(Math.abs(level - previous)).toBeLessThan(0.05);
      previous = level;
    }
  });

  it('crossfades with constant power', () => {
    const cut = documentWith([
      {
        kind: 'video',
        clips: [
          clip({ asset: VIDEO, duration: 60 }),
          clip({ asset: VIDEO, start: 60, sourceStart: 100, duration: 60, transition: transition('dissolve', 20) }),
        ],
      },
    ]);
    const [first, second] = soundPieces(cut, media) as [ReturnType<typeof soundPieces>[0], ReturnType<typeof soundPieces>[0]];
    expect([first.until, second.from]).toEqual([70, 50]);
    for (const frame of [50, 55, 60, 65, 70]) {
      const [a, b] = [soundLevel(first, frame, [], 30), soundLevel(second, frame, [], 30)];
      expect(a * a + b * b).toBeCloseTo(1);
    }
    expect(sourceFrameAt(second.clip, second.from - second.clip.start)).toBe(90);
  });
});

describe('titles', () => {
  it('ignore changes that belong to other clips', () => {
    const title = createTitle('Merhaba', 30);
    const document = { ...documentWith([]), tracks: [{ ...createTrack('video'), clips: [title] }] };
    const next = updateClip(document, title.id, { volume: 0.2, color: { exposure: 1 }, text: 'Selam', style: { size: 0.2 } });
    expect(next.tracks[0]!.clips[0]).toEqual({ ...title, text: 'Selam', style: { ...title.style, size: 0.2 } });
    expect(documentSchema.safeParse(next).success).toBe(true);
  });
});

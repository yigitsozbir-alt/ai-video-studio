import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, type ClipLayout, type ProjectDocument, type VideoClip } from '../../src/core/document.ts';
import { fittedSize } from '../../src/core/framing.ts';
import { effectAmount, motionAt, withEffect } from '../../src/core/motion.ts';
import { CAMERA_MOVES, framingOf, setFraming, type SlowMove } from '../../src/core/slow-move.ts';
import { addTitle, updateClip } from '../../src/core/timeline.ts';
import { clip, documentWith, media, VIDEO } from './helpers.ts';

const id = 'slowmoveclip';
const shot = (change: Partial<VideoClip> = {}) =>
  documentWith([{ kind: 'video', clips: [clip({ asset: VIDEO, id, duration: 90, ...change })] }]);
const first = (document: ProjectDocument) => document.tracks[0]!.clips[0] as VideoClip;
const frame = { width: 1920, height: 1080 };

/** Edges of the picture at a frame, as parts of the canvas. */
function edgesAt({ layout, motion }: VideoClip, at: number) {
  const move = motionAt(motion, at);
  const size = fittedSize(media[VIDEO]!, frame, layout.fit);
  const [halfWidth, halfHeight] = [size.width / frame.width, size.height / frame.height].map((part) => (part * layout.scale * move.scale) / 2);
  const [x, y] = [0.5 + layout.x + move.x, 0.5 + layout.y + move.y];
  return { left: x - halfWidth!, right: x + halfWidth!, top: y - halfHeight!, bottom: y + halfHeight! };
}

const anyMove = fc.record({
  kind: fc.constantFrom(...CAMERA_MOVES),
  amount: fc.integer({ min: 2, max: 50 }).map((value) => value / 100),
});
const anyLayout = fc.record({
  scale: fc.integer({ min: 30, max: 300 }).map((value) => value / 100),
  x: fc.integer({ min: -50, max: 50 }).map((value) => value / 100),
  y: fc.integer({ min: -50, max: 50 }).map((value) => value / 100),
});

describe('slow camera moves', () => {
  it('are recognised again after they were chosen', () => {
    fc.assert(
      fc.property(anyMove, anyLayout, (move, layout) => {
        const next = setFraming(shot(), id, { layout, move }, media);
        const framing = framingOf(first(next));
        expect(framing.isFree).toBe(false);
        expect(framing.move?.kind).toBe(move.kind);
        expect(framing.move?.amount).toBeCloseTo(move.amount, 5);
        for (const [key, value] of Object.entries(layout)) expect(framing.layout[key as keyof ClipLayout]).toBeCloseTo(value, 3);
      }),
    );
  });

  it('go where their name says', () => {
    const middleOf = (move: SlowMove, at: number) => {
      const { left, right, top, bottom } = edgesAt(first(setFraming(shot(), id, { move }, media)), at);
      return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left };
    };
    const between = (kind: SlowMove['kind']) => {
      const [start, end] = [middleOf({ kind, amount: 0.2 }, 0), middleOf({ kind, amount: 0.2 }, 90)];
      return { x: end.x - start.x, y: end.y - start.y, growth: end.width / start.width };
    };
    expect(between('in').growth).toBeCloseTo(1.2, 5);
    expect(between('out').growth).toBeCloseTo(1 / 1.2, 5);
    // The picture goes the other way than the camera.
    expect(between('left').x).toBeCloseTo(0.2, 5);
    expect(between('right').x).toBeCloseTo(-0.2, 5);
    expect(between('up').y).toBeCloseTo(0.2, 5);
    expect(between('down').y).toBeCloseTo(-0.2, 5);
  });

  it('never uncover the edge of a picture that fills the frame', () => {
    fc.assert(
      fc.property(anyMove, fc.integer({ min: 100, max: 300 }), fc.integer({ min: 0, max: 40 }), (move, size, transition) => {
        const document = shot({ transition: transition < 2 ? null : { kind: 'dissolve', duration: transition, direction: 'left' } });
        const next = first(setFraming(document, id, { layout: { ...DEFAULT_LAYOUT, fit: 'cover', scale: size / 100 }, move }, media));
        for (let at = -transition; at <= next.duration; at += 5) {
          const { left, right, top, bottom } = edgesAt(next, at);
          expect(Math.max(left, top)).toBeLessThan(1e-6);
          expect(Math.min(right, bottom)).toBeGreaterThan(1 - 1e-6);
        }
      }),
    );
  });

  it('stay when the picture gets another size or place', () => {
    const moving = setFraming(shot(), id, { move: { kind: 'in', amount: 0.1 } }, media);
    const larger = setFraming(moving, id, { layout: { scale: 1.5, x: 0.2 } }, media);
    expect(framingOf(first(larger))).toEqual({ layout: { ...DEFAULT_LAYOUT, scale: 1.5, x: 0.2 }, move: { kind: 'in', amount: expect.closeTo(0.1, 5) }, isFree: false });
    expect(first(setFraming(larger, id, { move: null }, media))).toMatchObject({ motion: null, layout: { scale: 1.5, x: 0.2 } });
  });

  it('take the place of a camera that follows somebody', () => {
    const keys = [
      { at: 0, x: 0, y: 0, scale: 1 },
      { at: 45, x: 0.2, y: 0.1, scale: 1.2 },
      { at: 90, x: -0.1, y: 0, scale: 1 },
    ];
    const following = updateClip(shot(), id, { layout: { scale: 2 }, motion: { easing: 'smooth', keys } });
    expect(framingOf(first(following))).toMatchObject({ move: null, isFree: true });
    // Its size can be changed without losing the way.
    expect(first(setFraming(following, id, { layout: { scale: 2.5 } }, media))).toMatchObject({ layout: { scale: 2.5 }, motion: { keys } });
    // What was in the middle of the shot stays in view.
    const still = first(setFraming(following, id, { move: null }, media));
    expect(still.motion).toBeNull();
    expect(still.layout).toMatchObject({ scale: 2.4, x: 0.2, y: 0.1 });
  });
});

describe('a part of the frame', () => {
  const paneOf = (document: ProjectDocument) => first(document).pane;

  it('stays inside the canvas', () => {
    const half = setFraming(shot(), id, { pane: { x: 0.5, y: 0, width: 0.5, height: 1 } }, media);
    expect(paneOf(half)).toEqual({ x: 0.5, y: 0, width: 0.5, height: 1, radius: 0 });
    // What becomes wider moves away from the edge.
    expect(paneOf(setFraming(half, id, { pane: { width: 0.8 } }, media))).toMatchObject({ x: expect.closeTo(0.2, 5), width: 0.8 });
    expect(paneOf(setFraming(half, id, { pane: { x: 3, height: 0, radius: 2 } }, media))).toEqual({ x: 0.5, y: 0, width: 0.5, height: 0.05, radius: 0.5 });
    expect(paneOf(setFraming(half, id, { pane: null }, media))).toBeNull();
    expect(paneOf(setFraming(half, id, { layout: { scale: 1.2 } }, media))).toEqual(paneOf(half));
  });

  it('keeps the camera inside the picture when its shape changes', () => {
    const moving = setFraming(shot(), id, { layout: { fit: 'cover' }, move: { kind: 'left', amount: 0.1 } }, media);
    // An upright half of the frame shows only the middle of a wide picture, so there is more than enough beside it.
    const half = first(setFraming(moving, id, { pane: { width: 0.5 } }, media));
    expect(half.motion!.keys.map(({ scale }) => scale)).toEqual([1, 1]);
    expect(first(moving).motion!.keys.map(({ scale }) => scale)).toEqual([expect.closeTo(1.1, 5), expect.closeTo(1.1, 5)]);
    expect(framingOf(half).move).toMatchObject({ kind: 'left', amount: expect.closeTo(0.1, 5) });
    expect(first(setFraming(setFraming(moving, id, { pane: { width: 0.5 } }, media), id, { pane: null }, media)).motion).toEqual(first(moving).motion);
  });

  it('shows the same part of the picture in another shape', () => {
    /** The point of the picture in the middle of its frame, as a part of the picture. */
    const middleOf = (document: ProjectDocument, at: number) => {
      const { layout, motion, pane } = first(document);
      const area = { width: frame.width * (pane?.width ?? 1), height: frame.height * (pane?.height ?? 1) };
      const size = fittedSize(media[VIDEO]!, area, layout.fit);
      const move = motionAt(motion, at);
      const [x, y] = [layout.x + move.x, layout.y + move.y];
      const scale = layout.scale * move.scale;
      return { x: 0.5 - (x * area.width) / (size.width * scale), y: 0.5 - (y * area.height) / (size.height * scale) };
    };
    const keys = [{ at: 0, x: 0.1, y: 0, scale: 1 }, { at: 50, x: -0.2, y: 0.1, scale: 1.3 }, { at: 90, x: 0, y: 0, scale: 1.1 }];
    const walk = updateClip(shot(), id, { layout: { fit: 'cover', scale: 2, x: 0.3, y: -0.1 }, motion: { easing: 'smooth', keys } });
    const half = setFraming(walk, id, { pane: { width: 0.5 } }, media);
    for (const at of [0, 25, 50, 90]) {
      const [before, after] = [middleOf(walk, at), middleOf(half, at)];
      expect([after.x, after.y]).toEqual([expect.closeTo(before.x, 5), expect.closeTo(before.y, 5)]);
    }
    // A wide frame cannot show the edge of the picture in its middle without an empty stripe beside it.
    const edge = setFraming(setFraming(shot(), id, { layout: { fit: 'cover' }, pane: { width: 0.25 } }, media), id, { layout: { x: 1.5 } }, media);
    expect(middleOf(edge, 0).x).toBeCloseTo(0.125, 5);
    expect(first(setFraming(edge, id, { pane: null }, media)).layout.x).toBeCloseTo(0, 5);
    // One that was moved out of the frame on purpose stays there.
    const outside = updateClip(shot(), id, { layout: { fit: 'cover', x: 0.7 } });
    expect(first(setFraming(outside, id, { pane: { height: 0.5 } }, media)).layout.x).toBeCloseTo(0.7, 5);
  });

  it('means nothing for a title', () => {
    const { document, clipId } = addTitle(shot(), 'Başlık', 0);
    const next = setFraming(document, clipId, { pane: { width: 0.5 }, layout: { y: 0.2 } }, media);
    const title = next.tracks[0]!.clips[0]!;
    expect(title).toMatchObject({ kind: 'text', layout: { y: 0.2 } });
    expect(title).not.toHaveProperty('pane');
  });
});

describe('effects of a clip', () => {
  const hit = { kind: 'shake' as const, amount: 0.5, at: 20, duration: 10 };

  it('get stronger and weaker together and keep their time', () => {
    const effects = [hit, { ...hit, at: 50, amount: 0.25 }, { kind: 'glow' as const, amount: 0.3, at: 0, duration: null }];
    expect(effectAmount(effects, 'shake')).toBe(0.5);
    expect(withEffect(effects, 'shake', 0.8).map(({ amount, at }) => [amount, at])).toEqual([[0.8, 20], [0.4, 50], [0.3, 0]]);
    expect(withEffect(effects, 'shake', 0)).toEqual([effects[2]]);
  });

  it('last as long as the clip when they are new', () => {
    expect(withEffect([hit], 'leak', 0.4)).toEqual([hit, { kind: 'leak', amount: 0.4, at: 0, duration: null }]);
    expect(effectAmount([hit], 'leak')).toBe(0);
  });
});

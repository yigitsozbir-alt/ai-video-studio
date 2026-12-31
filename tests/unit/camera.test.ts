import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT } from '../../src/core/document.ts';
import { fittedSize, type Size } from '../../src/core/framing.ts';
import { motionAt } from '../../src/core/motion.ts';
import { calmestWay, cameraFor, isCropped, type Camera, type Sighting } from '../../src/director/camera.ts';
import { compilePlan } from '../../src/director/compile.ts';
import { looksFor, secondsToLook, sightingOf } from '../../src/director/follow.ts';
import type { Footage } from '../../src/director/footage.ts';
import type { PictureItem } from '../../src/director/plan.ts';
import type { Source } from '../../src/director/source.ts';
import { mapOf, photo, planOf, video } from '../support/director.ts';

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
/** Part of the width of a wide picture that an upright crop shows. */
const SLICE = 0.3164;

type View = Parameters<typeof cameraFor>[1];
const view = (change: Partial<View> = {}): View => ({
  ...{ source: WIDE, area: TALL, fps: 25, frames: 100, before: 0, after: 0, sightings: [], cuts: [] },
  frameAt: (second) => Math.round(second * 25),
  ...change,
});
const item = (change: Partial<PictureItem> = {}) => ({ id: 's1', source: 'V1', why: '', ...change }) as PictureItem;
/** Something small around a point. */
const seen = (second: number, x: number, y = 0.5, size = 0.1): Sighting => ({ second, x, y, width: size, height: size, main: { x, y } });

/** The part of the source that is in the frame. */
function shown({ layout, motion }: Camera, frame: number, source: Size = WIDE, area: Size = TALL) {
  const { x, y, scale } = motionAt(motion, frame);
  const size = fittedSize(source, area, layout.fit);
  const [width, height] = [size.width * layout.scale * scale, size.height * layout.scale * scale];
  return {
    ...{ x: 0.5 - ((layout.x + x) * area.width) / width, y: 0.5 - ((layout.y + y) * area.height) / height },
    ...{ width: area.width / width, height: area.height / height },
  };
}

describe('crops by hand', () => {
  it('stay as somebody has placed them', () => {
    const layout = { ...DEFAULT_LAYOUT, scale: 1.4, x: 0.2, rotation: 3 };
    const placed = item({ placed: { layout }, zoom: 2, focus: { x: 0, y: 0 }, move: { kind: 'in' } });
    expect(cameraFor(placed, view())).toEqual({ layout, motion: null, notes: [] });
    expect(isCropped(placed, WIDE, TALL)).toBe(false);
  });

  it('put a point of the source in the middle, as far as there is picture', () => {
    const camera = cameraFor(item({ focus: { x: 0.7, y: 0.5 } }), view());
    expect(camera.motion).toBeNull();
    expect(shown(camera, 0)).toMatchObject({ x: expect.closeTo(0.7, 3), width: expect.closeTo(SLICE, 3), height: expect.closeTo(1, 3) });
    const edge = shown(cameraFor(item({ focus: { x: 1, y: 0 }, zoom: 2 }), view()), 0);
    expect(edge.x + edge.width / 2).toBeCloseTo(1, 3);
    expect(edge.y - edge.height / 2).toBeCloseTo(0, 3);
  });

  it('go from point to point at the seconds of the source, and change the zoom on the way', () => {
    const path = [{ second: 0, x: 0.3, y: 0.5 }, { second: 2, x: 0.6, y: 0.4, zoom: 2 }];
    const camera = cameraFor(item({ path, zoom: 1.25 }), view());
    expect(shown(camera, 0)).toMatchObject({ x: expect.closeTo(0.3, 3), height: expect.closeTo(0.8, 3) });
    expect(shown(camera, 50)).toMatchObject({ x: expect.closeTo(0.6, 3), y: expect.closeTo(0.4, 3), height: expect.closeTo(0.5, 3) });
    expect(shown(camera, 90)).toEqual(shown(camera, 50));
  });

  it('are only a matter for pictures that do not fit', () => {
    expect(isCropped(item(), WIDE, TALL)).toBe(true);
    expect(isCropped(item({ fit: 'whole' }), WIDE, TALL)).toBe(false);
    expect(isCropped(item({ fit: 'whole', zoom: 1.5 }), WIDE, TALL)).toBe(true);
    expect(isCropped(item(), WIDE, WIDE)).toBe(false);
  });
});

describe('a crop that follows its subject', () => {
  it('stands still while the subject stays close to the middle', () => {
    const camera = cameraFor(item(), view({ sightings: [seen(0, 0.5), seen(2, 0.55), seen(4, 0.52)] }));
    expect(camera.motion).toBeNull();
    expect(shown(camera, 0).x).toBeCloseTo(0.525, 2);
  });

  it('goes after a subject that crosses the picture, without a jolt', () => {
    const sightings = Array.from({ length: 9 }, (_, index) => seen(index / 2, 0.2 + index * 0.075));
    const camera = cameraFor(item(), view({ sightings }));
    const places = Array.from({ length: 101 }, (_, frame) => shown(camera, frame).x);
    for (const { second, x, width } of sightings) {
      const place = places[Math.round(second * 25)]!;
      expect(Math.abs(place - x) + width / 2).toBeLessThan(SLICE / 2);
    }
    const steps = places.slice(1).map((place, index) => place - places[index]!);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(Math.max(...steps)).toBeLessThan(Math.min(...steps) * 1.5);
  });

  it('does not repeat every small movement of the subject', () => {
    // Forwards and back again, all the time.
    const sightings = Array.from({ length: 9 }, (_, index) => seen(index / 2, 0.5 + (index % 2) * 0.03 + index * 0.02));
    const camera = cameraFor(item(), view({ sightings }));
    const places = Array.from({ length: 101 }, (_, frame) => shown(camera, frame).x);
    for (const [index, place] of places.slice(1).entries()) expect(place).toBeGreaterThanOrEqual(places[index]! - 1e-6);
  });

  it('jumps where the source itself jumps to another view', () => {
    const camera = cameraFor(item(), view({ sightings: [seen(0, 0.3), seen(1.9, 0.3), seen(2.1, 0.7), seen(4, 0.7)], cuts: [50] }));
    expect(shown(camera, 49).x).toBeCloseTo(0.3, 2);
    expect(shown(camera, 50).x).toBeCloseTo(0.7, 2);
  });

  it('shows the part that matters of something too wide, and says how much is lost', () => {
    const car: Sighting = { second: 1, x: 0.5, y: 0.5, width: 0.6, height: 0.4, main: { x: 0.75, y: 0.5 } };
    const camera = cameraFor(item(), view({ sightings: [car] }));
    const { x, width } = shown(camera, 0);
    // From its front backwards, and nothing that lies beside it.
    expect(x + width / 2).toBeGreaterThan(0.78);
    expect(x + width / 2).toBeLessThan(0.84);
    expect(camera.notes.join()).toMatch(/takes 60% of the width of the source and the crop shows 32%/);
  });

  it('keeps the air above a tall subject instead of cutting off its head', () => {
    const person: Sighting = { second: 1, x: 0.5, y: 0.6, width: 0.3, height: 0.8, main: { x: 0.5, y: 0.28 } };
    const { y, height } = shown(cameraFor(item({ zoom: 1.6 }), view({ source: TALL, sightings: [person] })), 0, TALL);
    expect(y - height / 2).toBeLessThan(0.2);
  });

  it('moves on through the frames that only a transition shows', () => {
    const sightings = [seen(0, 0.3), seen(4, 0.7)];
    const camera = cameraFor(item(), view({ sightings, before: 10, after: 10 }));
    expect(shown(camera, -5).x).toBeLessThan(shown(camera, 0).x);
    expect(shown(camera, 105).x).toBeGreaterThan(shown(camera, 100).x);
  });

  it('names a crop that would have to race', () => {
    const { notes } = cameraFor(item(), view({ sightings: [seen(0, 0.2), seen(0.6, 0.8), seen(1.2, 0.2)], frames: 30 }));
    expect(notes.join()).toMatch(/looks hectic/);
  });

  it('never bends more than it has to', () => {
    const gate = fc.record({ gap: fc.integer({ min: 1, max: 40 }), middle: fc.double({ min: 0, max: 1, noNaN: true }), play: fc.double({ min: 0, max: 0.2, noNaN: true }) });
    fc.assert(
      fc.property(fc.array(gate, { minLength: 1, maxLength: 14 }), (row) => {
        let at = 0;
        const gates = row.map(({ gap, middle, play }) => ({ at: (at += gap), low: middle - play, high: middle + play }));
        const way = calmestWay(gates);
        const length = (values: number[]) => values.slice(1).reduce((sum, value, index) => sum + Math.abs(value - values[index]!), 0);
        for (const [index, { low, high }] of gates.entries()) {
          expect(way[index]).toBeGreaterThanOrEqual(low - 1e-9);
          expect(way[index]).toBeLessThanOrEqual(high + 1e-9);
        }
        // Going from middle to middle is another way through, and never a shorter one.
        expect(length(way)).toBeLessThanOrEqual(length(gates.map(({ low, high }) => (low + high) / 2)) + 1e-3);
      }),
    );
  });
});

describe('camera moves', () => {
  it('travel past the subject with picture on both sides', () => {
    const camera = cameraFor(item({ move: { kind: 'right', amount: 0.2 }, focus: { x: 0.5, y: 0.5 } }), view({ source: TALL }));
    const [start, middle, end] = [0, 50, 100].map((frame) => shown(camera, frame, TALL));
    expect(start!.x).toBeLessThan(middle!.x);
    expect(end!.x).toBeGreaterThan(middle!.x);
    expect(middle!.x).toBeCloseTo(0.5, 2);
    expect(start!.x - start!.width / 2).toBeGreaterThanOrEqual(-1e-3);
    expect(end!.x + end!.width / 2).toBeLessThanOrEqual(1 + 1e-3);
  });

  it('stay where they are when the picture does not reach both edges', () => {
    // An upright picture in a wide frame, with black on both sides.
    const beside = { fit: 'whole', zoom: 2, move: { kind: 'left' } } as const;
    const camera = cameraFor(item(beside), view({ source: TALL, area: WIDE }));
    expect(camera.layout.scale).toBe(2);
    expect(shown(camera, 0, TALL, WIDE).x).toBeCloseTo(shown(camera, 100, TALL, WIDE).x, 5);
    expect(camera.notes.join()).toMatch(/move left needs fit fill/);
    expect(cameraFor(item({ ...beside, zoom: 4 }), view({ source: TALL, area: WIDE })).notes).toEqual([]);
  });

  it('go closer while the crop follows', () => {
    const camera = cameraFor(item({ move: { kind: 'in', amount: 0.3 } }), view({ sightings: [seen(0, 0.3), seen(4, 0.7)] }));
    expect(shown(camera, 100).width / shown(camera, 0).width).toBeCloseTo(1 / 1.3, 1);
    expect(shown(camera, 100).x).toBeGreaterThan(shown(camera, 0).x + 0.2);
  });
});

/* ------------------------------------------------------------------ */

const footage = (source: Source, subjects: Array<{ start: number; end: number; subject: string }> = []): Footage => ({
  ...source,
  ...{ directory: '', recordedAt: null, turn: 0, file: { kind: source.kind as 'video', file: '', duration: source.media.duration, width: source.media.width, height: source.media.height } },
  observation: {
    ...{ version: 2, summary: '', cast: [] },
    moments: subjects.map(({ start, end, subject }) => ({
      ...{ start, end, subject, what: '', shot: 'wide', upright: 'easy', events: [], quality: 3, interest: 3, problems: '', best: { start, end }, peak: null },
    })),
  },
});

describe('looking for the subject', () => {
  it('looks more often where the picture moves', () => {
    const calm = secondsToLook(video('V1'), [2, 10]);
    const busy = secondsToLook(video('V1', { pan: 40 }), [2, 10]);
    expect(calm.length).toBeLessThan(8);
    expect(busy.length).toBeGreaterThan(calm.length);
    expect(busy.length).toBeLessThanOrEqual(14);
    for (const seconds of [calm, busy]) {
      expect(seconds[0]!).toBeLessThan(2.5);
      expect(seconds.at(-1)!).toBeGreaterThan(9.5);
      expect(seconds).toEqual(seconds.toSorted((a, b) => a - b));
    }
  });

  it('keeps most of its looks when a shot is trimmed, so they are paid for once', () => {
    const source = video('V1', { pan: 20 });
    const [before, after] = [secondsToLook(source, [2, 10]), secondsToLook(source, [2.4, 9.1])];
    expect(after.filter((second) => before.includes(second)).length).toBeGreaterThanOrEqual(after.length - 2);
  });

  it('sees every view of a source that is edited already, and short shots once', () => {
    const cut = secondsToLook(video('V1', { cuts: [3, 3.8] }), [2, 5]);
    expect(cut.some((second) => second > 3 && second < 3.8)).toBe(true);
    expect(secondsToLook(video('V1'), [2.1, 2.5])).toHaveLength(1);
    expect(secondsToLook(photo('P1'), [0, 4])).toEqual([0]);
  });

  it('is only needed for crops that nobody placed by hand', () => {
    const sources = mapOf(video('V1'), video('V2', { width: 1080, height: 1920 }));
    const plan = planOf(
      [
        { source: 'V1', in: 1, out: 3 },
        { source: 'V1', in: 5, out: 6, focus: { x: 0.2, y: 0.5 } },
        { source: 'V2', in: 1, out: 3 },
        { source: 'V1', in: 7, out: 8, fit: 'blur' },
        { source: 'V1', in: 12, out: 13, subject: 'the red kite' },
      ],
      { format: { aspect: '9:16', fps: 25 }, overlays: [{ id: 'o1', source: 'V1', in: 9, until: { shot: 's3' }, start: { shot: 's3' }, why: '', box: { x: 0, y: 0, width: 1, height: 0.3 } }] },
    );
    const compiled = compilePlan(plan, { sources });
    const known = new Map([...sources].map(([label, source]) => [label, footage(source, [{ start: 0, end: 4, subject: 'the dog' }, { start: 4, end: 20, subject: 'the kite' }])]));
    const looks = looksFor(plan, compiled, known);
    expect([...new Set(looks.map(({ item: id, subject }) => `${id} ${subject}`))]).toEqual(['s1 the dog', 's5 the red kite']);
  });

  it('turns pixels into parts of the picture, and refuses nonsense', () => {
    const alone = { left: 0, top: 0, width: 640, height: 360 };
    const box = { left: 64, top: 36, right: 192, bottom: 180, x: 180, y: 60 };
    const sighting = {
      ...{ second: 3, x: expect.closeTo(0.2), y: expect.closeTo(0.3), width: expect.closeTo(0.2), height: expect.closeTo(0.4) },
      main: { x: expect.closeTo(0.281, 2), y: expect.closeTo(1 / 6, 2) },
    };
    expect(sightingOf(box, 3, alone)).toMatchObject(sighting);
    expect(sightingOf({ left: 200, top: 36, right: 100, bottom: 180, x: 0, y: 0 }, 3, alone)).toBeNull();
    // A point outside of the box is taken to its edge.
    expect(sightingOf({ left: 0, top: 0, right: 64, bottom: 36, x: 640, y: 360 }, 3, alone)!.main).toEqual({ x: 0.1, y: 0.1 });
    // On a sheet the pixels count from its corner, and the box of another picture is not taken for this one.
    const onSheet = { left: 932, top: 308, width: 640, height: 360 };
    const moved = { left: box.left + 932, right: box.right + 932, x: box.x + 932, top: box.top + 308, bottom: box.bottom + 308, y: box.y + 308 };
    expect(sightingOf(moved, 3, onSheet)).toMatchObject(sighting);
    expect(sightingOf(box, 3, onSheet)).toBeNull();
  });
});

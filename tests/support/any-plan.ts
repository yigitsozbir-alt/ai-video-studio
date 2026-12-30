import fc from 'fast-check';
import { planSchema, withoutNulls, type Plan } from '../../src/director/plan.ts';
import type { SourceMap } from '../../src/director/source.ts';
import { line, mapOf, music, photo, planOf, video } from './director.ts';

/** Random plans, made of parts that mostly fit together. */

export const footage: SourceMap = mapOf(
  video('V1', { lines: [line(2, 'bir iki üç'), line(9, 'dört beş')], cuts: [1.5, 3.21] }),
  video('V2', { width: 720, height: 1280, duration: 7, hasAudio: false }),
  photo('P1'),
  music('S1'),
  music('S2', { tempo: 97, first: 0.31, duration: 30 }),
);

const optional = <T,>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined });
const unit = fc.double({ min: 0, max: 1, noNaN: true });
const point = fc.record({ x: unit, y: unit });
const moment = fc.double({ min: 0, max: 7, noNaN: true });
/** Mostly things that exist, so most plans are possible. */
const rarely = <T,>(...values: T[]) => fc.oneof({ weight: 8, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.constantFrom(...values) });

const anchor = fc.record({ shot: fc.constantFrom('s1', 's1', 's1', 's2'), second: rarely(0.5) });
const ending = fc.record({ shot: fc.constantFrom('s2', 's2', 's2', 's1'), second: rarely(3) });
const box = fc.constantFrom({ x: 0, y: 0, width: 1, height: 0.5 }, { x: 0, y: 0.5, width: 1, height: 0.5 }, { x: 0.6, y: 0.1, width: 0.3, height: 0.25, radius: 0.02 });

const picture = {
  fit: optional(fc.constantFrom('fill', 'whole', 'blur')),
  zoom: fc.oneof({ weight: 8, arbitrary: optional(fc.constantFrom(1, 1.4)) }, { weight: 1, arbitrary: fc.constant(5) }),
  move: optional(fc.record({ kind: fc.constantFrom('in', 'out', 'left', 'right', 'up', 'down') })),
  focus: optional(point),
  path: optional(fc.array(fc.record({ second: moment, x: unit, y: unit, zoom: optional(fc.constantFrom(1, 2)) }), { minLength: 1, maxLength: 4 })),
  box: rarely(...[0, 1, 2]).chain((index) => (index === undefined ? fc.constant(undefined) : box)),
  color: rarely({ exposure: 0.3 }, { saturation: -1, contrast: 0.2 }),
  effects: optional(fc.array(fc.record({ kind: fc.constantFrom('shake', 'glow', 'leak'), amount: fc.constantFrom(0.2, 0.6), second: optional(moment), seconds: optional(fc.constantFrom(0.3, 1.2)) }), { minLength: 1, maxLength: 2 })),
};
const sound = {
  volume: rarely(0, 0.4, 2),
  duck: rarely(0, 0.5),
};
const fades = {
  fadeIn: optional(fc.constantFrom(0.2, 9)),
  fadeOut: optional(fc.constantFrom(0.2, 9)),
};

const shot = fc
  .record({
    source: fc.oneof({ weight: 30, arbitrary: fc.constantFrom('V1', 'V2', 'P1', 'blank') }, { weight: 1, arbitrary: fc.constant('V9') }),
    in: fc.double({ min: 0, max: 5, noNaN: true }),
    length: fc.double({ min: 0.05, max: 4, noNaN: true }),
    beats: optional(fc.integer({ min: 1, max: 6 })),
    speed: optional(fc.constantFrom(0.5, 1, 1.7)),
    tighten: optional(fc.constantFrom(0.1, 0.5)),
    punch: optional(fc.constantFrom(0, 0.2)),
    transition: optional(fc.record({ kind: fc.constantFrom('dissolve', 'black', 'whip') })),
    soundLead: optional(fc.constantFrom(0.5, 3)),
    soundTail: optional(fc.constantFrom(0.5, 3)),
    naturalSound: optional(fc.boolean()),
    ...picture,
    ...sound,
    ...fades,
  })
  .map(({ length, beats, tighten, ...rest }) => ({
    ...rest,
    ...(beats === undefined ? { out: Math.min(7, rest.in + length), tighten } : { beats }),
  }));

const overlay = fc
  .record({
    source: fc.constantFrom('V1', 'V2', 'P1'),
    in: optional(fc.constantFrom(0, 1.3)),
    out: optional(fc.constantFrom(2, 5)),
    until: optional(ending),
    start: anchor,
    speed: optional(fc.constantFrom(0.5, 2)),
    opacity: rarely(0.5),
    layer: rarely(3, 60),
    ...picture,
    ...sound,
    ...fades,
  })
  .map(({ out, until, ...rest }) => ({ ...rest, ...(until ? { until } : { out: out ?? 3 }) }));

const title = fc.record({
  text: fc.constantFrom('Bir', 'İki satır\nolan başlık'),
  start: fc.record({ shot: fc.constantFrom('s1', 's1', 's2') }),
  seconds: fc.double({ min: 0.2, max: 9, noNaN: true }),
  x: rarely(0.1, 0.9),
  y: optional(fc.constantFrom(0.2, 0.8)),
  size: optional(fc.constantFrom(0.05, 0.2)),
  animation: optional(fc.constantFrom('none', 'words', 'pop')),
  layer: rarely(0),
  ...fades,
});

const played = fc.record({
  source: fc.constantFrom('V1', 'whoosh', 'riser', 'ding'),
  start: optional(anchor),
  until: optional(ending),
  in: rarely(0.2),
  speed: rarely(1.5),
  ...sound,
  ...fades,
});

const song = fc.record({ source: fc.constantFrom('S1', 'S1', 'S2'), volume: rarely(0.6), in: rarely(4.2), fadeOut: rarely(3) });

const named = <T extends object>(letter: string, items: T[]) => items.map((one, index) => ({ id: `${letter}${index + 1}`, ...one }));

export const anyPlan: fc.Arbitrary<Plan> = fc
  .record({
    shots: fc.array(shot, { minLength: 2, maxLength: 6 }),
    titles: fc.array(title, { maxLength: 3 }),
    overlays: fc.array(overlay, { maxLength: 2 }),
    sounds: fc.array(played, { maxLength: 2 }),
    songs: fc.oneof({ weight: 4, arbitrary: fc.tuple(song) }, { weight: 1, arbitrary: fc.constant([]) }, { weight: 1, arbitrary: fc.tuple(song, song) }),
    shotVolume: rarely(0, 0.5),
    aspect: fc.constantFrom('9:16', '16:9', '1:1'),
    look: rarely({ letterbox: 2.39, contrast: 0.1 }),
  })
  .map(({ shots, titles, overlays, sounds, songs, shotVolume, aspect, look }): Plan =>
    planSchema.parse(
      withoutNulls({
        ...planOf(shots as Array<{ source: string }>, { format: { aspect: aspect as '9:16', fps: 25 } }),
        ...{ titles: named('t', titles), overlays: named('o', overlays).map((one) => ({ ...one, why: '' })), sounds: named('x', sounds) },
        // A second piece of music takes over with a later shot.
        music: named('m', [...songs]).map((one, index) => ({ ...one, ...(index > 0 && { start: { shot: 's2' } }) })),
        ...{ captions: {}, shotVolume, look },
      }),
    ),
  );

export const anySightings = fc.array(fc.record({ second: moment, x: unit, y: unit, width: unit, height: unit, main: point }), { maxLength: 6 });

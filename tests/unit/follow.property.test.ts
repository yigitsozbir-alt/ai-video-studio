import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { clipEnd, findDocumentProblem, isPlayingClip, isVisualClip, type Clip, type ProjectDocument } from '../../src/core/document.ts';
import { settle } from '../../src/core/follow.ts';
import { sourceFrameAt } from '../../src/core/source-time.ts';
import { detachAudio, removeClip } from '../../src/core/timeline.ts';
import { mainTrack } from '../../src/core/tracks.ts';
import { compilePlan, mediaOf, PlanProblems, type Compiled } from '../../src/director/compile.ts';
import { planSchema, withoutNulls, type Plan } from '../../src/director/plan.ts';
import { anyPlan, footage } from '../support/any-plan.ts';
import { changeByHand } from '../support/by-hand.ts';
import { mapOf, music, photo, planOf, video } from '../support/director.ts';

function filmFrom(plan: Plan, sources = footage): Compiled | null {
  try {
    return compilePlan(plan, { sources });
  } catch (error) {
    if (error instanceof PlanProblems) return null;
    throw error;
  }
}

/** What can be seen and heard when. */
const timeline = (document: Pick<ProjectDocument, 'tracks'>) =>
  document.tracks
    .flatMap(({ clips }) => clips)
    .map((clip) => {
      const name = clip.kind === 'text' ? clip.text : clip.assetId;
      const source = isPlayingClip(clip) ? ` from ${clip.sourceStart.toFixed(3)} at ${clip.speed}` : '';
      return `${clip.kind} ${name}: ${clip.start}–${clipEnd(clip)}${source}`;
    })
    .toSorted();

const times = (clips: readonly Clip[]) => clips.map(({ id, start, duration }) => `${id} ${start} ${duration}`).join();
const sideClips = (document: ProjectDocument) => document.tracks.filter((track) => track !== mainTrack(document)).flatMap(({ clips }) => clips);
const lastPicture = (document: ProjectDocument) => mainTrack(document).clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0);
const isWithin = (clip: Clip, shot: Clip) => clip.start >= shot.start && clipEnd(clip) <= clipEnd(shot);

/** Frames of the source between what is heard and what is seen where both run together. */
function distanceOf(sound: Clip, picture: Clip): number | null {
  if (sound.kind !== 'audio' || picture.kind !== 'video' || sound.assetId !== picture.assetId || sound.speed !== picture.speed) return null;
  const areTogether = Math.min(clipEnd(sound), clipEnd(picture)) > Math.max(sound.start, picture.start);
  return areTogether ? Math.abs(sound.sourceStart - sourceFrameAt(picture, sound.start - picture.start)) : null;
}

const optional = <T,>(...values: T[]) => fc.option(fc.constantFrom(...values), { nil: undefined });
const part = fc.integer({ min: 0, max: 999 }).map((value) => value / 1000);

/** Every shot has footage of its own, so no sound fits another picture by accident. */
const takes = mapOf(...[1, 2, 3, 4, 5, 6].map((number) => video(`V${number}`)), photo('P1'), music('S1'), music('S2', { duration: 30 }));

const shot = fc
  .record({
    source: fc.constantFrom('video', 'video', 'video', 'P1', 'blank'),
    in: fc.double({ min: 8, max: 10, noNaN: true }),
    length: fc.double({ min: 0.3, max: 3, noNaN: true }),
    speed: optional(0.5, 1, 1.7),
    soundLead: optional(0.4, 3),
    soundTail: optional(0.4, 3),
    naturalSound: optional(true, false),
  })
  .map(({ source, in: from, length, ...rest }) => (source === 'video' ? { source, in: from, out: from + length, ...rest } : { source, out: length }));

const item = fc.record({
  kind: fc.constantFrom('title', 'overlay', 'sound', 'effect'),
  first: part,
  last: part,
  isInside: fc.boolean(),
  from: part,
  to: part,
});

/** A plan with things on single shots and across several of them, from cut to cut. */
const filmAcrossCuts = fc
  .record({ shots: fc.array(shot, { minLength: 2, maxLength: 6 }), items: fc.array(item, { maxLength: 5 }), hasMusic: fc.boolean(), gone: part })
  .map(({ shots, items, hasMusic, gone }) => {
    const planned = planOf(shots.map((one, index) => ({ ...one, source: one.source === 'video' ? `V${index + 1}` : one.source })));
    const bare = filmFrom(planSchema.parse(withoutNulls(planned)), takes);
    if (!bare) return null;
    const lists = { titles: [] as unknown[], overlays: [] as unknown[], sounds: [] as unknown[] };
    for (const [index, { kind, first, last, isInside, from, to }] of items.entries()) {
      const [a, b] = [Math.floor(first * shots.length), Math.floor(last * shots.length)];
      const placed = bare.shots[a]!;
      const frames = placed.end - placed.start;
      // At least a frame long, and never up to the end of the shot by accident.
      const start = Math.floor(from * (frames - 2));
      const length = 1 + Math.floor(to * (frames - start - 2));
      const time = isInside
        ? { start: { shot: placed.shot.id, second: start / 25 }, until: { shot: placed.shot.id, second: (start + length) / 25 } }
        : { start: { shot: `s${Math.min(a, b) + 1}` }, until: { shot: `s${Math.max(a, b) + 1}` } };
      const id = `${kind[0]}${index}`;
      if (kind === 'title') lists.titles.push({ id, text: `Yazı ${index}`, ...time });
      if (kind === 'overlay') lists.overlays.push({ id, source: 'P1', why: '', ...time });
      if (kind === 'sound') lists.sounds.push({ id, source: 'S2', ...time });
      if (kind === 'effect') lists.sounds.push({ id, source: 'whoosh', start: time.start });
    }
    const music = hasMusic ? [{ id: 'm1', source: 'S1' }] : [];
    const plan = planSchema.parse(withoutNulls({ ...planned, ...lists, music }));
    return { plan, goneId: `s${Math.floor(gone * shots.length) + 1}` };
  });

/** Trims, deletes, moves, copies and changes of speed, and new titles and detached sound in between. */
const anyCut = fc.record({ kind: fc.constantFrom(0, 1, 3, 4, 5, 6, 11, 12, 15), which: part, amount: part, other: part });

const anyFilm = fc.oneof(
  anyPlan.map((plan) => filmFrom(plan)),
  { weight: 2, arbitrary: filmAcrossCuts.map((random) => random && filmFrom(random.plan, takes)) },
);

describe('a film whose shots are changed by hand', () => {
  it('stays together', () => {
    let [changes, titles, voices] = [0, 0, 0];
    fc.assert(
      fc.property(anyFilm, fc.array(anyCut, { minLength: 1, maxLength: 6 }), (film, steps) => {
        if (!film) return;
        const media = mediaOf(film.sources);
        // Some of the sounds are taken out of their pictures first.
        const detached = mainTrack(film.document).clips.filter(({ id }) => id.charCodeAt(5) % 3 === 0);
        let before = detached.reduce((document, { id }) => detachAudio(document, id, media)?.document ?? document, film.document);
        for (const step of steps) {
          const after = changeByHand(before, step, media);
          expect(findDocumentProblem(after)).toBeNull();
          const [old, now] = [mainTrack(before), mainTrack(after)];
          const change = `${JSON.stringify(step)}\n${timeline(before).join('\n')}\n→\n${timeline(after).join('\n')}`;
          const wasChanged = times(old.clips) !== times(now.clips);
          if (wasChanged) {
            changes += 1;
            const [clips, later] = [sideClips(before), new Map(sideClips(after).map((clip) => [clip.id, clip]))];
            for (const clip of clips) {
              const is = later.get(clip.id);
              if (now.clips.some(({ id }) => id === clip.id)) continue;
              const shot = old.clips.find((one) => isWithin(clip, one));
              const newShot = shot && now.clips.find(({ id }) => id === shot.id);
              if (shot && newShot && isVisualClip(clip) && clip.duration < shot.duration) {
                titles += 1;
                expect(is && isWithin(is, newShot), change).toBe(true);
              }
              for (const picture of old.clips) {
                const newPicture = now.clips.find(({ id }) => id === picture.id);
                if (distanceOf(clip, picture) === null || distanceOf(clip, picture)! > 1 || !is || !newPicture) continue;
                voices += 1;
                expect(distanceOf(is, newPicture) ?? 0, change).toBeLessThanOrEqual(1.5);
              }
              // Only what somebody took out of its picture may go on without one.
              const isVoice = old.clips.some((picture) => distanceOf(clip, picture) !== null);
              if (is && !isVoice && clipEnd(clip) <= lastPicture(before) && lastPicture(after) > 0) {
                const lifted = [...later.values()].filter(({ id }) => old.clips.some((one) => one.id === id)).map(clipEnd);
                expect(clipEnd(is), change).toBeLessThanOrEqual(Math.max(lastPicture(after), ...lifted));
              }
            }
            // While somebody drags, the same change is settled again and again.
            const isMove = step.kind === 4 || step.kind === 5;
            if (!isMove) expect(settle(after, { before, media }), change).toEqual(after);
          }
          before = after;
        }
      }),
      { numRuns: 1500 },
    );
    expect(Math.min(changes, titles, voices), `${changes} changes, ${titles} titles, ${voices} voices`).toBeGreaterThan(100);
  });
});

/** The shot below most of a clip, if hardly anything of it lies on others. */
function ownerOf(clip: Clip, { shots }: Compiled): string | null {
  const common = shots.map(({ start, end }) => Math.min(clipEnd(clip), end) - Math.max(clip.start, start));
  const most = Math.max(...common);
  const outside = clip.duration - most;
  const isWholeFilm = clip.kind === 'audio' && clip.start === 0 && clipEnd(clip) === shots.at(-1)!.end;
  return outside <= 25 && outside < clip.duration / 2 && !isWholeFilm ? shots[common.indexOf(most)]!.shot.id : null;
}

/** The plan of the same film without one of its shots. */
function withoutShot(plan: Plan, compiled: Compiled, goneId: string): Plan {
  const index = plan.shots.findIndex(({ id }) => id === goneId);
  const clips = new Map(compiled.document.tracks.flatMap((track) => track.clips.map((clip) => [compiled.items[clip.id], clip])));
  type Item = { id: string; source?: string; start?: { shot: string; second?: number }; until?: { shot: string } };
  const adapt = <T extends Item>(items: T[] | undefined) =>
    items?.flatMap((one): T[] => {
      const clip = clips.get(one.id);
      if (!clip) return [];
      const owner = one.source === 'whoosh' ? one.start!.shot : ownerOf(clip, compiled);
      if (owner === goneId) return [];
      return [{
        ...one,
        ...(one.start?.shot === goneId && { start: { shot: plan.shots[index + 1]!.id } }),
        ...(one.until?.shot === goneId && { until: { shot: plan.shots[index - 1]!.id } }),
      }];
    });
  return {
    ...plan,
    shots: plan.shots.toSpliced(index, 1),
    ...{ titles: adapt(plan.titles), overlays: adapt(plan.overlays), sounds: adapt(plan.sounds) },
  };
}

describe('deleting a shot', () => {
  it('does the same as making the film without it', () => {
    let films = 0;
    fc.assert(
      fc.property(filmAcrossCuts, (random) => {
        const compiled = random && filmFrom(random.plan, takes);
        if (!random || !compiled) return;
        const { plan, goneId } = random;
        const clips = mainTrack(compiled.document).clips.filter(({ id }) => compiled.items[id] === goneId);
        const wanted = filmFrom(withoutShot(plan, compiled, goneId), takes);
        if (clips.length !== 1 || !wanted) return;
        const made = removeClip(compiled.document, clips[0]!.id);
        // The director may begin a shot a little earlier or later when another one comes before it.
        if (timeline({ tracks: [mainTrack(made)] }).join() !== timeline({ tracks: [mainTrack(wanted.document)] }).join()) return;
        films += 1;
        expect(timeline(made)).toEqual(timeline(wanted.document));
      }),
      { numRuns: 1500 },
    );
    expect(films).toBeGreaterThan(500);
  });
});

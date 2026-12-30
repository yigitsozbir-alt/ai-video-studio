import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  clipEnd,
  createDocument,
  documentSchema,
  FRAME_RATES,
  type ProjectDocument,
} from '../../src/core/document.ts';
import { commit, createHistory, redo, undo } from '../../src/core/history.ts';
import { sourceFrameCount } from '../../src/core/time.ts';
import {
  addAsset,
  detachAudio,
  duplicateClip,
  mainTrack,
  moveClip,
  removeClip,
  setFrameRate,
  settle,
  splitClip,
  trimClip,
  updateClip,
  updateSettings,
} from '../../src/core/timeline.ts';
import { frameMap, media, MUSIC, PHOTO, SHORT_VIDEO, VIDEO } from './helpers.ts';

/**
 * Random editing sessions. Hand-written examples check the cases we thought of;
 * these look for the sequences we did not.
 */

const assetIds = [VIDEO, SHORT_VIDEO, MUSIC, PHOTO];
const frame = fc.integer({ min: -50, max: 900 });
const pick = fc.nat({ max: 1000 });

const operation = fc.oneof(
  fc.record({ type: fc.constant('add' as const), asset: fc.constantFrom(...assetIds), at: frame, overlay: fc.boolean() }),
  fc.record({ type: fc.constant('split' as const), clip: pick, frame }),
  fc.record({ type: fc.constant('trim' as const), clip: pick, edge: fc.constantFrom('start' as const, 'end' as const), frame }),
  fc.record({ type: fc.constant('move' as const), clip: pick, track: fc.option(pick), start: frame }),
  fc.record({ type: fc.constant('remove' as const), clip: pick, ripple: fc.boolean() }),
  fc.record({ type: fc.constant('duplicate' as const), clip: pick }),
  fc.record({ type: fc.constant('detach' as const), clip: pick }),
  fc.record({ type: fc.constant('fade' as const), clip: pick, fadeIn: frame, fadeOut: frame }),
  fc.record({ type: fc.constant('magnet' as const), on: fc.boolean() }),
  fc.record({ type: fc.constant('fps' as const), fps: fc.constantFrom(...FRAME_RATES) }),
);
type Operation = typeof operation extends fc.Arbitrary<infer T> ? T : never;

function choose<T>(items: T[], index: number): T | undefined {
  return items.length === 0 ? undefined : items[index % items.length];
}

function apply(document: ProjectDocument, op: Operation): ProjectDocument {
  if (op.type === 'add') return addAsset(document, op.asset, media, op)?.document ?? document;
  if (op.type === 'magnet') return updateSettings(document, { magnet: op.on });
  if (op.type === 'fps') return setFrameRate(document, op.fps, media);
  const clipId = choose(document.tracks.flatMap((track) => track.clips), op.clip)?.id;
  if (!clipId) return document;
  switch (op.type) {
    case 'split':
      return splitClip(document, clipId, op.frame)?.document ?? document;
    case 'trim':
      return settle(trimClip(document, clipId, op.edge, op.frame, media));
    case 'move': {
      const trackId = op.track === null ? null : (choose(document.tracks, op.track)?.id ?? null);
      return moveClip(document, clipId, { trackId, start: op.start });
    }
    case 'remove':
      return removeClip(document, clipId, op);
    case 'duplicate':
      return duplicateClip(document, clipId)?.document ?? document;
    case 'detach':
      return detachAudio(document, clipId, media)?.document ?? document;
    case 'fade':
      return updateClip(document, clipId, op);
  }
}

function assertHealthy(document: ProjectDocument) {
  const parsed = documentSchema.safeParse(document);
  expect(parsed.success ? null : parsed.error.issues[0]?.message).toBeNull();
  const main = mainTrack(document);
  for (const track of document.tracks) {
    if (track.id !== main.id) expect(track.clips.length).toBeGreaterThan(0);
    for (const clip of track.clips) {
      if (clip.kind === 'image') continue;
      const total = sourceFrameCount(media[clip.assetId as keyof typeof media].duration, document.settings.fps);
      expect(clip.sourceStart + clip.duration).toBeLessThanOrEqual(total);
    }
  }
  if (document.settings.magnet) {
    main.clips.forEach((clip, index) => {
      expect(clip.start).toBe(index === 0 ? 0 : clipEnd(main.clips[index - 1]!));
    });
  }
}

describe('random editing sessions', () => {
  it('never produce an invalid document', () => {
    fc.assert(
      fc.property(fc.array(operation, { maxLength: 40 }), (operations) => {
        let document = createDocument('Test');
        for (const op of operations) {
          document = apply(document, op);
          assertHealthy(document);
        }
      }),
      { numRuns: 400 },
    );
  });

  it('can be undone and redone step by step', () => {
    fc.assert(
      fc.property(fc.array(operation, { maxLength: 25 }), (operations) => {
        let history = createHistory(createDocument('Test'));
        const states = [history.present];
        for (const op of operations) {
          const next = apply(history.present, op);
          if (next !== history.present) states.push(next);
          history = commit(history, next);
        }
        for (let index = states.length - 1; index >= 0; index -= 1) {
          expect(history.present).toBe(states[index]);
          history = undo(history);
        }
        for (const state of states) {
          expect(history.present).toBe(state);
          history = redo(history);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('do not modify the document they start from', () => {
    fc.assert(
      fc.property(fc.array(operation, { maxLength: 12 }), operation, (setup, op) => {
        const document = setup.reduce(apply, createDocument('Test'));
        const before = structuredClone(document);
        apply(document, op);
        expect(document).toEqual(before);
      }),
      { numRuns: 200 },
    );
  });
});

/**
 * The magnetic track modelled as a plain list of frames. Cutting, removing and
 * reordering are trivial there, so it can check the real implementation.
 */
describe('magnetic track against a list of frames', () => {
  const pieces = fc.array(
    fc.record({ asset: fc.constantFrom(VIDEO, SHORT_VIDEO), from: fc.nat({ max: 60 }), length: fc.integer({ min: 1, max: 59 }) }),
    { minLength: 1, maxLength: 6 },
  );

  function build(list: { asset: string; from: number; length: number }[]) {
    let document = createDocument('Test');
    for (const piece of list) {
      const added = addAsset(document, piece.asset, media, { at: 0 })!;
      const start = mainTrack(added.document).clips.at(-1)!.start;
      document = settle(trimClip(added.document, added.clipId, 'start', start + piece.from, media));
      document = settle(trimClip(document, added.clipId, 'end', start + piece.length, media));
    }
    return document;
  }

  it('shows exactly the frames that were asked for', () => {
    fc.assert(
      fc.property(pieces, (list) => {
        const expected = list.flatMap((piece) =>
          Array.from({ length: piece.length }, (_, index) => `${piece.asset}@${piece.from + index}`),
        );
        expect(frameMap(mainTrack(build(list)))).toEqual(expected);
      }),
    );
  });

  it('removes exactly the frames between two cuts', () => {
    fc.assert(
      fc.property(pieces, fc.nat(), fc.nat(), fc.nat(), (list, which, a, b) => {
        const document = build(list);
        const clip = choose(mainTrack(document).clips, which)!;
        const [from, to] = [clip.start + (a % clip.duration), clip.start + (b % clip.duration)].toSorted((x, y) => x - y) as [number, number];
        fc.pre(to > from);
        const expected = frameMap(mainTrack(document)).toSpliced(from, to - from);

        // What a user does: cut, cut, delete the piece in the middle.
        let cut = document;
        let middle = clip.id;
        const first = splitClip(cut, clip.id, from);
        if (first) ({ document: cut, rightId: middle } = first);
        cut = splitClip(cut, middle, to)!.document;
        expect(frameMap(mainTrack(cut))).toEqual(frameMap(mainTrack(document)));
        expect(frameMap(mainTrack(removeClip(cut, middle)))).toEqual(expected);
      }),
    );
  });

  it('keeps every frame when clips are reordered', () => {
    fc.assert(
      fc.property(pieces, fc.nat(), fc.integer({ min: -20, max: 500 }), (list, which, start) => {
        const document = build(list);
        const main = mainTrack(document);
        const moved = moveClip(document, choose(main.clips, which)!.id, { trackId: main.id, start });
        expect(frameMap(mainTrack(moved)).toSorted()).toEqual(frameMap(main).toSorted());
        expect(mainTrack(moved).clips.map((clip) => clip.id).toSorted()).toEqual(main.clips.map((clip) => clip.id).toSorted());
      }),
    );
  });
});

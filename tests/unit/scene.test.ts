import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAPTION_STYLE, documentDuration, NEUTRAL_COLOR, NEUTRAL_LOOK, type ProjectDocument } from '../../src/core/document.ts';
import { partsOf, sceneOf, type Part, type Scene } from '../../src/core/scene.ts';
import { addTitle, removeClip, updateClip, updateLook } from '../../src/core/timeline.ts';
import { anyStep, changeByHand } from '../support/by-hand.ts';
import { clip, documentWith, media, MUSIC, PHOTO, SHORT_VIDEO, VIDEO } from './helpers.ts';

const FPS = 30;

interface Shot {
  asset: string;
  /** Frames. */
  length: number;
  from: number;
}

const anyShot = fc.record({
  asset: fc.constantFrom(VIDEO, VIDEO, SHORT_VIDEO, PHOTO),
  length: fc.integer({ min: 12, max: 110 }),
  from: fc.integer({ min: 0, max: 10 }),
});

/** Shots one after the other, with music and with a line that is said in one of the files. */
function filmOf(shots: Shot[]): ProjectDocument {
  let start = 0;
  const clips = shots.map(({ asset, length, from }) => {
    const one = clip({ asset, start, duration: length, sourceStart: asset === PHOTO ? 0 : from });
    start += length;
    return one;
  });
  const music = clip({ asset: MUSIC, start: 0, duration: Math.min(1800, Math.max(1, start)) });
  const line = { id: 'line0001', assetId: VIDEO, start: 0.5, end: 2.5, text: 'Bir iki üç', times: [0.5, 0.9, 1, 1.6, 2, 2.5] };
  return {
    ...documentWith([{ kind: 'video', clips }, { kind: 'audio', clips: [music] }]),
    captions: { hidden: false, style: DEFAULT_CAPTION_STYLE, lines: [line] },
  };
}

const longFilm = filmOf(
  Array.from({ length: 90 }, (_, index) => ({ asset: index % 4 === 3 ? PHOTO : VIDEO, length: 40 + ((index * 37) % 70), from: (index * 13) % 180 })),
);
const middle = longFilm.tracks[0]!.clips[45]!;

/** All that is drawn at a frame, with times that count from it. */
function drawnAt({ pieces, captions, length: _, ...rest }: Scene, frame: number) {
  const isShown = (from: number, until: number) => from <= frame && until > frame;
  const cues = captions?.cues.filter((cue) => isShown(cue.from, cue.to)) ?? [];
  return {
    ...rest,
    pieces: pieces
      .filter(({ from, until }) => isShown(from, until))
      .map((piece) => ({
        ...{ ...piece, from: piece.from - frame, until: piece.until - frame },
        clip: { ...piece.clip, start: piece.clip.start - frame },
      })),
    captions: cues.map((cue) => ({
      ...{ ...cue, from: cue.from - frame, to: cue.to - frame, style: captions!.style },
      words: cue.words.map((word) => ({ ...word, from: word.from - frame, to: word.to - frame })),
    })),
  };
}

const lookOf = (document: ProjectDocument, part: Part) => JSON.stringify(sceneOf(document, media, part));

/** Seconds of the film that have to be drawn again. */
function drawnAgain(before: ProjectDocument, after: ProjectDocument): number {
  const known = new Set(partsOf(before).map((part) => lookOf(before, part)));
  const missing = partsOf(after).filter((part) => !known.has(lookOf(after, part)));
  return missing.reduce((sum, { from, until }) => sum + until - from, 0) / FPS;
}

describe('dividing a film', () => {
  it('leaves nothing out and repeats nothing', () => {
    fc.assert(
      fc.property(fc.array(anyShot, { minLength: 1, maxLength: 40 }), (shots) => {
        const document = filmOf(shots);
        const parts = partsOf(document);
        expect(parts.map(({ from }) => from)).toEqual([0, ...parts.slice(0, -1).map(({ until }) => until)]);
        expect(parts.at(-1)!.until).toBe(documentDuration(document));
        const lengths = parts.map(({ from, until }) => (until - from) / FPS);
        expect(Math.max(...lengths)).toBeLessThanOrEqual(12);
        expect(Math.min(4, ...lengths.slice(0, -1))).toBe(4);
      }),
    );
  });

  it('begins parts with a cut, and divides a shot that is too long', () => {
    const cuts = new Set(longFilm.tracks[0]!.clips.map(({ start }) => start));
    expect(partsOf(longFilm).every(({ from }) => cuts.has(from))).toBe(true);

    const long = documentWith([{ kind: 'video', clips: [clip({ asset: VIDEO, duration: 1500 })] }]);
    expect(partsOf(long).every(({ from }) => from % (4 * FPS) === 0)).toBe(true);
    // Only music, and nothing to see at the end.
    const heard = documentWith([{ kind: 'video', clips: [] }, { kind: 'audio', clips: [clip({ asset: MUSIC, duration: 900 })] }]);
    expect(partsOf(heard)).toEqual([{ from: 0, until: 360 }, { from: 360, until: 720 }, { from: 720, until: 900 }]);
  });

  it('draws every part like the whole film', () => {
    fc.assert(
      fc.property(fc.array(anyShot, { minLength: 3, maxLength: 14 }), fc.array(anyStep, { maxLength: 12 }), (shots, steps) => {
        const document = steps.reduce((film, step) => changeByHand(film, step, media), filmOf(shots));
        const whole = sceneOf(document, media);
        for (const part of partsOf(document)) {
          const scene = sceneOf(document, media, part);
          for (const frame of [part.from, part.from + 1, Math.floor((part.from + part.until) / 2), part.until - 1]) {
            expect(drawnAt(scene, frame - part.from)).toEqual(drawnAt(whole, frame));
          }
        }
      }),
      { numRuns: 60 },
    );
  });
});

describe('after a change', () => {
  it('draws nothing again when only the sound is different', () => {
    const [video, audio] = longFilm.tracks as [ProjectDocument['tracks'][0], ProjectDocument['tracks'][0]];
    expect(drawnAgain(longFilm, updateClip(longFilm, video.clips[1]!.id, { volume: 0.3, duck: 0.5 }))).toBe(0);
    expect(drawnAgain(longFilm, removeClip(longFilm, audio.clips[0]!.id))).toBe(0);
  });

  it('draws only what is near a scene that went, a title that came and a picture that looks different', () => {
    expect(documentDuration(longFilm) / FPS).toBeGreaterThan(200);
    const changes: Record<string, ProjectDocument> = {
      gone: removeClip(longFilm, middle.id, { ripple: true }),
      titled: addTitle(longFilm, 'Merhaba', middle.start).document,
      brighter: updateClip(longFilm, middle.id, { color: { ...NEUTRAL_COLOR, exposure: 0.4 } }),
    };
    for (const [name, changed] of Object.entries(changes)) {
      const seconds = drawnAgain(longFilm, changed);
      expect(seconds, name).toBeGreaterThan(0);
      expect(seconds, name).toBeLessThan(40);
    }
  });

  it('draws all of it again when the whole film looks different', () => {
    const darker = updateLook(longFilm, { ...NEUTRAL_LOOK, exposure: -0.2 });
    expect(drawnAgain(longFilm, darker)).toBeCloseTo(documentDuration(longFilm) / FPS);
  });

  it('draws the scenes with captions again when their style is different', () => {
    const captions = { ...longFilm.captions!, style: { ...DEFAULT_CAPTION_STYLE, size: 0.09 } };
    const seconds = drawnAgain(longFilm, { ...longFilm, captions });
    expect(seconds).toBeGreaterThan(0);
    const spoken = partsOf(longFilm).filter((part) => sceneOf(longFilm, media, part).captions);
    expect(seconds).toBeCloseTo(spoken.reduce((sum, { from, until }) => sum + until - from, 0) / FPS);
  });
});

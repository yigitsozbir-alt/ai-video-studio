import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { captionCues } from '../../src/core/captions.ts';
import { coverFrames } from '../../src/core/cover.ts';
import { DEFAULT_CAPTION_STYLE, documentDuration, type ProjectDocument } from '../../src/core/document.ts';
import { addTitle } from '../../src/core/timeline.ts';
import { clip, documentWith, PHOTO, VIDEO } from './helpers.ts';

/** Ten seconds of a video in which somebody speaks from the first to the third one, and then a photo. */
function film(photo: Parameters<typeof clip>[0] | null = null): ProjectDocument {
  const clips = [clip({ asset: VIDEO, start: 0, duration: 300, sourceStart: 0 }), ...(photo ? [clip(photo)] : [])];
  const line = { id: 'line0001', assetId: VIDEO, start: 1, end: 3, text: 'Bir iki üç', times: [1, 1.5, 1.6, 2, 2.2, 3] };
  return { ...documentWith([{ kind: 'video', clips }]), captions: { hidden: false, style: DEFAULT_CAPTION_STYLE, lines: [line] } };
}

const wordsAt = (document: ProjectDocument, frame: number) => captionCues(document).some(({ from, to }) => from <= frame && to > frame);

describe('the moments that could be a cover', () => {
  it('are spread over the film and show no words', () => {
    const document = film();
    // The middle of the first part has words.
    expect(wordsAt(document, 50)).toBe(true);
    const frames = coverFrames(document, 3);
    expect(frames).toHaveLength(3);
    expect(frames.map((frame) => wordsAt(document, frame))).toEqual([false, false, false]);
    // The caption stays a little longer than its last word, until frame 102.
    expect(frames.slice(1)).toEqual([151, 250]);
  });

  it('leave out titles and changes between two shots', () => {
    const document = film({ asset: PHOTO, start: 300, duration: 300, transition: { kind: 'dissolve', duration: 100, direction: 'left' } });
    // Where nothing changes is a part of either shot.
    expect(coverFrames(document, 2)).toEqual([expect.any(Number), 500]);
    const { document: titled } = addTitle(document, 'Son', 460);
    expect(coverFrames(titled, 2)[1]).toBe(430);
  });

  it('are the middle of every part when there are words all the time', () => {
    const line = { id: 'line0001', assetId: VIDEO, start: 0, end: 10, text: 'Bir iki üç', times: [0, 3, 3, 6, 6, 10] };
    const document = { ...film(), captions: { hidden: false, style: DEFAULT_CAPTION_STYLE, lines: [line] } };
    expect(coverFrames(document, 2)).toEqual([75, 225]);
    // Hidden captions are not in the way.
    expect(coverFrames({ ...document, captions: { ...document.captions, hidden: true } }, 1)).toEqual([150]);
  });

  it('are frames of the film, in order, however short it is', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 200 }), { minLength: 1, maxLength: 12 }), fc.integer({ min: 1, max: 9 }), (lengths, count) => {
        let start = 0;
        const clips = lengths.map((duration) => {
          const one = clip({ asset: PHOTO, start, duration });
          start += duration;
          return one;
        });
        const document = documentWith([{ kind: 'video', clips }]);
        const frames = coverFrames(document, count);
        expect(frames.length).toBeGreaterThan(0);
        expect(frames.length).toBeLessThanOrEqual(count);
        expect(frames).toEqual(frames.toSorted((a, b) => a - b));
        for (const frame of frames) expect(Number.isInteger(frame) && frame >= 0 && frame < documentDuration(document)).toBe(true);
      }),
    );
  });
});

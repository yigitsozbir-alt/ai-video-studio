import { describe, expect, it } from 'vitest';
import { shotsOf, stampOf, type EditEvent } from '../../src/core/edit.ts';
import { createTitle } from '../../src/core/timeline.ts';
import { clip, documentWith, MUSIC, PHOTO, VIDEO } from './helpers.ts';

describe('the shots of a timeline', () => {
  it('name the seconds of the source, also when it plays faster', () => {
    const document = documentWith([
      {
        kind: 'video',
        clips: [
          clip({ asset: VIDEO, start: 0, duration: 30, sourceStart: 60 }),
          clip({ asset: VIDEO, start: 30, duration: 45, sourceStart: 90, speed: 2 }),
        ],
      },
    ]);
    expect(shotsOf(document)).toEqual([
      { assetId: VIDEO, from: 2, to: 3, seconds: 1 },
      { assetId: VIDEO, from: 3, to: 6, seconds: 1.5 },
    ]);
  });

  it('are empty where nothing or only a title is shown, up to the end of the sound', () => {
    const document = documentWith([
      {
        kind: 'video',
        clips: [
          createTitle('Son', 30, { start: 75, duration: 15 }),
          clip({ asset: PHOTO, start: 30, duration: 45 }),
        ],
      },
      { kind: 'audio', clips: [clip({ asset: MUSIC, start: 0, duration: 120 })] },
    ]);
    const empty = { assetId: null, from: 0, to: 0 };
    expect(shotsOf(document)).toEqual([
      { ...empty, seconds: 1 },
      { ...empty, assetId: PHOTO, seconds: 1.5 },
      { ...empty, seconds: 0.5 },
      { ...empty, seconds: 1 },
    ]);
  });

  it('are none on an empty timeline', () => {
    expect(shotsOf(documentWith([{ kind: 'video', clips: [] }]))).toEqual([]);
  });
});

it('the stamp of the events changes with every new one, also within the same millisecond', () => {
  const first: EditEvent = { at: '2026-01-01T00:00:00.000Z', kind: 'review' };
  const stamps = [[], [first], [first, first], [first, { ...first, at: '2026-01-01T00:00:00.001Z' }]].map(stampOf);
  expect(new Set(stamps).size).toBe(4);
});

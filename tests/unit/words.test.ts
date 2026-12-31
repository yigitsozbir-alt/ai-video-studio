import { describe, expect, it } from 'vitest';
import { countScenes, draftText, filmFacts } from '../../src/film/words.ts';

describe('a film in a few words', () => {
  const shots = [{ assetId: 'a' }, { assetId: null }, { assetId: 'a' }];

  it('counts only what there is to see', () => {
    expect(countScenes(shots)).toBe(2);
    expect(draftText(3, { shots, seconds: 75 })).toBe('3. taslak, 2 sahne, 1:15');
    expect(filmFacts(75, shots, null)).toBe('1:15, 2 sahne');
  });

  it('says nothing about scenes when there are none', () => {
    expect(draftText(1, { shots: [{ assetId: null }], seconds: 5 })).toBe('1. taslak, 0:05');
    expect(filmFacts(5, [], null)).toBe('0:05');
  });
});

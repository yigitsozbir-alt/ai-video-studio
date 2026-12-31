import { describe, expect, it } from 'vitest';
import { countScenes, draftText, filmFacts } from '../../src/film/words.ts';
import { usesText } from '../../src/footage/words.ts';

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

describe('where a file plays', () => {
  it.each([
    [{ timeline: false, versions: [], kept: 0 }, ''],
    [{ timeline: true, versions: [], kept: 0 }, 'timeline’da'],
    [{ timeline: true, versions: [2], kept: 0 }, 'timeline’da ve 2. sürümde'],
    [{ timeline: false, versions: [1, 2, 4], kept: 1 }, '1., 2. ve 4. sürümde ve elle düzenlenen bir kurguda'],
    [{ timeline: true, versions: [1], kept: 3 }, 'timeline’da, 1. sürümde ve elle düzenlenen 3 kurguda'],
  ])('%o', (uses, text) => {
    expect(usesText(uses)).toBe(text);
  });
});

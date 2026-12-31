import { describe, expect, it } from 'vitest';
import { browsersFor } from '../../src/worker/parts.ts';

describe('browsers that draw at the same time', () => {
  it.each([
    // Never more than there are cores for.
    [1080, 4, 16, 4],
    [720, 2, 64, 2],
    // Nor more than there is room for. Large pictures take more of it.
    [1080, 32, 64, 23],
    [1080, 16, 8, 2],
    [2160, 16, 32, 8],
    // One always has to try.
    [2160, 4, 2, 1],
    [1080, 1, 1, 1],
  ])('for %ip on %i cores with %i GB: %i', (shortSide, cores, memory, browsers) => {
    expect(browsersFor(shortSide, { cores, memory })).toBe(browsers);
  });
});

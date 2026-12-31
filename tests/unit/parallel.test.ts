import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { gate } from '../../src/server/parallel.ts';

describe('a gate', () => {
  it('lets no more than its number work at the same time, and everybody in the end', async () => {
    const enter = gate(3);
    let [inside, most] = [0, 0];
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        enter(async () => {
          inside += 1;
          most = Math.max(most, inside);
          await sleep(5 + (index % 3) * 5);
          inside -= 1;
          return index;
        }),
      ),
    );
    expect(results).toEqual(Array.from({ length: 10 }, (_, index) => index));
    expect(most).toBe(3);
  });

  it('gives its place back when something fails', async () => {
    const enter = gate(1);
    await expect(enter(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await expect(enter(() => Promise.resolve('yes'))).resolves.toBe('yes');
  });
});

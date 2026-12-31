import { createHash as nodeHash } from 'node:crypto';
import nodePath from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createHash } from '../../../src/phone/node/crypto.ts';
import pagePath from '../../../src/phone/node/path.ts';
import { setTimeout } from '../../../src/phone/node/timers.ts';

describe('what stands in for Node in the page', () => {
  it('hashes in the same way', () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.string({ maxLength: 200 }), fc.uint8Array({ maxLength: 200 })), { maxLength: 4 }), (parts) => {
        const [expected, actual] = [nodeHash('sha256'), createHash('sha256')];
        for (const part of parts) {
          expected.update(part);
          actual.update(part);
        }
        expect(actual.digest('hex')).toBe(expected.digest('hex'));
      }),
      { numRuns: 500 },
    );
  });

  it('works with paths in the same way', () => {
    const { posix } = nodePath;
    const part = fc.constantFrom('/', 'a', 'video.mp4', '.', '..', '.hidden', 'a.b.c', '/data/projects/', 'x/y');
    fc.assert(
      fc.property(fc.array(part, { minLength: 1, maxLength: 5 }), (parts) => {
        const path = pagePath.join(...parts);
        expect(path.replace(/(.)\/$/, '$1')).toBe(posix.join(...parts).replace(/(.)\/$/, '$1'));
        expect(pagePath.resolve('/', ...parts)).toBe(posix.resolve('/', ...parts));
        expect(pagePath.dirname(path)).toBe(posix.dirname(path));
        expect(pagePath.basename(path)).toBe(posix.basename(path));
        expect(pagePath.basename(path, '.mp4')).toBe(posix.basename(path, '.mp4'));
        expect(pagePath.extname(path)).toBe(posix.extname(path));
      }),
      { numRuns: 2000 },
    );
  });

  it('waits until the time is over or nobody waits any more', async () => {
    expect(await setTimeout(1, 'later')).toBe('later');
    const stop = new AbortController();
    const waiting = setTimeout(60_000, undefined, { signal: stop.signal });
    stop.abort(new Error('stopped'));
    await expect(waiting).rejects.toThrow('stopped');
    await expect(setTimeout(1, undefined, { signal: stop.signal })).rejects.toThrow('stopped');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as module from '../../../src/phone/awake.ts';

/** Keeping the screen on while something is being done. */

let page: EventTarget & { visibilityState: string };
let request: ReturnType<typeof vi.fn>;
let awake: typeof module.awake;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  request = vi.fn();
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', { wakeLock: { request } });
  ({ awake } = await import('../../../src/phone/awake.ts'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const lock = () => Object.assign(new EventTarget(), { release: vi.fn() });
const happens = async (name: string) => {
  page.dispatchEvent(new Event(name));
  await vi.advanceTimersByTimeAsync(0);
};

describe('the screen', () => {
  it('stays on until all work has ended, and a little longer', async () => {
    const given = lock();
    request.mockResolvedValue(given);
    const ends: Array<() => void> = [];
    const work = () => new Promise<void>((resolve) => void ends.push(resolve));
    const works = [awake(work), awake(work)];
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);

    ends[0]!();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(given.release).not.toHaveBeenCalled();
    ends[1]!();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(given.release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(given.release).toHaveBeenCalledTimes(1);
    await Promise.all(works);
  });

  it('is asked for again when somebody comes back to the page', async () => {
    const given = lock();
    request.mockResolvedValue(given);
    void awake(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(0);
    page.visibilityState = 'hidden';
    given.dispatchEvent(new Event('release'));
    await happens('visibilitychange');
    expect(request).toHaveBeenCalledTimes(1);
    page.visibilityState = 'visible';
    await happens('visibilitychange');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('is asked for once more after a touch, and then never again', async () => {
    request.mockRejectedValue(new DOMException('', 'NotAllowedError'));
    for (let job = 0; job < 5; job += 1) await awake(async () => {});
    await happens('visibilitychange');
    expect(request).toHaveBeenCalledTimes(1);
    for (let touch = 0; touch < 5; touch += 1) await happens('pointerup');
    void awake(async () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

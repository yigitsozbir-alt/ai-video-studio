/**
 * A phone that turns its screen off stops the page as well. So the screen stays
 * on while there is something to do.
 */

/** Milliseconds between two pieces of work in which the screen stays on. */
const PAUSE = 20_000;

let jobs = 0;
let lock: WakeLockSentinel | null = null;
let isAsking = false;
let isPrepared = false;

async function ask(): Promise<void> {
  if (jobs === 0 || lock || isAsking || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
  isAsking = true;
  try {
    const given = await navigator.wakeLock.request('screen');
    lock = given;
    // The phone takes it back when somebody puts the page away.
    given.addEventListener('release', () => {
      lock = null;
    });
  } catch {
    // Not every page may ask, and an almost empty battery is more important.
  } finally {
    isAsking = false;
  }
}

/** Keeps the screen on until the work has ended. */
export async function awake<T>(work: () => Promise<T>): Promise<T> {
  if (!isPrepared) {
    isPrepared = true;
    document.addEventListener('visibilitychange', () => void ask());
    // Some browsers only listen after somebody touched the page.
    document.addEventListener('pointerup', () => void ask());
  }
  jobs += 1;
  void ask();
  try {
    return await work();
  } finally {
    setTimeout(() => {
      jobs -= 1;
      if (jobs === 0) void lock?.release();
    }, PAUSE);
  }
}

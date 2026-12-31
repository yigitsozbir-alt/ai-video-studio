/** Phones stop a page that nobody looks at, and take its decoders and connections away. */

const isVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

/** Waits until somebody looks at the page. */
export function whenVisible(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    if (isVisible()) return resolve();
    const check = () => {
      if (!isVisible() && !signal.aborted) return;
      document.removeEventListener('visibilitychange', check);
      signal.removeEventListener('abort', check);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    document.addEventListener('visibilitychange', check);
    signal.addEventListener('abort', check);
  });
}

/** Times that something is tried again because the page was put away in the meantime. */
const TRIES = 20;

/** Does the work while somebody looks at the page. When it breaks because the page was put away, it begins again. */
export async function inForeground<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    await whenVisible(signal);
    let wasHidden = false;
    const notice = () => {
      wasHidden ||= !isVisible();
    };
    document.addEventListener('visibilitychange', notice);
    try {
      return await work();
    } catch (error) {
      signal.throwIfAborted();
      if (!wasHidden || attempt === TRIES) throw error;
      console.warn('The page was put away in the middle of something, so it begins again:', error);
    } finally {
      document.removeEventListener('visibilitychange', notice);
    }
  }
}

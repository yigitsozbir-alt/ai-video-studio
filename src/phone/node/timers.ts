/** What the app needs of Node's `timers/promises`. */
export function setTimeout<T = void>(milliseconds: number, value?: T, { signal }: { signal?: AbortSignal } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve(value as T);
    }, milliseconds);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

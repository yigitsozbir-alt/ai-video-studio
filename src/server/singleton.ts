/**
 * Next.js may load a module more than once in the same process (per bundle, and
 * again after a hot reload). State that must exist once lives on globalThis.
 */
export function singleton<T>(name: string, create: () => T): T {
  const store = globalThis as unknown as Record<symbol, T | undefined>;
  return (store[Symbol.for(`ai-video-studio.${name}`)] ??= create());
}

/**
 * What Claude’s app offers to a page that is opened in it, such as questions to
 * Claude with the plan of whoever looks at the page.
 */

declare global {
  interface Window {
    claude?: { use(name: string): Promise<unknown> };
  }
}

/** Whether this page is opened in Claude’s app. */
export const isInClaude = (): boolean => typeof window !== 'undefined' && typeof window.claude?.use === 'function';

const asked = new Map<string, Promise<unknown>>();

/** Null where there is no such thing. The first answer can take a while. */
export function capability<T>(name: string): Promise<T | null> {
  if (!isInClaude()) return Promise.resolve(null);
  let answer = asked.get(name);
  if (!answer) {
    answer = window.claude!.use(name).catch((error: unknown) => {
      console.warn(`Claude’s app does not offer “${name}”:`, error);
      asked.delete(name);
      return null;
    });
    asked.set(name, answer);
  }
  return answer as Promise<T | null>;
}

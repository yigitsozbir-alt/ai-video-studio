/** Limits of the real one, asked for in December 2026. */
export const LIMITS = {
  maxPromptBytes: 262_144,
  images: { maxCount: 4, maxInputBytes: 20_000_000, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] },
  modelTiers: ['default', 'complex', 'quick', 'inherit'],
};

/** Remotion counts films. Those of the tests are none. Runs in the page as well. */
export function keepOutOfStatistics(): void {
  const usual = window.fetch;
  window.fetch = (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith('https://www.remotion.pro/')
      ? Promise.resolve(Response.json({ success: true, billable: false, classification: 'development' }))
      : usual(input, init);
}

/**
 * Runs in the page before anything else of it: what Claude's app puts around a
 * page. Questions and finished films go to the test. As text it is sent to
 * browsers that Playwright knows nothing about, so it must not use anything
 * from outside of it.
 */
export function openInClaude(limits: typeof LIMITS): void {
  interface Options {
    images?: Blob[];
    modelTier?: string;
    signal?: AbortSignal;
    onText?: (update: { text: string }) => void;
  }
  const send = async (address: string, body: Blob | FormData, signal?: AbortSignal) => {
    const response = await fetch(address, { method: 'POST', body, signal: signal ?? null });
    const answer = (await response.json()) as { text: string } | { code: string };
    // What goes wrong there is no Error either.
    if ('code' in answer) throw answer;
    return answer;
  };
  const sample = async (turns: unknown, { images = [], modelTier, signal, onText }: Options = {}) => {
    const question = new FormData();
    question.set('question', JSON.stringify({ turns, tier: modelTier }));
    for (const image of images) question.append('pictures', image);
    const answer = await send('/test/claude', question, signal);
    onText?.({ text: answer.text });
    return answer;
  };
  const offers: Record<string, unknown> = {
    sample: Object.assign(sample, { limits: () => Promise.resolve(limits) }),
    downloads: { save: ({ filename, data }: { filename: string; data: Blob }) => send(`/test/saved?${new URLSearchParams({ filename })}`, data) },
  };
  Object.assign(window, { claude: { use: (name: string) => Promise.resolve(offers[name] ?? null) } });
}

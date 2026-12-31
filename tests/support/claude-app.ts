import type { Question, Turn } from '../../src/phone/brain/sample.ts';

/** Claude’s app around a page, with somebody in the place of Claude who follows a script. */

export interface Asked {
  turns: Turn[];
  pictures: number;
  tier: Question['tier'];
}

type Say = string | { text: string; truncated: true } | { code: string; reason?: string };

export interface ClaudeApp {
  /** What has been asked so far, without the greeting. */
  asked: Asked[];
  /** Is called for every question. */
  answer: (question: Asked, options: { onText?: (update: { text: string }) => void }) => Say | Promise<Say>;
  limits: { maxPromptBytes: number; images?: { maxCount: number } };
  /** Locks the phone, or somebody comes back to the page. */
  show: (isVisible: boolean) => void;
}

/** The page asks for the app only once, so all tests of a file share one. */
export function openInClaude(): ClaudeApp {
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const app: ClaudeApp = {
    asked: [],
    answer: () => 'ready',
    limits: { maxPromptBytes: 262_144, images: { maxCount: 4 } },
    show: (isVisible) => {
      document.visibilityState = isVisible ? 'visible' : 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    },
  };
  const sample = async (turns: Turn[], options: { images?: Blob[]; modelTier: Question['tier']; onText?: (update: { text: string }) => void }) => {
    const question: Asked = { turns: structuredClone(turns), pictures: options.images?.length ?? 0, tier: options.modelTier };
    app.asked.push(question);
    const say = await app.answer(question, options);
    if (typeof say === 'string') return { text: say, truncated: false };
    if ('code' in say) throw { message: 'As the script says.', ...say };
    return say;
  };
  Object.assign(sample, { limits: () => Promise.resolve(app.limits) });
  Object.assign(globalThis, { document, window: { claude: { use: (name: string) => Promise.resolve(name === 'sample' ? sample : null) } } });
  return app;
}

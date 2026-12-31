import { gate } from '../../server/parallel.ts';
import { capability } from '../capability.ts';
import { inForeground } from '../foreground.ts';
import { ClaudeError, Refusal, Unreachable } from './errors.ts';

/**
 * Questions to Claude with the plan of whoever looks at the page. Claude’s app
 * takes text and a few pictures, and answers with text. It remembers nothing.
 */

export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

export interface Question {
  /** Begins and ends with a user. */
  turns: Turn[];
  /** Shown with the last turn. */
  pictures: Blob[];
  /** How hard it is. The app decides which model that needs. */
  tier: 'quick' | 'default' | 'complex';
}

export interface Limits {
  /** Pictures in one question. */
  pictures: number;
  /** Bytes of text in one question. */
  text: number;
}

interface Options {
  signal: AbortSignal;
  onText?: (text: string) => void;
}

interface Answer {
  text: string;
  truncated: boolean;
}

interface Sample {
  (
    input: Turn[],
    options: {
      signal: AbortSignal;
      images?: Blob[];
      modelTier: Question['tier'];
      cache: false | { gcTime: number };
      onText?: (update: { text: string }) => void;
    },
  ): Promise<Answer>;
  limits(): Promise<{ maxPromptBytes: number; images?: { maxCount: number } }>;
}

/** What goes wrong is no Error, but this. */
interface Failure {
  code: string;
  message: string;
  reason?: string;
}

/** Whoever asks more at once has to wait there anyway. */
const asking = gate(2);
/** An answer that is too long comes in this many pieces at most. */
const PIECES = 5;
const GO_ON = 'Your answer was cut off because it became too long. Go on exactly where it stopped, in the middle of a word if need be. Repeat nothing and write nothing in front of it.';

const HERE_ONLY = 'Kurguyu Claude yapıyor, ama bu sayfa ona ulaşamıyor. Sayfayı Claude uygulamasından açın.';

async function connect(): Promise<Sample> {
  const sample = await capability<Sample>('sample');
  if (!sample) throw new Unreachable(HERE_ONLY);
  return sample;
}

/** Null when the page can ask Claude. Nobody is asked for anything yet. */
export async function problemHere(): Promise<ClaudeError | null> {
  return connect().then(
    () => null,
    (error: unknown) => (error instanceof ClaudeError ? error : new Unreachable(HERE_ONLY, String(error))),
  );
}

/** Makes sure that Claude answers. The first time, the app asks the person whether the page may do this. */
export async function greet(signal: AbortSignal): Promise<void> {
  const sample = await connect();
  try {
    // The same answer is used for an hour, so this costs next to nothing.
    await sample([{ role: 'user', content: 'Answer with the word “ready”.' }], { signal, modelTier: 'quick', cache: { gcTime: 3_600_000 } });
  } catch (error) {
    signal.throwIfAborted();
    throw explain(error);
  }
}

export async function limitsHere(): Promise<Limits> {
  const { maxPromptBytes, images } = await (await connect()).limits();
  if (!images) throw new Unreachable('Claude bu sayfada resimlere bakamıyor, bu yüzden çekimleri göremiyor.');
  return { pictures: images.maxCount, text: maxPromptBytes };
}

/** The whole answer. What was cut off is asked for piece by piece. */
export async function answerTo(question: Question, { signal, onText }: Options): Promise<string> {
  let answer = '';
  for (let piece = 0; piece < PIECES; piece += 1) {
    const rest: Turn[] = piece === 0 ? [] : [{ role: 'assistant', content: answer }, { role: 'user', content: GO_ON }];
    const { text, truncated } = await asking(() =>
      ask(
        { ...question, turns: [...question.turns, ...rest], pictures: piece === 0 ? question.pictures : [] },
        { signal, onText: onText && ((part) => onText(answer + part)) },
      ),
    );
    answer += text;
    if (!truncated) return answer;
  }
  throw new ClaudeError('Claude yanıtını tamamlayamadı.', 'The answer became too long.');
}

/**
 * A phone cuts the connection when it is locked or shows something else. The
 * question is asked again as soon as the person comes back to the page. For
 * everything else they decide themselves when it should be tried again.
 */
async function ask({ turns, pictures, tier }: Question, { signal, onText }: Options): Promise<Answer> {
  const sample = await connect();
  const outcome = await inForeground(signal, () =>
    sample(turns, {
      ...{ signal, modelTier: tier, cache: false },
      ...(pictures.length > 0 && { images: pictures }),
      ...(onText && { onText: ({ text }: { text: string }) => onText(text) }),
    }).catch((error: unknown) => {
      signal.throwIfAborted();
      const reason = explain(error);
      if ((error as Partial<Failure> | null)?.code === 'upstream_error') throw reason;
      return reason;
    }),
  );
  if (outcome instanceof Error) throw outcome;
  return outcome;
}

/** Turns what the app says into something that tells what to do about it. */
export function explain(error: unknown): Error {
  if (error instanceof ClaudeError) return error;
  const { code, message, reason } = (typeof error === 'object' && error !== null ? error : {}) as Partial<Failure>;
  if (typeof code !== 'string') return error instanceof Error ? error : new Error(String(error));
  const details = `${code}: ${message ?? ''}`;
  switch (code) {
    case 'not_granted':
      return new Unreachable('Bu sayfanın Claude’a soru sormasına izin verilmedi. Sayfayı kapatıp yeniden açın, sorulduğunda izin verin.', details);
    case 'rate_limited':
      return reason === 'usage_limit'
        ? new Unreachable('Claude planınızın kullanım sınırı doldu. Sınır yenilenince “Yeniden dene”ye basın, kurgu kaldığı yerden sürer.', details)
        : new Unreachable('Claude’a kısa sürede çok soru soruldu. Birkaç dakika sonra “Yeniden dene”ye basın, kurgu kaldığı yerden sürer.', details);
    case 'session_expired':
      return new Unreachable('Claude oturumunuzun süresi dolmuş. Uygulamada yeniden giriş yapın.', details);
    case 'upstream_error':
      return new Unreachable('Claude’a ulaşılamadı. İnternet bağlantınızı kontrol edip “Yeniden dene”ye basın, kurgu kaldığı yerden sürer.', details);
    case 'sampling_disabled':
    case 'not_declared':
    case 'capability_disabled':
    case 'capability_removed':
    case 'images_unavailable':
      return new Unreachable('Claude bu hesapta ya da bu sayfada kullanılamıyor.', details);
    case 'refused':
      return new Refusal('Claude bu içerik üzerinde çalışmayı reddetti.');
    case 'prompt_too_large':
      return new ClaudeError('Bu kadar çok çekim Claude’a bir seferde anlatılamıyor. Birkaçını çıkarıp yeniden deneyin.', details);
    default:
      return new ClaudeError('Claude isteği kabul etmedi.', details);
  }
}

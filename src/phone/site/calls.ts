import { whenVisible } from '../foreground.ts';
import { setTimeout as sleep } from '../node/timers.ts';

/** Small requests to the site that the page comes from. The other side of them is src/site/gate.ts. */

export interface Reply {
  status: number;
  /** Null when the answer is no JSON. */
  data: unknown;
}

/** The site did not answer, however often it was asked. */
export class NoConnection extends Error {}

/** Milliseconds for one request. After a phone was locked it may never hear of the one that was on its way. */
const PATIENCE = 60_000;
/** Seconds between two tries. */
const PAUSES = [1, 2, 4, 8, 15, 30];

/** Phones lose their connection all the time, so what does not get through is sent again for a while. */
export async function call(address: string, init: RequestInit, signal: AbortSignal, pauses: readonly number[] = PAUSES): Promise<Reply> {
  for (const pause of [...pauses, null]) {
    try {
      const reply = await send(address, init, signal);
      if (reply.status < 500 || pause === null) return reply;
      console.warn(`The site answered with ${reply.status}, so it is asked again.`);
    } catch (error) {
      signal.throwIfAborted();
      if (pause === null) throw new NoConnection(error instanceof Error ? error.message : String(error));
      console.warn('The site could not be reached, so it is asked again:', error);
    }
    await whenVisible(signal);
    await sleep(pause * 1000, undefined, { signal });
  }
  throw new Error('There is a last try');
}

async function send(address: string, init: RequestInit, signal: AbortSignal): Promise<Reply> {
  const limit = new AbortController();
  const stop = () => limit.abort(signal.reason);
  signal.addEventListener('abort', stop);
  const timer = setTimeout(() => limit.abort(new Error('It did not answer in time')), PATIENCE);
  try {
    signal.throwIfAborted();
    const response = await fetch(new URL(address, document.baseURI), { ...init, signal: limit.signal });
    const text = await response.text();
    return { status: response.status, data: response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** What the site says is wrong, in words for people. */
export function complaintIn({ status, data }: Reply): { code: string; message: string } {
  const { error } = (data ?? {}) as { error?: { code: string; message: string } };
  return error ?? { code: 'unknown', message: `Site beklenmeyen bir yanıt verdi (${status}).` };
}

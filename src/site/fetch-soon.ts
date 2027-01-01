/** Like `fetch`, with a limit for the milliseconds until the answer begins. What follows may take longer. */
export async function fetchSoon(address: URL, init: RequestInit, patience: number): Promise<Response> {
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(new Error('It did not answer in time')), patience);
  try {
    return await fetch(address, { ...init, signal: waiting.signal });
  } finally {
    clearTimeout(timer);
  }
}

import { create } from 'zustand';
import type { EditError } from '../../core/edit.ts';
import { ROOT, type SiteState } from '../../site/protocol.ts';
import { setTimeout as sleep } from '../node/timers.ts';
import { call, complaintIn, type Reply } from './calls.ts';

/** Whether this device is let in by the site that the page comes from, and what the site can do at the moment. */

export type Visit =
  | { state: 'open'; site: SiteState }
  | { state: 'locked' }
  /** The page comes from a place that only gives out files. */
  | { state: 'nobody' }
  | { state: 'offline'; details: string };

/** What the last visit was like. Null before the first one. */
export const useVisit = create<{ visit: Visit | null }>(() => ({ visit: null }));

/** Remembered, so the app opens at once the next time, also without a connection. */
const KNOWN = 'ai-video-studio:let-in';

export function wasLetIn(): boolean {
  try {
    return localStorage.getItem(KNOWN) !== null;
  } catch {
    return false;
  }
}

function note(visit: Visit): Visit {
  try {
    if (visit.state === 'open') localStorage.setItem(KNOWN, 'yes');
    if (visit.state === 'locked') localStorage.removeItem(KNOWN);
  } catch {
    // Then the app waits for the site each time.
  }
  useVisit.setState({ visit });
  return visit;
}

export const lockOut = () => note({ state: 'locked' });

const forever = new AbortController().signal;

export async function visit(): Promise<Visit> {
  try {
    return note(visitIn(await call(ROOT, { cache: 'no-store' }, forever, [1, 2])));
  } catch (error) {
    return note({ state: 'offline', details: String(error) });
  }
}

function visitIn(reply: Reply): Visit {
  const { status, data } = reply;
  if (status === 200 && data !== null) return { state: 'open', site: data as SiteState };
  const { code, message } = complaintIn(reply);
  if (status >= 500) return { state: 'offline', details: message };
  if (data === null) return { state: 'nobody' };
  if (code === 'locked') return { state: 'locked' };
  return { state: 'open', site: { model: '', spent: 0, limit: null, traffic: 0, problem: message, mayPass: false } };
}

/** Null when the code opens the door. Otherwise what is wrong. */
export async function enter(code: string): Promise<string | null> {
  try {
    const reply = await call(ROOT, { method: 'POST', body: code }, forever, [1, 2]);
    if (reply.status >= 400) return complaintIn(reply).message;
    await visit();
    return null;
  } catch {
    return OFFLINE;
  }
}

const CODE = '#kod=';

export const hasCode = () => window.location.hash.startsWith(CODE);

/** The link that the owner of the site gives to somebody holds the code. It is taken out at once, so it does not stay in the address. */
export function takeCode(): string | null {
  const { hash, pathname, search } = window.location;
  if (!hasCode()) return null;
  window.history.replaceState(null, '', pathname + search);
  return hash.slice(CODE.length);
}

const OFFLINE = 'Siteye ulaşılamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.';

/** Seconds between two visits while the site may still get to Claude in a moment. */
const PATIENCE = [1, 2, 4, 8];

/** Why the site cannot ask Claude for a film, or null when it can. */
export async function problemOnSite(): Promise<EditError | null> {
  let now = await visit();
  for (const pause of PATIENCE) {
    if (now.state !== 'open' || !now.site.mayPass) break;
    await sleep(pause * 1000);
    now = await visit();
  }
  switch (now.state) {
    case 'open':
      return now.site.problem === null ? null : { message: now.site.problem, detail: null };
    case 'locked':
      return { message: 'Erişim kodu gerekiyor.', detail: null };
    case 'nobody':
      return { message: 'Kurguyu Claude yapıyor, ama bu sayfa ona ulaşamıyor. Sayfayı Claude uygulamasından açın.', detail: null };
    case 'offline':
      return { message: OFFLINE, detail: now.details };
  }
}

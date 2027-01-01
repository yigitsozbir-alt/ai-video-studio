import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Effort } from '../core/edit.ts';
import { formatDollars } from '../core/money.ts';
import { formatBytes } from '../core/size.ts';
import { DEAREST, priceOf } from '../director/cost.ts';
import { HttpError } from '../server/errors.ts';
import { hashOf, picturesOf, THRIFTY } from './protocol.ts';
import { CREDITS_IN_DOLLARS, settings } from './settings.ts';
import { stamp, stores } from './stores.ts';

/** What the films have cost lately, and what is left. */

const DAY = 24 * 60 * 60 * 1000;
/** A month is counted from today backwards, because nobody here knows when that of the account begins. */
export const MONTH = 31 * DAY;
/** Dollars that should be left when a film is started, which the cheaper model can make of them. */
const FOR_A_FILM = 0.1;
/** Dollars that files from Drive leave for the film that is made of them. */
const BESIDES_TRAFFIC = 0.15;
/** Netlify takes 20 credits for a gigabyte that it sends, and about one for the time of the functions. 180 are a dollar. */
const DOLLARS_PER_BYTE = 21 / 180 / 1e9;
/** Stands in the place of the question when it was not Claude that cost something. */
const TRAFFIC = 'traffic';
/** Stands before the question when Claude was paid with a key of the owner. */
const OWN = 'own';

const note = (dollars: number, what: string) => stores.spending().set(`${Date.now()}-${Math.ceil(dollars * 1e6)}-${what}`, '1');

export async function noteSpending(id: string, dollars: number): Promise<void> {
  await note(dollars, `${settings.isThroughNetlify ? '' : `${OWN}-`}${id.slice(0, 8)}`);
}

export const timeOf = (key: string): number => Number(key.split('-')[0]);

export interface Budget {
  spent: number;
  limit: number | null;
  /** When there is enough room for a film again. Null while there is. */
  waitsUntil: number | null;
  /** Bytes that may still come from Drive. */
  traffic: number;
}

const sumOf = (notes: Array<{ dollars: number }>) => notes.reduce((sum, { dollars }) => sum + dollars, 0);

export async function readBudget(): Promise<Budget> {
  const { blobs } = await stores.spending().list();
  const notes = blobs
    .map(({ key }) => ({ at: timeOf(key), dollars: Number(key.split('-')[1]) / 1e6, isOwn: key.split('-')[2] === OWN }))
    .filter(({ at }) => at > Date.now() - MONTH)
    .sort((a, b) => a.at - b.at);
  const { limit, isThroughNetlify } = settings;
  // The credits pay for Claude and traffic. With a key of their own, somebody only pays the traffic with them.
  const onCredits = notes.filter(({ isOwn }) => !isOwn);
  const films = isThroughNetlify ? onCredits : notes.filter(({ isOwn }) => isOwn);
  const spent = sumOf(films);
  let [left, waitsUntil]: [number, number | null] = [spent, null];
  if (limit !== null) {
    for (const { at, dollars } of films) {
      if (left <= limit - FOR_A_FILM) break;
      left -= dollars;
      waitsUntil = at + MONTH;
    }
  }
  const forTraffic = isThroughNetlify && limit !== null ? limit - spent - BESIDES_TRAFFIC : CREDITS_IN_DOLLARS - sumOf(onCredits);
  return { spent, limit, waitsUntil, traffic: Math.max(0, Math.floor(forTraffic / DOLLARS_PER_BYTE)) };
}

/** What to tell somebody who has to wait. */
export function tellToWait({ limit, waitsUntil }: Budget, whatThen: string): string {
  const day = waitsUntil && new Date(waitsUntil + DAY).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', timeZone: 'Europe/Istanbul' });
  return `Aylık bütçe (${formatDollars(limit ?? 0)}) doldu. ${day ? `En erken ${day} tarihinde yer açılır. ` : ''}${whatThen}`;
}

/** Throws when there is no room for this many bytes from Drive. */
export async function checkTraffic(bytes: number): Promise<void> {
  const { traffic } = await readBudget();
  if (bytes <= traffic) return;
  const left = traffic > 0 ? `${formatBytes(traffic)} kaldı, bu dosya ${formatBytes(bytes)}` : 'yer kalmadı';
  throw new HttpError(402, 'budget', `Aylık bütçede Drive için ${left}. Telefonunuzdaki videolar bütçeden düşmez, onları “Dosya seç” ile ekleyebilirsiniz.`);
}

export async function noteTraffic(bytes: number): Promise<void> {
  await note(bytes * DOLLARS_PER_BYTE, TRAFFIC);
}

/** Tokens of a sheet of pictures, and characters for one token, both on the safe side. */
const PICTURE = 1600;
const CHARACTERS = 3;
/** Tokens that an answer needs at least: the first plan of a film, and everything else. */
const LEAST = { plan: 7000, other: 3000 };

const tokensIn = (request: Partial<BetaMessageStreamParams>) =>
  JSON.stringify(request).length / CHARACTERS + picturesOf({ messages: request.messages ?? [] }).length * PICTURE;

/** How many tokens Claude may write, so that not even this answer costs more than is left. Throws when they are too few. */
export async function roomFor({ messages, ...rest }: BetaMessageStreamParams): Promise<number> {
  const budget = await readBudget();
  const { limit, spent } = budget;
  const most = rest.max_tokens;
  if (limit === null) return most;
  const isFirst = messages.length === 1;
  const before = tokensIn({ ...rest, messages: messages.slice(0, -1) });
  const fresh = tokensIn({ messages: messages.slice(-1) });
  const { output, read, write } = priceOf(settings.modelFor(rest.model), before + fresh) ?? priceOf(DEAREST, before + fresh)!;
  // What was said before is mostly read from the cache, but not when somebody has been away for a while.
  const asked = before * (isFirst ? write : (read + write) / 2) + fresh * write;
  const room = Math.floor(((limit - spent) * 1e6 - asked) / output);
  const least = isFirst && rest.tools?.length ? LEAST.plan : LEAST.other;
  if (room >= Math.min(most, least)) return Math.min(most, room);
  const then = '“Yeniden dene”ye basın, kurgu kaldığı yerden sürer.';
  const isEnoughForOther = rest.model !== THRIFTY && limit - spent >= FOR_A_FILM;
  throw new HttpError(402, 'budget', isEnoughForOther ? `Aylık bütçede kalan ${formatDollars(limit - spent)} “En iyi” için yetmiyor. Yapay zekâyı “Ekonomik” yapıp ${then}` : tellToWait(budget, `O zaman ${then}`));
}

/** Dollars from which on there is enough for a film that Claude thinks about for longer. */
const PLENTY = 0.7;

/**
 * A free account has so little that the best model thinks less there than the
 * page asks for. For a film that stays the same from the first message to the
 * last, because all before would have to be paid again otherwise. Null leaves
 * it to the page.
 */
export async function effortFor({ model, tools, messages }: BetaMessageStreamParams): Promise<Effort | null> {
  if (model === THRIFTY) return null;
  if (!tools?.length) return 'low';
  const store = stores.questions();
  const name = `effort-${hashOf(JSON.stringify(messages[0]))}`;
  const before = (await store.get(name, { type: 'text' })) as Effort | null;
  if (before || messages.length > 1) return before;
  const { limit, spent } = await readBudget();
  const effort = limit === null || limit - spent > PLENTY ? 'medium' : 'low';
  await store.set(name, effort, stamp());
  return effort;
}

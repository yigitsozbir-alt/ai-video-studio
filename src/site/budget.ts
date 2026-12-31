import { settings } from './settings.ts';
import { stores } from './stores.ts';

/** What Claude has cost lately, and what is left. */

const DAY = 24 * 60 * 60 * 1000;
/** A month is counted from today backwards, because nobody here knows when that of the account begins. */
export const MONTH = 31 * DAY;
/** Dollars that should be left when a film is started. */
const FOR_A_FILM = 0.3;

export async function noteSpending(id: string, dollars: number): Promise<void> {
  await stores.spending().set(`${Date.now()}-${Math.ceil(dollars * 1e6)}-${id.slice(0, 8)}`, '1');
}

export const timeOf = (key: string): number => Number(key.split('-')[0]);

export interface Budget {
  spent: number;
  limit: number | null;
  /** When there is enough for a film again. Null while there is. */
  waitsUntil: number | null;
}

export async function readBudget(): Promise<Budget> {
  const { limit } = settings;
  const { blobs } = await stores.spending().list();
  const lately = blobs
    .map(({ key }) => ({ at: timeOf(key), dollars: Number(key.split('-')[1]) / 1e6 }))
    .filter(({ at }) => at > Date.now() - MONTH)
    .sort((a, b) => a.at - b.at);
  const spent = lately.reduce((sum, { dollars }) => sum + dollars, 0);
  let [left, waitsUntil]: [number, number | null] = [spent, null];
  if (limit !== null) {
    for (const { at, dollars } of lately) {
      if (left <= limit - FOR_A_FILM) break;
      left -= dollars;
      waitsUntil = at + MONTH;
    }
  }
  return { spent, limit, waitsUntil };
}

/** What to tell somebody who has to wait. */
export function tellToWait({ limit, waitsUntil }: Budget, whatThen: string): string {
  const money = (limit ?? 0).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = waitsUntil && new Date(waitsUntil + DAY).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', timeZone: 'Europe/Istanbul' });
  return `Claude için ayrılan aylık bütçe (${money} $) doldu. ${day ? `En erken ${day} tarihinde yer açılır. ` : ''}${whatThen}`;
}

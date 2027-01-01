import type * as server from '../../../../server/google/api.ts';
import { HttpError } from '../../../../server/errors.ts';
import { isInClaude } from '../../../capability.ts';
import { lockOut } from '../../../site/visit.ts';

export * from '../../../../server/google/api.ts';

/** Asks the site, which asks Google. See src/site/drive.ts. */
const send: typeof fetch = async (address, init) => {
  const response = await fetch(address, init);
  if (response.ok || response.status >= 500) return response;
  const { error } = (await response.clone().json().catch(() => ({}))) as { error?: { code: number | string; message: string } };
  if (!error) throw new HttpError(502, 'google_unavailable', 'Bu sayfa Google Drive’a ulaşamıyor.');
  // Google's own codes are numbers. This is something that the site says itself.
  if (typeof error.code === 'number') return response;
  if (error.code === 'locked') lockOut();
  throw new HttpError(response.status, error.code, error.message);
};

/** Everybody could read a key that is in the page. If there is one, only the site knows it. */
export const linkCredential: typeof server.linkCredential = () => (isInClaude() ? null : { access: 'link', headers: async () => ({}), send });

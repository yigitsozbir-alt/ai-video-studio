import type * as server from '../../../../server/google/account.ts';
import { HttpError } from '../../../../server/errors.ts';
import { visit } from '../../../site/visit.ts';

/** Google only gives keys to servers, so nobody can connect an account here. Links work without one. */

export const googleStatus: typeof server.googleStatus = async () => {
  const now = await visit();
  return { canReadLinks: true, canSignIn: false, account: null, ...(now.state === 'open' && { mostBytes: now.site.traffic }) };
};
export const sessionOf: typeof server.sessionOf = () => null;
export const requestCredential: typeof server.requestCredential = async () => null;

const refuse = (): never => {
  throw new HttpError(501, 'google_not_configured', 'Google hesabı bu uygulamada bağlanamıyor.');
};
export const accountCredential: typeof server.accountCredential = refuse;
export const disconnect: typeof server.disconnect = refuse;

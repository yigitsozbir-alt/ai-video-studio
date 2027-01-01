import type * as server from '../../../../server/google/account.ts';
import { HttpError } from '../../../../server/errors.ts';

/** Google only gives keys to servers, so nobody can connect an account here. Links work without one. */

export const googleStatus: typeof server.googleStatus = async () => ({ canReadLinks: true, canSignIn: false, account: null });
export const sessionOf: typeof server.sessionOf = () => null;
export const requestCredential: typeof server.requestCredential = async () => null;

const refuse = (): never => {
  throw new HttpError(501, 'google_not_configured', 'Google hesabı bu uygulamada bağlanamıyor.');
};
export const accountCredential: typeof server.accountCredential = refuse;
export const disconnect: typeof server.disconnect = refuse;

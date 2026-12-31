import { HttpError } from '../../../../server/errors.ts';

/** Google only gives keys to servers, so there are no accounts here. */
export const sessionOf = (_request: Request): string | null => null;

export function accountCredential(_session: string): never {
  throw new HttpError(501, 'google_not_configured', 'Google Drive bu uygulamada kullanılamıyor.');
}

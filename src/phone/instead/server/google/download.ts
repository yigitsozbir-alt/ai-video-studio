import { HttpError } from '../../../../server/errors.ts';

export function transferDriveFile(..._parameters: unknown[]): never {
  throw new HttpError(501, 'google_not_configured', 'Google Drive bu uygulamada kullanılamıyor.');
}

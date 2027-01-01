import { config } from '../server/config.ts';
import { HttpError } from '../server/errors.ts';
import { askWithoutKey } from './shared-drive.ts';

/** Milliseconds. The page asks again later. */
const PATIENCE = 20_000;

/**
 * Tells what a link to Google Drive leads to, because Google does not tell that
 * to a page. With GOOGLE_API_KEY its API is asked, otherwise what everybody can
 * see. The files themselves go straight from Google to the phone.
 */
export async function askDrive(request: Request): Promise<Response> {
  const { pathname, searchParams, search } = new URL(request.url);
  const path = /(\/drive\/v3\/files(?:\/[\w-]+)?)$/.exec(pathname)?.[1];
  // Films would be too much for the site.
  if (!path || searchParams.has('alt')) throw new HttpError(404, 'not_found', 'Böyle bir adres yok.');
  const address = new URL(path + search, config.googleApiUrl);
  const keys = request.headers.get('x-goog-drive-resource-keys');
  const key = config.googleApiKey;
  const answer =
    key === null
      ? await askWithoutKey(address, keys)
      : await fetch(address, {
          headers: { 'x-goog-api-key': key, ...(keys && { 'x-goog-drive-resource-keys': keys }) },
          signal: AbortSignal.timeout(PATIENCE),
        });
  return new Response(await answer.text(), {
    status: answer.status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

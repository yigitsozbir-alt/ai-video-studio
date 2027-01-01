import { config } from '../server/config.ts';
import { HttpError } from '../server/errors.ts';
import { checkTraffic, noteTraffic } from './budget.ts';
import { fetchSoon } from './fetch-soon.ts';
import { DRIVE_PART } from './protocol.ts';
import { askWithoutKey } from './shared-drive.ts';

/** Milliseconds. The page asks again later. */
const PATIENCE = 20_000;

/**
 * Reads Google Drive for the page, because Google answers no page of another
 * site. With GOOGLE_API_KEY its API is asked, otherwise what everybody can see.
 */
export async function askDrive(request: Request): Promise<Response> {
  const { pathname, search, searchParams } = new URL(request.url);
  const path = /(\/drive\/v3\/files(?:\/[\w-]+)?)$/.exec(pathname)?.[1];
  if (!path) throw new HttpError(404, 'not_found', 'Böyle bir adres yok.');
  const keys = request.headers.get('x-goog-drive-resource-keys');
  if (searchParams.has('alt')) return sendPart(new URL(`${path}?alt=media&supportsAllDrives=true`, config.googleApiUrl), keys, searchParams);
  return inJson(await askGoogle(new URL(path + search, config.googleApiUrl), keys));
}

async function askGoogle(address: URL, keys: string | null, range: string | null = null): Promise<Response> {
  const key = config.googleApiKey;
  if (key === null) return askWithoutKey(address, keys, range);
  const headers = { 'x-goog-api-key': key, ...(keys && { 'x-goog-drive-resource-keys': keys }), ...(range && { range }) };
  return fetchSoon(address, { headers }, PATIENCE);
}

const inJson = async (answer: Response) =>
  new Response(await answer.text(), { status: answer.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/**
 * Sends a part of a file on while it comes, and keeps nothing of it. The page
 * says how large it believes the file to be, and with its first question how
 * much it is going to fetch.
 */
async function sendPart(address: URL, keys: string | null, asked: URLSearchParams): Promise<Response> {
  const numberIn = (name: string) => Number(asked.get(name) ?? 0);
  const [from, until, size, total] = [numberIn('from'), numberIn('until'), numberIn('size'), numberIn('total')];
  if (!(from >= 0 && from < until && until <= size && until - from <= DRIVE_PART)) throw new HttpError(400, 'bad_part', 'Dosyanın bu parçası istenemez.');
  if (total > 0) await checkTraffic(total);
  const answer = await askGoogle(address, keys, `bytes=${from}-${until - 1}`);
  if (!answer.ok && answer.status !== 416) return inJson(answer);
  // All of a small file may come at once, whatever was asked for.
  const isAll = answer.status === 200 && from === 0 && Number(answer.headers.get('content-length')) === until;
  const isPart = answer.headers.get('content-range') === `bytes ${from}-${until - 1}/${size}`;
  if (!isPart && !isAll) {
    await answer.body?.cancel();
    throw new HttpError(409, 'drive_file_changed', 'Dosya aktarılırken değişti. Yeniden deneyin.');
  }
  if (total > 0) await noteTraffic(total);
  return new Response(answer.body, {
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(until - from), 'cache-control': 'no-store' },
  });
}

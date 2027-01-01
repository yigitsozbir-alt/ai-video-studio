import { setTimeout as sleep } from 'node:timers/promises';
import type { DriveAccess, DriveReference } from '../../core/drive.ts';
import { HOST } from '../../core/host.ts';
import { config } from '../config.ts';
import { HttpError } from '../errors.ts';

/**
 * Read access to the Drive API. This is the only place that uses the token of
 * an account and it can only send GET requests, so the app cannot change or
 * delete anything even if a token allowed it.
 */

export interface DriveCredential {
  access: DriveAccess;
  /** Request headers that prove access. `renew` asks for a new token after the last one was refused. */
  headers: (renew?: boolean) => Promise<Record<string, string>>;
  /** How requests get to Google. Missing where nothing is in between. */
  send?: typeof fetch;
}

/** What Google answered, reduced to the parts that decide how to react. */
export interface GoogleFailure {
  status: number;
  /** Reason codes such as `notFound` or `API_KEY_INVALID`. */
  reasons: string[];
  message: string;
}

export async function readFailure(response: Response): Promise<GoogleFailure> {
  const text = await response.text().catch(() => '');
  try {
    const { error, error_description: description } = JSON.parse(text) as {
      error?: string | { message?: string; status?: string; errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> };
      error_description?: string;
    };
    if (typeof error === 'string') return { status: response.status, reasons: [error], message: description ?? error };
    const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map(({ reason }) => reason);
    return {
      status: response.status,
      reasons: [...reasons, error?.status].filter((reason) => reason !== undefined),
      message: error?.message ?? '',
    };
  } catch {
    return { status: response.status, reasons: [], message: text.replace(/<[^>]*>/g, ' ').trim().slice(0, 200) };
  }
}

const RATE_LIMITS = ['rateLimitExceeded', 'userRateLimitExceeded', 'sharingRateLimitExceeded', 'RATE_LIMIT_EXCEEDED'];
const KEY_BLOCKED = [
  'ipRefererBlocked',
  'API_KEY_SERVICE_BLOCKED',
  'API_KEY_HTTP_REFERRER_BLOCKED',
  'API_KEY_IP_ADDRESS_BLOCKED',
  'API_KEY_ANDROID_APP_BLOCKED',
  'API_KEY_IOS_APP_BLOCKED',
];

/** Turns Google's answer into an error a person can act on. Google's own words stay in `detail`. */
export function explainFailure(failure: GoogleFailure, access: DriveAccess): HttpError {
  const { status, reasons, message } = failure;
  const has = (...names: string[]) => names.some((name) => reasons.includes(name));
  const error = (httpStatus: number, code: string, text: string) =>
    new HttpError(httpStatus, code, text, { detail: message ? `Google: ${message}` : null });

  if (has('API_KEY_INVALID', 'keyInvalid', 'keyExpired', 'API_KEY_EXPIRED')) {
    return error(502, 'google_key_invalid', 'Sunucudaki Google API anahtarı geçersiz. GOOGLE_API_KEY ayarı kontrol edilmeli.');
  }
  if (has('accessNotConfigured', 'SERVICE_DISABLED')) {
    return error(502, 'google_api_disabled', 'Google Cloud projesinde Google Drive API etkinleştirilmemiş.');
  }
  if (has(...KEY_BLOCKED)) {
    return error(502, 'google_key_blocked', 'Google API anahtarının kısıtlamaları bu sunucuya veya Drive API’ye izin vermiyor.');
  }
  if (has('downloadQuotaExceeded')) {
    return error(
      429,
      'drive_download_quota',
      'Bu dosya kısa sürede çok indirildiği için Google indirmeyi geçici olarak durdurmuş. Daha sonra yeniden deneyin.',
    );
  }
  if (status === 429 || has(...RATE_LIMITS, 'dailyLimitExceeded', 'quotaExceeded')) {
    return error(429, 'google_rate_limit', 'Google istek sınırına ulaşıldı. Birkaç dakika sonra yeniden deneyin.');
  }
  if (status === 401) {
    return error(401, 'google_reconnect', 'Google bağlantısı sona ermiş. Hesabı yeniden bağlayın.');
  }
  if (has('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) {
    return error(403, 'google_scope_missing', 'Drive dosyalarını okuma izni verilmemiş. Hesabı yeniden bağlayıp izni onaylayın.');
  }
  if (has('cannotDownloadFile', 'cannotDownloadAbusiveFile', 'fileNotDownloadable')) {
    return error(403, 'drive_download_disabled', 'Bu dosyanın indirilmesine izin verilmiyor.');
  }
  if (status === 404 || status === 403) {
    return access === 'link'
      ? error(
          404,
          'drive_not_shared',
          'Bu bağlantıya erişilemiyor. Dosya silinmiş veya “Bağlantıya sahip olan herkes” ile paylaşılmamış olabilir.',
        )
      : error(404, 'drive_not_found', 'Bağlı Google hesabı bu dosyaya erişemiyor. Dosya silinmiş veya paylaşımı kaldırılmış olabilir.');
  }
  return error(502, 'google_unavailable', 'Google Drive şu anda yanıt vermiyor. Biraz sonra yeniden deneyin.');
}

const isTemporary = ({ status, reasons }: GoogleFailure) =>
  status === 429 || status >= 500 || (status === 403 && RATE_LIMITS.some((reason) => reasons.includes(reason)));

export const unreachable = () => new HttpError(502, 'google_unreachable', HOST.words.googleUnreachable);

const ATTEMPTS = 5;

/** Waits longer after every failed attempt. The random part keeps parallel requests apart. */
export function backoff(attempt: number, signal?: AbortSignal): Promise<void> {
  const base = config.googleRetryDelay * 2 ** attempt;
  return sleep(base + Math.random() * base, undefined, { signal });
}

interface RequestOptions {
  query?: Record<string, string | undefined>;
  headers?: Record<string, string>;
  resourceKeys?: Array<{ id: string; resourceKey: string | null }>;
  signal?: AbortSignal;
}

/** Sends a GET request, repeating it when Google is busy. Resolves only with a successful response. */
export async function driveGet(credential: DriveCredential, path: string, options: RequestOptions = {}): Promise<Response> {
  const url = new URL(`drive/v3/${path}`, `${config.googleApiUrl}/`);
  for (const [name, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  const keys = (options.resourceKeys ?? []).filter(({ resourceKey }) => resourceKey !== null);
  const headers = {
    ...options.headers,
    ...(keys.length > 0 && {
      'X-Goog-Drive-Resource-Keys': keys.map(({ id, resourceKey }) => `${id}/${resourceKey}`).join(','),
    }),
  };

  const { send = fetch } = credential;
  let wasRefused = false;
  let renew = false;
  for (let attempt = 0; ; attempt += 1) {
    const isLast = attempt >= ATTEMPTS - 1;
    let response: Response;
    try {
      response = await send(url, {
        headers: { ...headers, ...(await credential.headers(renew)) },
        signal: options.signal,
      });
      renew = false;
    } catch (error) {
      if (options.signal?.aborted || error instanceof HttpError) throw error;
      if (isLast) throw unreachable();
      await backoff(attempt, options.signal);
      continue;
    }
    if (response.ok) return response;
    const failure = await readFailure(response);
    if (failure.status === 401 && credential.access === 'account' && !wasRefused) {
      wasRefused = true;
      renew = true;
      continue;
    }
    if (isTemporary(failure) && !isLast) {
      await backoff(attempt, options.signal);
      continue;
    }
    throw explainFailure(failure, credential.access);
  }
}

/** Where a browser gets a file that is shared with everyone. */
export function downloadAddress({ id, resourceKey }: DriveReference): URL {
  const address = new URL('/download', config.googleDownloadUrl);
  address.search = new URLSearchParams({ id, export: 'download', confirm: 't', ...(resourceKey && { resourcekey: resourceKey }) }).toString();
  return address;
}

/** Reads items shared with everyone. Null when the server has no API key. */
export function linkCredential(): DriveCredential | null {
  const key = config.googleApiKey;
  // The header keeps the key out of addresses, which end up in logs.
  return key === null ? null : { access: 'link', headers: async () => ({ 'X-Goog-Api-Key': key }) };
}

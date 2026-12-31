import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../server/errors.ts';
import { settings } from './settings.ts';

/** Who knows the code gets a cookie, and is let in with it from then on. */

const COOKIE = 'studio';
/** Seconds. No browser keeps a cookie for longer. */
const LASTING = 400 * 24 * 60 * 60;

/** People write the code with capital letters, spaces and dashes. */
const keyFor = (code: string) => createHash('sha256').update(`studio:${code.toLowerCase().replaceAll(/[^a-z0-9]/g, '')}`).digest();

function rightKey(): Buffer {
  if (settings.code) return keyFor(settings.code);
  throw new HttpError(403, 'no_code', 'Bu sitenin erişim kodu yok. Netlify’da APP_CODE ayarını ekleyip siteyi yeniden yayınlayın.');
}

export function checkCode(code: string): void {
  if (!timingSafeEqual(keyFor(code), rightKey())) throw new HttpError(401, 'wrong_code', 'Kod doğru değil.');
}

export function checkVisitor(request: Request): void {
  const right = rightKey();
  const cookies = (request.headers.get('cookie') ?? '').split(';').map((cookie) => cookie.trim());
  const isKnown = cookies.some((cookie) => {
    const key = cookie.startsWith(`${COOKIE}=`) ? Buffer.from(cookie.slice(COOKIE.length + 1), 'hex') : null;
    return key?.length === right.length && timingSafeEqual(key, right);
  });
  if (!isKnown) throw new HttpError(401, 'locked', 'Erişim kodu gerekiyor.');
}

export function cookieFor(request: Request): string {
  const { protocol, pathname } = new URL(request.url);
  const secure = protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${rightKey().toString('hex')}; Path=${pathname}; Max-Age=${LASTING}; HttpOnly; SameSite=Strict${secure}`;
}

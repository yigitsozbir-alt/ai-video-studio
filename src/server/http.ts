import { z } from 'zod';
import { HOST } from '../core/host.ts';
import { HttpError } from './errors.ts';
import { explainHost, isOwnHost } from './host.ts';

/**
 * Wraps a route handler: refuses requests started by other websites and turns
 * errors into JSON of the form { error: { code, message } }.
 */
export function route<Context>(handler: (request: Request, context: Context) => Promise<Response>) {
  return async (request: Request, context: Context): Promise<Response> => {
    try {
      const host = request.headers.get('host');
      if (host !== null && !isOwnHost(host)) throw new HttpError(421, 'unknown_host', explainHost(host));
      if (isForeign(request)) throw new HttpError(403, 'foreign_origin', 'Bu istek başka bir siteden geldi.');
      return await handler(request, context);
    } catch (error) {
      if (error instanceof HttpError) {
        return Response.json(
          { error: { code: error.code, message: error.message, ...error.details } },
          { status: error.status },
        );
      }
      if (error instanceof z.ZodError) {
        console.warn('Rejected invalid request:', z.prettifyError(error));
        return Response.json(
          { error: { code: 'invalid_request', message: 'İstek geçersiz.', issues: error.issues.slice(0, 5) } },
          { status: 400 },
        );
      }
      console.error(`${request.method} ${new URL(request.url).pathname} failed`, error);
      return Response.json(
        { error: { code: 'internal', message: HOST.words.unexpected } },
        { status: 500 },
      );
    }
  };
}

/**
 * The app has no login yet, so any page open in the same browser could
 * otherwise call this API. Browsers label such requests; other clients do not.
 */
function isForeign(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) return site === 'cross-site' || (site === 'same-site' && request.method !== 'GET');
  const origin = request.headers.get('origin');
  if (origin === null) return false;
  return !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host');
}

export async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, 'invalid_json', 'İstek okunamadı.');
  }
  return schema.parse(body);
}

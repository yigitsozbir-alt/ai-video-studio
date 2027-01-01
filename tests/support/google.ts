import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for Google in the tests: the parts of the Drive API and of the
 * OAuth server that the app uses, and the pages that everybody can open without
 * a key. Error bodies are copied from real replies. It records every request,
 * so tests can prove that Drive is only ever read.
 */

export const FOLDER = 'application/vnd.google-apps.folder';
export const SHORTCUT = 'application/vnd.google-apps.shortcut';

export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parent?: string;
  content?: Buffer;
  /** Who can read it: anyone with the link, or the signed-in account. */
  isPublic?: boolean;
  isShared?: boolean;
  resourceKey?: string;
  canDownload?: boolean;
  trashed?: boolean;
  durationMillis?: number;
  thumbnail?: Buffer;
  target?: { id: string; mimeType: string };
  driveId?: string;
  modifiedTime?: string;
}

export interface FakeRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: IncomingMessage['headers'];
  body: Record<string, string>;
}

interface Fault {
  /** Applies to requests whose path contains this text. */
  path: string;
  /** Applies to all methods when missing. */
  method?: string;
  times: number;
  /** Cut the connection after this many bytes, or answer with an error. */
  dropAfter?: number;
  /** There is no answer at all. */
  isSilent?: boolean;
  status?: number;
  reason?: string;
  /** Where a browser is sent instead. */
  location?: string;
}

/** Google serves thumbnails from another host, whatever the address of the API is. */
const THUMBNAILS = 'https://lh3.googleusercontent.com';
const API_KEY = 'test-key';
const CLIENT = { id: 'client.apps.googleusercontent.com', secret: 'client-secret' };
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export class FakeGoogle {
  readonly files = new Map<string, FakeFile>();
  readonly requests: FakeRequest[] = [];
  readonly drives: Array<{ id: string; name: string }> = [];
  faults: Fault[] = [];
  /** What the person ticks on the consent page. */
  consent: { action: 'allow' | 'deny'; scope: string } = { action: 'allow', scope: SCOPE };
  pageSize = 1000;
  tokenLifetime = 3600;

  readonly #codes = new Map<string, { challenge: string; redirectUri: string; scope: string }>();
  readonly #accessTokens = new Set<string>();
  readonly #refreshTokens = new Set<string>();
  readonly #server = createServer((request, response) => {
    this.#handle(request, response).catch((error: unknown) => {
      console.error('fake Google failed', error);
      response.destroy();
    });
  });
  #origin = '';

  async start(): Promise<Record<string, string>> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    this.#origin = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return {
      GOOGLE_API_URL: this.#origin,
      GOOGLE_DRIVE_URL: this.#origin,
      GOOGLE_DOWNLOAD_URL: this.#origin,
      GOOGLE_TOKEN_URL: this.#origin,
      GOOGLE_SIGN_IN_URL: this.#origin,
      GOOGLE_API_KEY: API_KEY,
      GOOGLE_CLIENT_ID: CLIENT.id,
      GOOGLE_CLIENT_SECRET: CLIENT.secret,
      GOOGLE_RETRY_DELAY: '5',
    };
  }

  get url(): string {
    return this.#origin;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  add(file: Omit<FakeFile, 'id'> & { id?: string }): FakeFile {
    const stored = { ...file, id: file.id ?? `1${randomBytes(16).toString('hex')}` };
    this.files.set(stored.id, stored);
    return stored;
  }

  /** Sends requests for thumbnails here. Returns the function that ends it. */
  interceptThumbnails(): () => void {
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const address = input instanceof Request ? input.url : String(input);
      return original(address.startsWith(THUMBNAILS) ? address.replace(THUMBNAILS, this.#origin) : input, init);
    };
    return () => {
      globalThis.fetch = original;
    };
  }

  /** Ends the access Google gave, as if the person removed the app in their account. */
  revokeAll(): void {
    this.#accessTokens.clear();
    this.#refreshTokens.clear();
  }

  expireAccessTokens(): void {
    this.#accessTokens.clear();
  }

  get activeRefreshTokens(): number {
    return this.#refreshTokens.size;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.#origin);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
    const query = Object.fromEntries(url.searchParams);
    this.requests.push({ method: request.method ?? '', path: url.pathname, query, headers: request.headers, body });

    const fault = this.faults.find(
      ({ path, method = request.method, times }) => times > 0 && method === request.method && `${url.pathname}${url.search}`.includes(path),
    );
    if (fault) fault.times -= 1;
    if (fault?.isSilent) {
      response.destroy();
      return;
    }
    if (['/download', '/embeddedfolderview'].includes(url.pathname)) return this.#showOpenly(request, response, url, fault);
    if (fault?.status) {
      return apiError(response, fault.status, fault.reason ?? 'backendError', 'Simulated failure');
    }

    if (url.pathname === '/o/oauth2/v2/auth') return this.#authorize(response, query);
    if (url.pathname === '/token') return this.#token(response, body);
    if (url.pathname === '/revoke') {
      const isKnown = this.#refreshTokens.delete(body.token ?? '') || this.#accessTokens.delete(body.token ?? '');
      return json(response, isKnown ? 200 : 400, isKnown ? {} : { error: 'invalid_token' });
    }

    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (url.pathname.startsWith('/drive-storage/')) {
      const file = this.files.get(url.pathname.split('/')[2]!.replace(/=.*/, ''));
      if (!file?.thumbnail || !(file.isPublic || (token && this.#accessTokens.has(token)))) {
        response.writeHead(403).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(file.thumbnail);
      return;
    }
    if (!url.pathname.startsWith('/drive/v3/')) {
      response.writeHead(404).end();
      return;
    }

    if (token !== undefined) {
      if (!this.#accessTokens.has(token)) {
        return apiError(response, 401, 'authError', 'Invalid Credentials', 'UNAUTHENTICATED');
      }
    } else if (request.headers['x-goog-api-key'] !== API_KEY) {
      return json(response, 400, {
        error: {
          code: 400,
          message: 'API key not valid. Please pass a valid API key.',
          errors: [{ message: 'API key not valid. Please pass a valid API key.', domain: 'global', reason: 'badRequest' }],
          status: 'INVALID_ARGUMENT',
          details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
        },
      });
    }

    const isSignedIn = token !== undefined;
    const path = url.pathname.slice('/drive/v3/'.length);
    if (path === 'about') {
      return json(response, 200, { user: { displayName: 'Deneme Kişisi', emailAddress: 'deneme@example.com' } });
    }
    if (path === 'drives') return json(response, 200, { drives: this.drives });
    if (path === 'files') return this.#list(response, query, isSignedIn, request);
    const file = this.files.get(path.replace(/^files\//, ''));
    if (!file || !this.#canRead(file, isSignedIn, keysOf(request))) {
      return apiError(response, 404, 'notFound', `File not found: ${path.replace(/^files\//, '')}.`);
    }
    if (query.alt !== 'media') return json(response, 200, this.#describe(file));
    if (file.canDownload === false) {
      return apiError(response, 403, 'cannotDownloadFile', 'This file cannot be downloaded by the user.');
    }
    return this.#send(request, response, file.content ?? Buffer.alloc(0), fault?.dropAfter);
  }

  /** What browsers get. Errors do not say that other sites may read them, so the script of a page cannot tell them apart. */
  #showOpenly(request: IncomingMessage, response: ServerResponse, url: URL, fault: Fault | undefined): void {
    if (request.method === 'OPTIONS') {
      response.writeHead(200, { ...FOR_ALL, 'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS', 'Access-Control-Allow-Headers': 'Range' }).end();
      return;
    }
    const page = (status: number, html: string) => response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...(fault?.location && { Location: fault.location }) }).end(html);
    const id = url.searchParams.get('id') ?? '';
    const file = this.files.get(id);
    if (fault?.status) return void page(fault.status, '<html><title>Error</title></html>');
    if (!file || !this.#canRead(file, false, [`${id}/${url.searchParams.get('resourcekey')}`])) return void page(404, '<html><title>Error 404 (Not Found)!!1</title></html>');
    if (url.pathname === '/embeddedfolderview') {
      if (file.mimeType !== FOLDER) return void page(404, '<html><title>Error 404 (Not Found)!!1</title></html>');
      if (fault?.reason === 'page') return void page(200, `<html><title>${escaped(file.name)}</title><script>show([])</script></html>`);
      return void page(200, folderPage(file, [...this.files.values()].filter(({ parent, trashed }) => parent === id && !trashed)));
    }
    if (!file.content) return void page(404, '<html><title>Error 404 (Not Found)!!1</title></html>');
    if (file.canDownload === false || fault?.reason === 'page') return void page(200, '<html><title>Google Drive - Quota exceeded</title></html>');
    this.#send(request, response, file.content, fault?.dropAfter, {
      ...FOR_ALL,
      // Google sends the letters as they are, although headers are not made for that.
      'Content-Disposition': Buffer.from(`attachment; filename="${file.name}"`, 'utf8').toString('latin1'),
      'Last-Modified': new Date(file.modifiedTime ?? '2026-12-01T10:00:00.000Z').toUTCString(),
    });
  }

  #canRead(file: FakeFile, isSignedIn: boolean, keys: string[]): boolean {
    if (isSignedIn) return true;
    for (let item: FakeFile | undefined = file; item; item = this.files.get(item.parent ?? '')) {
      if (!item.isPublic) continue;
      return item.resourceKey === undefined || keys.includes(`${item.id}/${item.resourceKey}`);
    }
    return false;
  }

  #describe(file: FakeFile): Record<string, unknown> {
    const isFile = file.content !== undefined;
    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      trashed: file.trashed ?? false,
      modifiedTime: file.modifiedTime ?? '2026-12-01T10:00:00.000Z',
      driveId: file.driveId,
      resourceKey: file.resourceKey,
      capabilities: { canDownload: isFile && file.canDownload !== false, canListChildren: file.mimeType === FOLDER },
      ...(isFile && {
        size: String(file.content!.length),
        sha256Checksum: createHash('sha256').update(file.content!).digest('hex'),
        md5Checksum: createHash('md5').update(file.content!).digest('hex'),
      }),
      ...(file.durationMillis && { videoMediaMetadata: { durationMillis: String(file.durationMillis) } }),
      ...(file.thumbnail && { thumbnailLink: `${THUMBNAILS}/drive-storage/${file.id}=s220` }),
      ...(file.target && { shortcutDetails: { targetId: file.target.id, targetMimeType: file.target.mimeType } }),
    };
  }

  #list(response: ServerResponse, query: Record<string, string>, isSignedIn: boolean, request: IncomingMessage): void {
    const q = query.q ?? '';
    const parent = /'([^']+)' in parents/.exec(q)?.[1];
    const name = /name contains '((?:[^'\\]|\\.)*)'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1').toLocaleLowerCase('tr');
    const types = [...q.matchAll(/mimeType (=|contains) '([^']+)'/g)].map((match) => ({ exact: match[1] === '=', type: match[2]! }));
    if (parent && parent !== 'root') {
      const folder = this.files.get(parent);
      if (!folder || !this.#canRead(folder, isSignedIn, keysOf(request))) {
        return apiError(response, 404, 'notFound', 'File not found: .');
      }
    }
    const matches = [...this.files.values()].filter(
      (file) =>
        (!q.includes('trashed = false') || !file.trashed) &&
        (parent === undefined || (file.parent ?? 'root') === parent) &&
        (!q.includes('sharedWithMe = true') || file.isShared) &&
        (name === undefined || file.name.toLocaleLowerCase('tr').includes(name)) &&
        (types.length === 0 ||
          types.some(({ exact, type }) => (exact ? file.mimeType === type : file.mimeType.startsWith(type)))),
    );
    const collator = new Intl.Collator('tr', { numeric: true });
    matches.sort((a, b) =>
      query.orderBy?.startsWith('modifiedTime')
        ? (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? '')
        : Number(b.mimeType === FOLDER) - Number(a.mimeType === FOLDER) || collator.compare(a.name, b.name),
    );
    const start = Number(query.pageToken ?? 0);
    const size = Math.min(this.pageSize, Number(query.pageSize ?? 100));
    const page = matches.slice(start, start + size);
    json(response, 200, {
      files: page.map((file) => this.#describe(file)),
      ...(start + size < matches.length && { nextPageToken: String(start + size) }),
    });
  }

  #send(request: IncomingMessage, response: ServerResponse, content: Buffer, dropAfter: number | undefined, headers: Record<string, string> = {}): void {
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const start = Number(range?.[1] ?? 0);
    const end = Math.min(Number(range?.[2] || content.length - 1), content.length - 1);
    if (start > end) {
      response.writeHead(416, { 'Content-Range': `bytes */${content.length}` }).end();
      return;
    }
    response.writeHead(range ? 206 : 200, {
      ...headers,
      'Content-Type': 'application/octet-stream',
      'Content-Length': end + 1 - start,
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${content.length}` }),
    });
    if (dropAfter === undefined) {
      response.end(content.subarray(start, end + 1));
      return;
    }
    response.write(content.subarray(start, start + dropAfter), () => setTimeout(() => response.destroy(), 20));
  }

  #authorize(response: ServerResponse, query: Record<string, string>): void {
    const target = new URL(query.redirect_uri!);
    target.searchParams.set('state', query.state ?? '');
    const isValid =
      query.client_id === CLIENT.id &&
      query.response_type === 'code' &&
      query.access_type === 'offline' &&
      query.code_challenge_method === 'S256' &&
      query.scope === SCOPE;
    if (!isValid) {
      response.writeHead(400).end('Error 400: invalid_request');
      return;
    }
    if (this.consent.action === 'deny') {
      target.searchParams.set('error', 'access_denied');
    } else {
      const code = randomBytes(12).toString('hex');
      this.#codes.set(code, {
        challenge: query.code_challenge!,
        redirectUri: query.redirect_uri!,
        scope: this.consent.scope,
      });
      target.searchParams.set('code', code);
      target.searchParams.set('scope', this.consent.scope);
    }
    response.writeHead(302, { Location: target.href }).end();
  }

  #token(response: ServerResponse, body: Record<string, string>): void {
    if (body.client_id !== CLIENT.id || body.client_secret !== CLIENT.secret) {
      return json(response, 401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' });
    }
    const accessToken = `access-${randomBytes(8).toString('hex')}`;
    const issued = { access_token: accessToken, expires_in: this.tokenLifetime, token_type: 'Bearer' };
    if (body.grant_type === 'refresh_token') {
      if (!this.#refreshTokens.has(body.refresh_token ?? '')) {
        return json(response, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      }
      this.#accessTokens.add(accessToken);
      return json(response, 200, { ...issued, scope: SCOPE });
    }
    const code = this.#codes.get(body.code ?? '');
    this.#codes.delete(body.code ?? '');
    const challenge = createHash('sha256').update(body.code_verifier ?? '').digest('base64url');
    if (!code || code.challenge !== challenge || code.redirectUri !== body.redirect_uri) {
      return json(response, 400, { error: 'invalid_grant', error_description: 'Bad Request' });
    }
    const refreshToken = `refresh-${randomBytes(8).toString('hex')}`;
    this.#accessTokens.add(accessToken);
    this.#refreshTokens.add(refreshToken);
    json(response, 200, { ...issued, refresh_token: refreshToken, scope: code.scope });
  }
}

/** Google lets the scripts of all pages read the files that everybody may see. */
const FOR_ALL = { 'Access-Control-Allow-Origin': '*' };

const keysOf = ({ headers }: IncomingMessage) => String(headers['x-goog-drive-resource-keys'] ?? '').split(',');

const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll("'", '&#39;');

/** How Google shows a folder to those who have the link, without what nobody needs. */
function folderPage(folder: FakeFile, entries: FakeFile[]): string {
  const show = ({ id, name, mimeType, resourceKey, thumbnail }: FakeFile) => {
    const key = resourceKey ? `&amp;resourcekey=${resourceKey}` : '';
    const isFolder = mimeType === FOLDER;
    const isDocument = !isFolder && mimeType.startsWith('application/vnd.google-apps.');
    const place = isFolder ? `drive/folders/${id}` : `file/d/${id}/view`;
    const address = isDocument ? `https://docs.google.com/document/d/${id}/edit` : `https://drive.google.com/${place}?usp=drive_web${key}`;
    const symbol = isFolder ? '<div aria-label="Folder"></div>' : `<img src="https://drive-thirdparty.googleusercontent.com/16/type/${mimeType}" alt=""/>`;
    const picture = thumbnail ? `<img src="${THUMBNAILS}/drive-storage/${id}=s190" alt="Video"/>` : '';
    return [
      `<div class="flip-entry" id="entry-${id}" tabindex="0" role="link"><div class="flip-entry-info"><a href="${address}" target="_blank">`,
      `<div class="flip-entry-visual">${picture}</div><div class="flip-entry-list-icon">${symbol}</div><div class="flip-entry-title">${escaped(name)}</div>`,
      '</a></div><div class="flip-entry-last-modified"><div>Dec 19</div></div></div>',
    ].join('');
  };
  return `<!DOCTYPE html><html><head><title>${escaped(folder.name)} </title></head><body><div class="flip-entries">${entries.map(show).join('')}</div></body></html>`;
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=UTF-8' }).end(JSON.stringify(body));
}

function apiError(response: ServerResponse, code: number, reason: string, message: string, status?: string): void {
  json(response, code, { error: { code, message, errors: [{ message, domain: 'global', reason }], ...(status && { status }) } });
}

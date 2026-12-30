import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { SIGN_IN_ERRORS, type GoogleStatus, type SignInError } from '../../core/drive.ts';
import { localPath } from '../../core/local-path.ts';
import { config } from '../config.ts';
import { HttpError } from '../errors.ts';
import { listDirectory, readJson, writeJson } from '../files.ts';
import { withLock } from '../lock.ts';
import { paths } from '../paths.ts';
import { driveGet, readFailure, unreachable, type DriveCredential } from './api.ts';
import { seal, unseal } from './vault.ts';

/**
 * Connects a Google account with OAuth 2.0: authorization code flow with PKCE.
 *
 * The app has no user accounts, so a connection belongs to one browser. That
 * browser holds a random session id in a cookie scripts cannot read. The server
 * stores the tokens encrypted, under the hash of that id. Neither the cookie
 * nor the data folder is enough on its own, and tokens never reach the browser.
 */

/** Google itself refuses any change to files made with this permission. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

const SESSION_COOKIE = 'google_session';
const FLOW_COOKIE = 'google_flow';
const SESSION_SECONDS = 180 * 24 * 60 * 60;
const FLOW_SECONDS = 10 * 60;

interface StoredAccount {
  refreshToken: string;
  accessToken: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
  name: string;
  email: string;
}

interface SignInFlow {
  state: string;
  verifier: string;
  redirectUri: string;
  /** Page to go back to. Null when the sign-in runs in a window of its own. */
  returnTo: string | null;
  expiresAt: number;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
}

const randomToken = () => randomBytes(32).toString('base64url');
const digest = (text: string, encoding: 'hex' | 'base64url') => createHash('sha256').update(text).digest(encoding);

function signInError(code: SignInError, detail: string | null = null): HttpError {
  return new HttpError(code === 'google_not_configured' ? 501 : 502, code, SIGN_IN_ERRORS[code], { detail });
}

/* ------------------------------------------------------------------ */
/* Cookies and addresses                                               */
/* ------------------------------------------------------------------ */

function readCookie(request: Request, name: string): string | null {
  const pairs = (request.headers.get('cookie') ?? '').split(';').map((pair) => pair.trim());
  return pairs.find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1) || null;
}

function publicOrigin(request: Request): string {
  if (config.appUrl !== null) return new URL(config.appUrl).origin;
  const { host, protocol } = new URL(request.url);
  const first = (name: string) => request.headers.get(name)?.split(',')[0]?.trim();
  const scheme = first('x-forwarded-proto') ?? protocol.replace(':', '');
  return `${scheme}://${first('x-forwarded-host') ?? first('host') ?? host}`;
}

function cookie(request: Request, name: string, value: string, maxAge: number): string {
  const secure = publicOrigin(request).startsWith('https:') ? '; Secure' : '';
  // Lax, because Google's redirect back to the app has to carry the cookie.
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}

/* ------------------------------------------------------------------ */
/* Signing in                                                          */
/* ------------------------------------------------------------------ */

/** Sends the browser to Google's consent page. */
export async function beginSignIn(request: Request): Promise<Response> {
  const returnTo = localPath(new URL(request.url).searchParams.get('returnTo'));
  const client = config.googleClient;
  if (!client) return resultPage(returnTo, 'google_not_configured', []);
  const flow: SignInFlow = {
    state: randomToken(),
    verifier: randomToken(),
    redirectUri: `${publicOrigin(request)}/api/google/callback`,
    returnTo,
    expiresAt: Date.now() + FLOW_SECONDS * 1000,
  };
  const target = new URL('/o/oauth2/v2/auth', config.googleSignInUrl);
  target.search = new URLSearchParams({
    client_id: client.id,
    redirect_uri: flow.redirectUri,
    response_type: 'code',
    scope: DRIVE_SCOPE,
    // Offline access and a fresh consent are what makes Google issue a refresh token.
    access_type: 'offline',
    prompt: 'consent select_account',
    state: flow.state,
    code_challenge: digest(flow.verifier, 'base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return redirect(target.href, [cookie(request, FLOW_COOKIE, await seal(flow, 'sign-in'), FLOW_SECONDS)]);
}

function resultPage(returnTo: string | null, error: SignInError | null, cookies: string[]): Response {
  const query = new URLSearchParams({ ...(returnTo && { returnTo }), ...(error && { error }) });
  return redirect(`/google?${query}`, cookies);
}

/** Handles the return from Google: trades the code for tokens and stores them. */
export async function finishSignIn(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const sealed = readCookie(request, FLOW_COOKIE);
  const flow = sealed === null ? null : await unseal<SignInFlow>(sealed, 'sign-in');
  const clearFlow = cookie(request, FLOW_COOKIE, '', 0);
  try {
    const state = Buffer.from(digest(query.get('state') ?? '', 'hex'));
    // The state proves that this browser started the sign-in, not another site.
    if (!flow || flow.expiresAt < Date.now() || !timingSafeEqual(state, Buffer.from(digest(flow.state, 'hex')))) {
      throw signInError('google_state');
    }
    if (query.get('error') === 'access_denied') throw signInError('google_denied');
    const code = query.get('code');
    if (!code) throw signInError('google_refused', query.get('error'));

    const tokens = await requestTokens({
      grant_type: 'authorization_code',
      code,
      code_verifier: flow.verifier,
      redirect_uri: flow.redirectUri,
    });
    // People can untick a permission on Google's page and still continue.
    if (!tokens.scope?.split(' ').includes(DRIVE_SCOPE)) {
      await revoke(tokens.access_token);
      throw signInError('google_scope_missing');
    }
    if (!tokens.refresh_token) throw signInError('google_refused', 'refresh_token');

    await forgetPrevious(request);
    const session = randomToken();
    await storeAccount(digest(session, 'hex'), {
      refreshToken: tokens.refresh_token,
      accessToken: tokens.access_token,
      expiresAt: Date.now() + tokens.expires_in * 1000,
      ...(await readProfile(tokens.access_token)),
    });
    return resultPage(flow.returnTo, null, [clearFlow, cookie(request, SESSION_COOKIE, session, SESSION_SECONDS)]);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    console.warn(`Google sign-in failed: ${error.code}`, error.details.detail ?? '');
    const code = Object.hasOwn(SIGN_IN_ERRORS, error.code) ? (error.code as SignInError) : 'google_refused';
    return resultPage(flow?.returnTo ?? null, code, [clearFlow]);
  }
}

/**
 * Drops the tokens this browser had before. They are not revoked at Google: for
 * the same account that would also end the connection that was just made.
 */
async function forgetPrevious(request: Request): Promise<void> {
  const session = sessionOf(request);
  if (session !== null) await rm(accountFile(session), { force: true });
  // Browsers forget their cookie silently, which leaves tokens nobody can use.
  const oldest = Date.now() - SESSION_SECONDS * 1000;
  for (const name of await listDirectory(paths.googleAccounts())) {
    const file = path.join(paths.googleAccounts(), name);
    if ((await stat(file)).mtimeMs < oldest) await rm(file, { force: true });
  }
}

async function requestTokens(parameters: Record<string, string>): Promise<TokenResponse> {
  const client = config.googleClient;
  if (!client) throw signInError('google_not_configured');
  let response: Response;
  try {
    response = await fetch(new URL('/token', config.googleTokenUrl), {
      method: 'POST',
      body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...parameters }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw signInError('google_unreachable');
  }
  if (response.ok) return (await response.json()) as TokenResponse;
  const failure = await readFailure(response);
  if (failure.reasons.includes('invalid_client') || failure.reasons.includes('unauthorized_client')) {
    throw signInError('google_client_invalid', failure.message);
  }
  if (failure.reasons.includes('invalid_grant')) {
    throw new HttpError(401, 'google_reconnect', 'Google bağlantısı sona ermiş. Hesabı yeniden bağlayın.', {
      detail: `Google: ${failure.message}`,
    });
  }
  throw signInError(failure.status >= 500 ? 'google_unreachable' : 'google_refused', failure.message);
}

async function readProfile(accessToken: string): Promise<{ name: string; email: string }> {
  const response = await driveGet(
    { access: 'account', headers: async () => ({ Authorization: `Bearer ${accessToken}` }) },
    'about',
    { query: { fields: 'user(displayName,emailAddress)' } },
  );
  const { user } = (await response.json()) as { user?: { displayName?: string; emailAddress?: string } };
  return { name: user?.displayName ?? '', email: user?.emailAddress ?? '' };
}

/** Withdraws the permission at Google. Failing is fine: the token is forgotten here either way. */
async function revoke(token: string): Promise<void> {
  try {
    await fetch(new URL('/revoke', config.googleTokenUrl), {
      method: 'POST',
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.warn('Google could not be told to revoke a token:', error);
  }
}

/* ------------------------------------------------------------------ */
/* Stored accounts                                                     */
/* ------------------------------------------------------------------ */

const accountFile = (session: string) => path.join(paths.googleAccounts(), `${session}.json`);

/** Names the stored tokens of this browser. Null when it never connected an account. */
export function sessionOf(request: Request): string | null {
  const value = readCookie(request, SESSION_COOKIE);
  return value === null ? null : digest(value, 'hex');
}

async function storeAccount(session: string, account: StoredAccount): Promise<void> {
  await mkdir(paths.googleAccounts(), { recursive: true, mode: 0o700 });
  await writeJson(accountFile(session), { sealed: await seal(account, session) });
}

async function readAccount(session: string): Promise<StoredAccount | null> {
  const stored = await readJson<{ sealed: string }>(accountFile(session));
  return stored ? unseal<StoredAccount>(stored.sealed, session) : null;
}

const reconnect = () =>
  new HttpError(401, 'google_reconnect', 'Google hesabı bağlı değil. Hesabı yeniden bağlayın.', { detail: null });

/** A token that is valid now. `refused` is one that Google no longer accepts. */
function accessToken(session: string, refused: string | null): Promise<string> {
  return withLock(`google:${session}`, async () => {
    const account = await readAccount(session);
    if (!account) throw reconnect();
    if (account.accessToken !== refused && account.expiresAt > Date.now() + 60_000) return account.accessToken;
    let tokens: TokenResponse;
    try {
      tokens = await requestTokens({ grant_type: 'refresh_token', refresh_token: account.refreshToken });
    } catch (error) {
      if (error instanceof HttpError && error.code === 'google_reconnect') await rm(accountFile(session), { force: true });
      throw error instanceof HttpError && error.code === 'google_unreachable' ? unreachable() : error;
    }
    await storeAccount(session, {
      ...account,
      accessToken: tokens.access_token,
      expiresAt: Date.now() + tokens.expires_in * 1000,
      refreshToken: tokens.refresh_token ?? account.refreshToken,
    });
    return tokens.access_token;
  });
}

/** Reads Drive as the connected account. */
export function accountCredential(session: string): DriveCredential {
  let last: string | null = null;
  return {
    access: 'account',
    headers: async (renew = false) => {
      last = await accessToken(session, renew ? last : null);
      return { Authorization: `Bearer ${last}` };
    },
  };
}

export async function googleStatus(request: Request): Promise<GoogleStatus> {
  const session = sessionOf(request);
  const account = session === null ? null : await readAccount(session);
  return {
    canReadLinks: config.googleApiKey !== null,
    canSignIn: config.googleClient !== null,
    account: account && { name: account.name, email: account.email },
  };
}

/** The account of this browser, or null when none is connected. */
export async function requestCredential(request: Request): Promise<DriveCredential | null> {
  const session = sessionOf(request);
  return session !== null && (await readAccount(session)) ? accountCredential(session) : null;
}

/** Forgets the account of this browser and withdraws the permission at Google. */
export async function disconnect(request: Request): Promise<string> {
  const session = sessionOf(request);
  if (session !== null) {
    await withLock(`google:${session}`, async () => {
      const account = await readAccount(session);
      await rm(accountFile(session), { force: true });
      if (account) await revoke(account.refreshToken);
    });
  }
  return cookie(request, SESSION_COOKIE, '', 0);
}

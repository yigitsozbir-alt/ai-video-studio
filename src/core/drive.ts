import type { Asset, AssetKind } from './asset.ts';

/** Points at a Drive item. Links to some older files only work together with their resource key. */
export interface DriveReference {
  id: string;
  resourceKey: string | null;
}

/**
 * How an item can be read: `link` uses the server's API key and reaches items
 * shared with everyone, `account` uses the Google account of this browser.
 */
export type DriveAccess = 'link' | 'account';

export interface DriveItem extends DriveReference {
  access: DriveAccess;
  kind: AssetKind | 'folder';
  name: string;
  /** Folders between the shared folder and this item. */
  folder: string;
  size: number | null;
  /** Seconds. Null when Drive has not measured the file. */
  duration: number | null;
  modifiedAt: string | null;
  thumbnailUrl: string | null;
  /** Why this item cannot be used. Null when it can. */
  problem: string | null;
}

export interface DriveListing {
  items: DriveItem[];
  /** Set when there is more than was listed. */
  nextPage: string | null;
}

export interface LinkResult {
  items: DriveItem[];
  /** Links that could not be read, with the reason. */
  failures: Array<{ link: string; message: string; detail: string | null }>;
  /** More files were found than one import may hold. */
  isTruncated: boolean;
}

/** As many files as there is room for: from everywhere in the list, and videos rather than photos. */
export function chooseItems(items: readonly DriveItem[], room: number): DriveItem[] {
  const chosen = new Set<DriveItem>();
  for (const kind of ['audio', 'video', 'image'] as const) {
    const some = items.filter((item) => item.kind === kind && item.problem === null);
    const count = Math.min(some.length, Math.max(0, room - chosen.size));
    for (let index = 0; index < count; index += 1) chosen.add(some[Math.floor((index * some.length) / count)]!);
  }
  return items.filter((item) => chosen.has(item));
}

export interface ImportItem extends DriveReference {
  access: DriveAccess;
}

export interface ImportResult {
  assets: Asset[];
  /** Items that were left out, with the reason. The name is null when the item could not be read. */
  skipped: Array<{ id: string; name: string | null; reason: string }>;
  isTruncated: boolean;
}

export const DRIVE_SECTIONS = ['recent', 'mine', 'shared', 'drives'] as const;
export type DriveSection = (typeof DRIVE_SECTIONS)[number];

export interface GoogleStatus {
  /** The server can read links that are shared with everyone. */
  canReadLinks: boolean;
  /** The server has an OAuth client, so an account can be connected. */
  canSignIn: boolean;
  account: { name: string; email: string } | null;
}

export const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
export const RESOURCE_KEY = /^[A-Za-z0-9_-]{1,100}$/;

const DRIVE_HOSTS = new Set(['drive.google.com', 'docs.google.com', 'drive.usercontent.google.com']);

function parseLink(text: string): DriveReference | null {
  const address = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  const host = url.hostname.toLowerCase();
  // Mail and search results wrap links in a redirect.
  if (host === 'www.google.com' && url.pathname === '/url') {
    const target = url.searchParams.get('q') ?? url.searchParams.get('url');
    return target ? parseLink(target) : null;
  }
  if (!DRIVE_HOSTS.has(host)) return null;
  const id = /\/(?:d|folders)\/([^/?#]+)/.exec(url.pathname)?.[1] ?? url.searchParams.get('id');
  if (!id || !DRIVE_ID.test(id)) return null;
  const resourceKey = url.searchParams.get('resourcekey') ?? url.searchParams.get('resourceKey');
  return { id, resourceKey: resourceKey && RESOURCE_KEY.test(resourceKey) ? resourceKey : null };
}

const LINK = /(?:https?:\/\/|(?:drive|docs)\.google\.com\/)[^\s<>"']+/gi;

function readLink(match: string): { link: string; reference: DriveReference | null } {
  // Punctuation of the surrounding sentence is not part of the link.
  const link = match.replace(/[),.;\]]+$/, '');
  return { link, reference: parseLink(link) };
}

/**
 * Finds every link in pasted text. `reference` is null for links that do not
 * point at a Drive file or folder.
 */
export function findDriveLinks(text: string): Array<{ link: string; reference: DriveReference | null }> {
  const seen = new Set<string>();
  return (text.match(LINK) ?? [])
    .map(readLink)
    .filter(({ link, reference }) => {
      const key = reference?.id ?? link;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** What a text says apart from its links to Drive. Leaves out only those that are also in `links`. */
export function withoutDriveLinks(text: string, links = text): string {
  const ids = new Set(findDriveLinks(links).map(({ reference }) => reference?.id));
  return text
    .replace(LINK, (match) => {
      const { reference } = readLink(match);
      return reference && ids.has(reference.id) ? '' : match;
    })
    .replace(/[^\S\n]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** What the page after signing in with Google says, by error code. */
export const SIGN_IN_ERRORS = {
  google_not_configured: 'Sunucuda Google girişi ayarlanmamış. GOOGLE_CLIENT_ID ve GOOGLE_CLIENT_SECRET tanımlanmalı.',
  google_state: 'Bağlanma isteğinin süresi doldu. Yeniden deneyin.',
  google_denied: 'İzin verilmedi. Drive’dan dosya seçebilmek için okuma izni gerekir.',
  google_scope_missing: 'Drive dosyalarını okuma izni işaretlenmemiş. Yeniden bağlanıp izni onaylayın.',
  google_client_invalid: 'Google istemci bilgileri geçersiz. GOOGLE_CLIENT_ID ve GOOGLE_CLIENT_SECRET kontrol edilmeli.',
  google_refused: 'Google bağlantıyı tamamlamadı. Yeniden deneyin.',
  google_unreachable: 'Google’a ulaşılamadı. Biraz sonra yeniden deneyin.',
} as const;
export type SignInError = keyof typeof SIGN_IN_ERRORS;

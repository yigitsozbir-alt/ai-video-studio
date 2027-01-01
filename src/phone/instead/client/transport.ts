import type { send as server } from '../../../client/transport.ts';
import * as claude from '../../../app/api/claude/route.ts';
import * as google from '../../../app/api/google/route.ts';
import * as links from '../../../app/api/google/links/route.ts';
import * as projects from '../../../app/api/projects/route.ts';
import * as project from '../../../app/api/projects/[projectId]/route.ts';
import * as captions from '../../../app/api/projects/[projectId]/captions/route.ts';
import * as copy from '../../../app/api/projects/[projectId]/copy/route.ts';
import * as edits from '../../../app/api/projects/[projectId]/edits/route.ts';
import * as edit from '../../../app/api/projects/[projectId]/edits/[editId]/route.ts';
import * as retry from '../../../app/api/projects/[projectId]/edits/[editId]/retry/route.ts';
import * as exports from '../../../app/api/projects/[projectId]/exports/route.ts';
import * as oneExport from '../../../app/api/projects/[projectId]/exports/[jobId]/route.ts';
import * as imports from '../../../app/api/projects/[projectId]/imports/route.ts';
import * as media from '../../../app/api/projects/[projectId]/media/route.ts';
import * as asset from '../../../app/api/projects/[projectId]/media/[assetId]/route.ts';
import * as restore from '../../../app/api/projects/[projectId]/restore/route.ts';
import { publicFile } from '../../../server/assets.ts';
import { exportCover, finishedExport } from '../../../server/exports.ts';
import { addressOf, forgetDeleted } from '../../addresses.ts';

/** The server is in the page itself. Its routes are called as if a request had arrived. */

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const ROUTES: Array<[address: string, methods: object]> = [
  ['/claude', claude],
  ['/google', google],
  ['/google/links', links],
  ['/projects', projects],
  ['/projects/[projectId]', project],
  ['/projects/[projectId]/captions', captions],
  ['/projects/[projectId]/copy', copy],
  ['/projects/[projectId]/edits', edits],
  ['/projects/[projectId]/edits/[editId]', edit],
  ['/projects/[projectId]/edits/[editId]/retry', retry],
  ['/projects/[projectId]/exports', exports],
  ['/projects/[projectId]/exports/[jobId]', oneExport],
  ['/projects/[projectId]/imports', imports],
  ['/projects/[projectId]/media', media],
  ['/projects/[projectId]/media/[assetId]', asset],
  ['/projects/[projectId]/restore', restore],
];

export const send: typeof server = async (path, init) => {
  const { pathname, search } = new URL(path, 'https://phone.invalid');
  const { method = 'GET' } = init;
  for (const [address, methods] of ROUTES) {
    const params = match(address, pathname);
    const handler = params && (methods as Record<string, Handler | undefined>)[method];
    if (!handler) continue;
    const request = new Request(`https://phone.invalid/api${pathname}${search}`, init);
    const response = await handler(request, { params: Promise.resolve(params) });
    init.signal?.throwIfAborted();
    if (method === 'DELETE') await forgetDeleted();
    const { status } = response;
    if (response.body === null || status === 204) return response;
    return new Response(await withAddresses(await response.text()), { status, headers: { 'Content-Type': 'application/json' } });
  }
  return Response.json({ error: { code: 'not_found', message: 'Bu özellik burada kullanılamıyor.' } }, { status: 404 });
};

/** The values for the names in brackets. Null when the address is another one. */
function match(address: string, pathname: string): Record<string, string> | null {
  const [wanted, given] = [address.split('/'), pathname.split('/')];
  if (wanted.length !== given.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of wanted.entries()) {
    const name = /^\[(.+)\]$/.exec(part)?.[1];
    if (name) params[name] = decodeURIComponent(given[index]!);
    else if (part !== given[index]) return null;
  }
  return params;
}

const ADDRESSES = /"\/api\/(?:projects\/|google\/thumbnail\?)[^"\\]+"/g;

/** Puts addresses that work in this page in the place of those on a server. */
async function withAddresses(json: string): Promise<string> {
  const found = new Set(json.match(ADDRESSES));
  const known = new Map(await Promise.all(Array.from(found, async (text) => [text, await inPage(text.slice(1, -1))] as const)));
  return known.size === 0 ? json : json.replace(ADDRESSES, (text) => JSON.stringify(known.get(text)));
}

/** Null when the file is not there, so the page shows that there is none. */
async function inPage(address: string): Promise<string | null> {
  const { pathname, searchParams } = new URL(address, 'https://phone.invalid');
  // Pictures of shared files need no key.
  if (pathname === '/api/google/thumbnail') return searchParams.get('src');
  const [, , , projectId = '', kind, id = '', name = ''] = pathname.split('/');
  try {
    if (kind === 'media') {
      const { file, contentType } = await publicFile(projectId, id, name, Number(searchParams.get('turn') ?? 0));
      return await addressOf(file, contentType);
    }
    if (name === 'cover') return await addressOf(await exportCover(projectId, id), 'image/webp');
    const { file, downloadName } = await finishedExport(projectId, id);
    return await addressOf(file, 'video/mp4', downloadName);
  } catch (error) {
    console.warn(`There is nothing at ${address}:`, error);
    return null;
  }
}

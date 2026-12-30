import { z } from 'zod';
import { DRIVE_ID, DRIVE_SECTIONS, RESOURCE_KEY } from '@/core/drive';
import { HttpError } from '@/server/errors';
import { requestCredential } from '@/server/google/account';
import { browse } from '@/server/google/drive';
import { route } from '@/server/http';

const querySchema = z.object({
  section: z.enum(DRIVE_SECTIONS).default('recent'),
  folder: z.string().regex(DRIVE_ID).nullable().default(null),
  resourceKey: z.string().regex(RESOURCE_KEY).nullable().default(null),
  search: z.string().trim().max(200).default(''),
  page: z.string().max(4000).nullable().default(null),
});

/** One page of the connected account's Drive. */
export const GET = route(async (request) => {
  const query = querySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
  const credential = await requestCredential(request);
  if (!credential) throw new HttpError(401, 'google_reconnect', 'Google hesabı bağlı değil. Önce hesabı bağlayın.');
  const folder = query.folder === null ? null : { id: query.folder, resourceKey: query.resourceKey };
  return Response.json(await browse(credential, { ...query, folder }), { headers: { 'Cache-Control': 'no-store' } });
});

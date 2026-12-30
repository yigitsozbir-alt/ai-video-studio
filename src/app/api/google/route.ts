import { disconnect, googleStatus } from '@/server/google/account';
import { route } from '@/server/http';

const PRIVATE = { 'Cache-Control': 'no-store' };

/** What this server and this browser can read from Google Drive. */
export const GET = route(async (request) => Response.json({ google: await googleStatus(request) }, { headers: PRIVATE }));

export const DELETE = route(async (request) => {
  const clearCookie = await disconnect(request);
  return new Response(null, { status: 204, headers: { 'Set-Cookie': clearCookie } });
});

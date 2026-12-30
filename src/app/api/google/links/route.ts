import { z } from 'zod';
import { requestCredential } from '@/server/google/account';
import { linkCredential } from '@/server/google/api';
import { readLinks } from '@/server/google/drive';
import { readBody, route } from '@/server/http';

const linksSchema = z.object({ text: z.string().max(20_000) });

/** Lists the media behind pasted links. A connected account helps with links that are not public. */
export const POST = route(async (request) => {
  const { text } = await readBody(request, linksSchema);
  const credentials = [linkCredential(), await requestCredential(request)].filter((credential) => credential !== null);
  return Response.json(await readLinks(text, credentials));
});

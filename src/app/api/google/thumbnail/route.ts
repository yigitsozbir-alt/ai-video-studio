import { requestCredential } from '@/server/google/account';
import { fetchThumbnail } from '@/server/google/drive';
import { route } from '@/server/http';

export const GET = route(async (request) => {
  const query = new URL(request.url).searchParams;
  const credential = query.get('access') === 'account' ? await requestCredential(request) : null;
  return fetchThumbnail(credential, query.get('src') ?? '');
});

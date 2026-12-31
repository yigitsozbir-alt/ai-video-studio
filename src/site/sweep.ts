import { mapLimited } from '../server/parallel.ts';
import { MONTH, timeOf } from './budget.ts';
import { stores } from './stores.ts';

/** Pictures and questions of a film are there for a day, in case it is interrupted. */
const DAY = 24 * 60 * 60 * 1000;

/** Takes away what nobody needs any more. */
export async function sweep(): Promise<void> {
  const now = Date.now();
  for (const store of [stores.pictures(), stores.questions(), stores.answers()]) {
    const { blobs } = await store.list();
    await mapLimited(blobs, 16, async ({ key }) => {
      const found = await store.getMetadata(key);
      if (found && !(Number(found.metadata.at) > now - DAY)) await store.delete(key);
    });
  }
  const spending = stores.spending();
  const { blobs } = await spending.list();
  await mapLimited(blobs.filter(({ key }) => timeOf(key) < now - MONTH), 16, ({ key }) => spending.delete(key));
}

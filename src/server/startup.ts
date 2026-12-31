import { claimDataFolder } from './claim.ts';
import { config } from './config.ts';
import { resumeWork } from './resume.ts';
import { emptyTrash } from './trash.ts';

/** Runs before the server answers its first request. */
export async function startUp(): Promise<void> {
  if (process.env.APP_URL && !config.appUrl) {
    console.error(`APP_URL “${process.env.APP_URL}” kullanılamıyor. Tam bir adres olmalı, örneğin https://video.example.com`);
  }
  if (!(await claimDataFolder())) process.exit(1);
  // Nobody has to wait for it.
  resumeWork().catch((error: unknown) => console.error('Could not go on with interrupted work:', error));
  emptyTrash().catch((error: unknown) => console.warn('Could not empty the trash:', error));
}

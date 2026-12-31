import { resumeAssets } from './assets.ts';
import { claimDataFolder } from './claim.ts';
import { config } from './config.ts';
import { listEdits } from './edits.ts';
import { listDirectory } from './files.ts';
import { paths } from './paths.ts';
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

/**
 * Goes on with everything that was being done when the server stopped, so
 * nobody has to open a project for that.
 */
export async function resumeWork(): Promise<void> {
  for (const projectId of await listDirectory(paths.projects())) {
    try {
      await resumeAssets(projectId);
      await listEdits(projectId);
    } catch (error) {
      // A stray folder or an unreadable project must not hold up the others.
      console.warn(`Could not go on with the work on ${projectId}:`, error);
    }
  }
}

import { resumeAssets } from './assets.ts';
import { listEdits } from './edits.ts';
import { listDirectory } from './files.ts';
import { paths } from './paths.ts';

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

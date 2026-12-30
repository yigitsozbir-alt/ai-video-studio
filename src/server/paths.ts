import path from 'node:path';
import { idSchema } from '../core/document.ts';
import { config } from './config.ts';
import { HttpError } from './errors.ts';

/**
 * Everything on disk, by project:
 *
 *   data/projects/<project>/project.json
 *   data/projects/<project>/media/<asset>/asset.json, original, preview.mp4, ...
 *                                         analysis.json, listening.json
 *   data/projects/<project>/exports/<job>/job.json, video.mp4
 *   data/uploads/<upload>/upload.json, data
 *   data/google/<session>.json   encrypted tokens of a connected account
 *   data/models/<model>/         speech models, see src/analysis/models.ts
 *
 * Ids from requests are checked here, so no path can leave the data folder.
 */
function checked(id: string): string {
  if (!idSchema.safeParse(id).success) throw new HttpError(404, 'not_found', 'Kayıt bulunamadı.');
  return id;
}

export const paths = {
  projects: () => path.join(config.dataDir, 'projects'),
  project: (projectId: string) => path.join(paths.projects(), checked(projectId)),
  projectFile: (projectId: string) => path.join(paths.project(projectId), 'project.json'),
  media: (projectId: string) => path.join(paths.project(projectId), 'media'),
  asset: (projectId: string, assetId: string) => path.join(paths.media(projectId), checked(assetId)),
  exports: (projectId: string) => path.join(paths.project(projectId), 'exports'),
  export: (projectId: string, jobId: string) => path.join(paths.exports(projectId), checked(jobId)),
  uploads: () => path.join(config.dataDir, 'uploads'),
  upload: (uploadId: string) => path.join(paths.uploads(), checked(uploadId)),
  googleAccounts: () => path.join(config.dataDir, 'google'),
  secretKey: () => path.join(config.dataDir, 'secret.key'),
};

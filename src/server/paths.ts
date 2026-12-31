import path from 'node:path';
import { idSchema } from '../core/document.ts';
import { config } from './config.ts';
import { HttpError } from './errors.ts';

/**
 * Everything on disk, by project:
 *
 *   data/projects/<project>/project.json
 *   data/projects/<project>/media/<asset>/asset.json, original
 *                                         analysis.json, listening.json, observation.json, ...
 *                                         prepared-<id>/preview.mp4, audio.m4a, ...
 *   data/projects/<project>/exports/<job>/job.json, video.mp4, parts.json
 *   data/projects/<project>/parts/<name>.mp4   drawn pieces of a video that is not finished
 *   data/projects/<project>/edits/<edit>/edit.json, film.json, sounds/
 *   data/projects/<project>/kept/<id>.json   timelines that made way for another one
 *   data/uploads/<upload>/upload.json, data
 *   data/google/<session>.json   encrypted tokens of a connected account
 *   data/models/<model>/         speech models, see src/analysis/models.ts
 *   data/chat/film.json          the film that is being made in a chat, see src/chat
 *   data/chat/<number>/          a question about it and its answer
 *   data/films/<title>.mp4       the films that were made in a chat
 *   data/server.json             the server that uses this folder
 *   data/trash/                  folders that are just being deleted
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
  parts: (projectId: string) => path.join(paths.project(projectId), 'parts'),
  edits: (projectId: string) => path.join(paths.project(projectId), 'edits'),
  edit: (projectId: string, editId: string) => path.join(paths.edits(projectId), checked(editId)),
  kept: (projectId: string) => path.join(paths.project(projectId), 'kept'),
  keptFile: (projectId: string, id: string) => path.join(paths.kept(projectId), `${checked(id)}.json`),
  uploads: () => path.join(config.dataDir, 'uploads'),
  upload: (uploadId: string) => path.join(paths.uploads(), checked(uploadId)),
  googleAccounts: () => path.join(config.dataDir, 'google'),
  secretKey: () => path.join(config.dataDir, 'secret.key'),
  chat: () => path.join(config.dataDir, 'chat'),
  films: () => path.join(config.dataDir, 'films'),
  claim: () => path.join(config.dataDir, 'server.json'),
  trash: () => path.join(config.dataDir, 'trash'),
};

import { mkdir, rm } from 'node:fs/promises';
import { createDocument, documentDuration, documentSchema, type ProjectDocument } from '../core/document.ts';
import { createId } from '../core/ids.ts';
import { HttpError } from './errors.ts';
import { listDirectory, readJson, writeJson } from './files.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';

export interface StoredProject {
  id: string;
  /** Goes up by one with every save. Used to notice edits from another device. */
  revision: number;
  createdAt: string;
  updatedAt: string;
  document: ProjectDocument;
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  /** Seconds. */
  duration: number;
  aspect: ProjectDocument['settings']['aspect'];
  /** Asset whose first thumbnail represents the project. */
  coverAssetId: string | null;
}

const projectLock = (projectId: string) => `project:${projectId}`;

export async function getProject(projectId: string): Promise<StoredProject> {
  const project = await readJson<StoredProject>(paths.projectFile(projectId));
  if (!project) throw new HttpError(404, 'project_not_found', 'Proje bulunamadı. Silinmiş olabilir.');
  return project;
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const ids = await listDirectory(paths.projects());
  const projects = await Promise.all(
    ids.map(async (id) => {
      try {
        return await getProject(id);
      } catch {
        // A stray folder or an unreadable project must not hide the others.
        return null;
      }
    }),
  );
  return projects
    .filter((project) => project !== null)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(({ id, updatedAt, document }) => ({
      id,
      updatedAt,
      name: document.name,
      duration: documentDuration(document) / document.settings.fps,
      aspect: document.settings.aspect,
      coverAssetId:
        document.tracks
          .toReversed()
          .flatMap((track) => (track.kind === 'video' ? track.clips : []))
          .at(0)?.assetId ?? null,
    }));
}

export async function createProject(name: string, document?: ProjectDocument): Promise<StoredProject> {
  const now = new Date().toISOString();
  const project: StoredProject = {
    id: createId(),
    revision: 1,
    createdAt: now,
    updatedAt: now,
    document: documentSchema.parse(document ?? createDocument(name)),
  };
  await mkdir(paths.media(project.id), { recursive: true });
  await writeJson(paths.projectFile(project.id), project);
  return project;
}

/**
 * Saves only if nobody else saved since `baseRevision`. Otherwise the caller
 * gets the newer version back and decides, so no edit is lost silently.
 */
export async function saveProject(
  projectId: string,
  document: ProjectDocument,
  baseRevision: number,
): Promise<StoredProject> {
  return withLock(projectLock(projectId), async () => {
    const current = await getProject(projectId);
    if (current.revision !== baseRevision) {
      throw new HttpError(409, 'project_conflict', 'Proje başka bir yerde değiştirilmiş.', { project: current });
    }
    const next: StoredProject = {
      ...current,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      document,
    };
    await writeJson(paths.projectFile(projectId), next);
    return next;
  });
}

export async function deleteProject(projectId: string): Promise<void> {
  await withLock(projectLock(projectId), async () => {
    await getProject(projectId);
    await rm(paths.project(projectId), { recursive: true, force: true });
  });
}

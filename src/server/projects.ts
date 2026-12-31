import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { assetOf, createDocument, documentDuration, documentSchema, type ProjectDocument } from '../core/document.ts';
import { createId } from '../core/ids.ts';
import type { ProjectSummary, StoredProject, TimelineSave } from '../core/project.ts';
import { HttpError } from './errors.ts';
import { listDirectory, readJson, writeJson } from './files.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';
import { removeFolder } from './trash.ts';

const projectLock = (projectId: string) => `project:${projectId}`;

/** The same for timelines that look and sound the same, whatever their projects are called. */
export function fingerprintOf(document: ProjectDocument): string {
  return createHash('sha256').update(JSON.stringify({ ...documentSchema.parse(document), name: '' })).digest('hex');
}

export async function getProject(projectId: string): Promise<StoredProject> {
  const project = await readJson<StoredProject>(paths.projectFile(projectId));
  if (!project) throw new HttpError(404, 'project_not_found', 'Proje bulunamadı. Silinmiş olabilir.');
  // Fills in what older versions did not know yet.
  return { ...project, document: documentSchema.parse(project.document) };
}

/** `picture` is the file that is seen first in its film. Whether the AI is working on it is not known here. */
export async function listProjects(): Promise<Array<Omit<ProjectSummary, 'isEditing' | 'coverUrl'> & { picture: string | null }>> {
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
      picture: firstPicture(document),
    }));
}

/** The first picture of the main track, or of an overlay when that one is empty. */
function firstPicture(document: ProjectDocument): string | null {
  const clips = document.tracks.toReversed().flatMap((track) => (track.kind === 'video' ? track.clips : []));
  return clips.map(assetOf).find((id) => id !== null) ?? null;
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
 * Saves only if nobody else saved since the timeline was made. Otherwise the
 * caller gets the newer version back and decides, so no edit is lost silently.
 */
export async function saveProject(
  projectId: string,
  { document, baseRevision, saveId, after }: TimelineSave,
): Promise<StoredProject> {
  return withLock(projectLock(projectId), async () => {
    const current = await getProject(projectId);
    // It arrived before, only the answer got lost.
    if (current.saveId === saveId) return current;
    const isFromSamePage = typeof current.saveId === 'string' && after.includes(current.saveId);
    if (current.revision !== baseRevision && !isFromSamePage) {
      throw new HttpError(409, 'project_conflict', 'Proje başka bir yerde değiştirilmiş.', { project: current });
    }
    const next: StoredProject = {
      ...current,
      ...{ revision: current.revision + 1, saveId, updatedAt: new Date().toISOString(), document },
    };
    await writeJson(paths.projectFile(projectId), next);
    return next;
  });
}

/**
 * Puts another timeline in the place of the one that is there, whoever saved it
 * last. `change` runs while nobody else can save.
 */
export async function replaceDocument(
  projectId: string,
  change: (current: StoredProject) => Promise<{ document: ProjectDocument; editId: string | null }>,
): Promise<StoredProject> {
  return withLock(projectLock(projectId), async () => {
    const current = await getProject(projectId);
    const { document, editId } = await change(current);
    const next: StoredProject = {
      ...current,
      ...{ revision: current.revision + 1, saveId: null, updatedAt: new Date().toISOString() },
      ...{ editId, document: documentSchema.parse(document) },
    };
    await writeJson(paths.projectFile(projectId), next);
    return next;
  });
}

/** Apart from the timeline, so that it cannot get in the way of somebody who is working on it. */
export function renameProject(projectId: string, name: string): Promise<StoredProject> {
  return replaceDocument(projectId, async ({ document, editId = null }) => ({ document: { ...document, name }, editId }));
}

/** All work on the project has to be stopped before. */
export async function deleteProject(projectId: string): Promise<void> {
  await withLock(projectLock(projectId), () => removeFolder(paths.project(projectId)));
}

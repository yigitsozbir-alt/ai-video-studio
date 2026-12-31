import { documentSchema } from '@/core/document';
import type { StoredProject, TimelineSave } from '@/core/project';
import { api, ApiError } from './api';

/**
 * Timelines that did not reach the server, because the connection or the page
 * was gone too early. They wait in the browser until the project is opened again.
 */

interface Copy {
  /** The page that wrote it. */
  session: string;
  /** Milliseconds since 1970. */
  at: number;
  save: TimelineSave;
  /** Somebody else has saved since. Only the editor can ask what to do. */
  isRefused: boolean;
}

const prefixOf = (projectId: string) => `unsaved:${projectId}:`;
/** For browsers that store nothing. */
const memory = new Map<string, Copy>();

function write(key: string, copy: Copy | null): void {
  memory.delete(key);
  try {
    if (copy) localStorage.setItem(key, JSON.stringify(copy));
    else localStorage.removeItem(key);
  } catch {
    // Storage may be full or not allowed. This tab still knows it.
    if (copy) memory.set(key, copy);
  }
}

function read(key: string): Copy | null {
  try {
    return memory.get(key) ?? (JSON.parse(localStorage.getItem(key) ?? 'null') as Copy | null);
  } catch {
    return null;
  }
}

/** Newest first. */
function copiesOf(projectId: string): Copy[] {
  let keys = [...memory.keys()];
  try {
    keys = [...keys, ...Object.keys(localStorage)];
  } catch {
    // Not allowed, so there is nothing in it.
  }
  const own = [...new Set(keys)].filter((key) => key.startsWith(prefixOf(projectId)));
  return own.flatMap((key) => read(key) ?? []).toSorted((a, b) => b.at - a.at);
}

/** Remembers what the server does not have, or forgets it. A page has one copy of each project. */
export function keepUnsaved(projectId: string, session: string, save: TimelineSave | null): void {
  write(prefixOf(projectId) + session, save && { session, at: Date.now(), save, isRefused: false });
}

/** What an earlier page could not save, and the server still does not have. */
export function readUnsaved(project: StoredProject): Pick<Copy, 'session' | 'save'> | null {
  for (const { session, save } of copiesOf(project.id)) {
    const document = documentSchema.safeParse(save.document).data;
    if (document && save.saveId !== project.saveId) return { session, save: { ...save, document } };
    keepUnsaved(project.id, session, null);
  }
  return null;
}

/** For a project that is deleted. */
export function forgetUnsaved(projectId: string): void {
  for (const { session } of copiesOf(projectId)) keepUnsaved(projectId, session, null);
}

/** Sends what earlier pages could not. */
export async function sendUnsaved(projectId: string): Promise<void> {
  for (const copy of copiesOf(projectId).toReversed()) {
    if (copy.isRefused) continue;
    let isConflict = false;
    try {
      await api.saveProject(projectId, copy.save);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      if (code === 'project_not_found') return forgetUnsaved(projectId);
      if (code !== 'project_conflict') throw error;
      isConflict = true;
    }
    // The page that wrote it may still be there and know something newer.
    const key = prefixOf(projectId) + copy.session;
    if (read(key)?.save.saveId === copy.save.saveId) write(key, isConflict ? { ...copy, isRefused: true } : null);
  }
}

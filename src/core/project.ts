import type { ProjectDocument } from './document.ts';

/** Name of a project until its film or its owner gives it a better one. */
export const UNNAMED = 'Yeni video';

/** A project as it is stored and sent to the browser. */
export interface StoredProject {
  id: string;
  /** Goes up by one with every save. Used to notice edits from another device. */
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** The edit of the AI that the timeline comes from, also after somebody changed it by hand. */
  editId?: string | null;
  document: ProjectDocument;
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  /** Seconds. */
  duration: number;
  aspect: ProjectDocument['settings']['aspect'];
  /** First thumbnail of the project, if there is one. */
  coverUrl: string | null;
  /** True while the AI is working on it. */
  isEditing: boolean;
}

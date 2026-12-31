import type { ProjectDocument } from './document.ts';

/** Name of a project until its film or its owner gives it a better one. */
export const UNNAMED = 'Yeni video';

/** A project as it is stored and sent to the browser. */
export interface StoredProject {
  id: string;
  /** Goes up by one with every save. Used to notice edits from another device. */
  revision: number;
  /** The save that the timeline came with. Null when it did not come from a browser. */
  saveId?: string | null;
  createdAt: string;
  updatedAt: string;
  /** The edit of the AI that the timeline comes from, also after somebody changed it by hand. */
  editId?: string | null;
  document: ProjectDocument;
}

/** As many saves can be named in `after`. */
export const MOST_UNANSWERED = 50;

/** A timeline on its way to the server. */
export interface TimelineSave {
  document: ProjectDocument;
  /** The revision that it was made from. */
  baseRevision: number;
  /** Names this save, so that it counts once, however often it is sent. */
  saveId: string;
  /** Earlier saves of the same page that were never answered. One of them may have arrived. */
  after: string[];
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

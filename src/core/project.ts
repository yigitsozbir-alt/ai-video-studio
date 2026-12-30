import type { ProjectDocument } from './document.ts';

/** A project as it is stored and sent to the browser. */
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
  /** First thumbnail of the project, if there is one. */
  coverUrl: string | null;
}

import { ApiError } from '@/client/api';
import type { ProjectDocument } from '@/core/document';
import { isSameJson } from '@/core/equal';
import type { StoredProject } from '@/core/project';

/**
 * Keeps the server's copy of the document up to date.
 *
 * Every save names the revision it is based on. The server refuses a save based
 * on an older revision, which leaves three cases:
 *
 *  - It holds something this tab sent before, only the answer got lost. Carry on.
 *  - Somebody else saved. Stop and let the user choose, nothing is overwritten.
 *  - The project is gone. Stop.
 */

export type SaveStatus =
  | { type: 'saved' }
  /** Changes are waiting to be sent, or on their way. */
  | { type: 'saving' }
  /** The last attempt failed. It is repeated automatically. */
  | { type: 'retrying'; message: string }
  | { type: 'conflict'; theirs: StoredProject }
  | { type: 'deleted' };

interface AutosaveOptions {
  project: Pick<StoredProject, 'document' | 'revision'>;
  save: (document: ProjectDocument, baseRevision: number, keepalive: boolean) => Promise<{ revision: number }>;
  /** Reads the current version from the server. */
  load: () => Promise<StoredProject>;
  onStatus: (status: SaveStatus) => void;
  /** A newer version arrived and there was nothing unsaved here. */
  onNewer: (project: StoredProject) => void;
  /** Milliseconds without edits before saving. */
  delay?: number;
}

const FIRST_RETRY = 1000;
const LONGEST_RETRY = 30_000;

export class Autosave {
  readonly #options: AutosaveOptions;
  readonly #delay: number;
  #revision: number;
  #saved: ProjectDocument;
  #latest: ProjectDocument;
  /** What was sent last, to recognise it when only the answer got lost. */
  #sent: ProjectDocument | null = null;
  #running: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #failures = 0;
  #stopped = false;

  constructor(options: AutosaveOptions) {
    this.#options = options;
    this.#delay = options.delay ?? 800;
    this.#revision = options.project.revision;
    this.#saved = options.project.document;
    this.#latest = options.project.document;
  }

  get hasUnsavedChanges(): boolean {
    return this.#latest !== this.#saved;
  }

  /** Call with every new version of the document. */
  change(document: ProjectDocument): void {
    this.#latest = document;
    if (this.#stopped || this.#running) return;
    if (!this.hasUnsavedChanges) {
      clearTimeout(this.#timer);
      this.#options.onStatus({ type: 'saved' });
      return;
    }
    if (this.#failures === 0) this.#options.onStatus({ type: 'saving' });
    this.#schedule(this.#failures === 0 ? this.#delay : this.#retryDelay());
  }

  /** Saves now instead of waiting for a pause. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    if (this.#stopped) return Promise.resolve();
    this.#running ??= this.#run().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  /**
   * For when the page is being hidden or closed: the browser finishes this
   * request even if the page is gone. An answer may never arrive.
   */
  flushOnExit(): void {
    if (this.#stopped || !this.hasUnsavedChanges || isSameJson(this.#latest, this.#sent)) return;
    clearTimeout(this.#timer);
    // A save that is on its way will have raised the revision by one.
    const base = this.#running ? this.#revision + 1 : this.#revision;
    this.#sent = this.#latest;
    this.#options.save(this.#latest, base, true).then(
      () => this.check(),
      () => this.check(),
    );
  }

  /** Looks for changes made elsewhere, for example when the user returns to this tab. */
  async check(): Promise<void> {
    if (this.#stopped || this.#running) return;
    let theirs: StoredProject;
    try {
      theirs = await this.#options.load();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) this.#stop({ type: 'deleted' });
      else if (this.hasUnsavedChanges) this.#schedule(0);
      return;
    }
    if (this.#stopped || this.#running || theirs.revision === this.#revision) {
      if (this.hasUnsavedChanges && !this.#running) this.#schedule(0);
      return;
    }
    this.#receive(theirs);
    if (this.hasUnsavedChanges && !this.#stopped) this.#schedule(0);
  }

  /** Continues from another version, after the user chose it. */
  adopt(project: Pick<StoredProject, 'document' | 'revision'>): void {
    this.#revision = project.revision;
    this.#saved = project.document;
    this.#latest = project.document;
    this.#sent = null;
    this.#failures = 0;
    this.#stopped = false;
    this.#options.onStatus({ type: 'saved' });
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#stopped = true;
  }

  async #run(): Promise<void> {
    while (this.hasUnsavedChanges && !this.#stopped) {
      const document = this.#latest;
      this.#options.onStatus({ type: 'saving' });
      this.#sent = document;
      try {
        const { revision } = await this.#options.save(document, this.#revision, false);
        this.#revision = revision;
        this.#saved = document;
        this.#failures = 0;
      } catch (error) {
        if (this.#stopped) return;
        if (error instanceof ApiError && error.status === 404) return this.#stop({ type: 'deleted' });
        if (error instanceof ApiError && error.code === 'project_conflict') {
          this.#receive(error.details.project as StoredProject);
          continue;
        }
        this.#failures += 1;
        this.#options.onStatus({
          type: 'retrying',
          message: error instanceof ApiError ? error.message : 'Kaydedilemedi.',
        });
        this.#schedule(this.#retryDelay());
        return;
      }
    }
    if (!this.#stopped) this.#options.onStatus({ type: 'saved' });
  }

  /** Decides what a different version on the server means. */
  #receive(theirs: StoredProject): void {
    if (this.#sent && isSameJson(theirs.document, this.#sent)) {
      this.#revision = theirs.revision;
      this.#saved = this.#sent;
      if (!this.hasUnsavedChanges) this.#options.onStatus({ type: 'saved' });
    } else if (this.hasUnsavedChanges) {
      this.#stop({ type: 'conflict', theirs });
    } else {
      this.adopt(theirs);
      this.#options.onNewer(theirs);
    }
  }

  #stop(status: SaveStatus): void {
    clearTimeout(this.#timer);
    this.#stopped = true;
    this.#options.onStatus(status);
  }

  #retryDelay(): number {
    return Math.min(LONGEST_RETRY, FIRST_RETRY * 2 ** (this.#failures - 1));
  }

  #schedule(delay: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), delay);
  }
}

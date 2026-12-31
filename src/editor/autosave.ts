import { ApiError, outlivesPage } from '@/client/api';
import type { ProjectDocument } from '@/core/document';
import { isSameJson } from '@/core/equal';
import { createId } from '@/core/ids';
import { MOST_UNANSWERED, type StoredProject, type TimelineSave } from '@/core/project';

/**
 * Keeps the server's copy of the document up to date.
 *
 * Every save names the revision it was made from, and the saves of this page
 * that were never answered. The server refuses it if anybody else saved in the
 * meantime, so nothing is overwritten. What this page cannot bring to the
 * server stays in the browser, until the project is opened there again.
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
  project: StoredProject;
  /** What an earlier page could not save. */
  unsaved?: TimelineSave | null;
  save: (save: TimelineSave, keepalive: boolean) => Promise<{ revision: number }>;
  /** Reads the current version from the server. */
  load: () => Promise<StoredProject>;
  /** Remembers in the browser what the server does not have, or forgets it. */
  keep: (save: TimelineSave | null) => void;
  onStatus: (status: SaveStatus) => void;
  /** A newer version arrived and there was nothing unsaved here. */
  onNewer: (project: StoredProject) => void;
  /** The project got another name elsewhere. */
  onRenamed: (name: string) => void;
  /** Milliseconds without edits before saving. */
  delay?: number;
}

interface Sent {
  id: string;
  /** Null when an earlier page sent it. */
  document: ProjectDocument | null;
}

const FIRST_RETRY = 1000;
const LONGEST_RETRY = 30_000;

const withoutName = (document: ProjectDocument) => ({ ...document, name: '' });
const isGone = (error: unknown) => error instanceof ApiError && error.code === 'project_not_found';

export class Autosave {
  readonly #options: AutosaveOptions;
  readonly #delay: number;
  #revision: number;
  /** The document of that revision. Null when only an earlier page knew it. */
  #saved: ProjectDocument | null;
  #latest: ProjectDocument;
  /** Saves without an answer, oldest first. The server may hold any of them. */
  #sent: Sent[] = [];
  #running: Promise<void> | null = null;
  /** Saves on their way, and whether they arrive when the page is closed. */
  readonly #underway = new Map<string, boolean>();
  #isKept = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #failures = 0;
  #stopped = false;

  constructor(options: AutosaveOptions) {
    const { project, unsaved } = options;
    this.#options = options;
    this.#delay = options.delay ?? 800;
    this.#revision = project.revision;
    this.#saved = project.document;
    this.#latest = project.document;
    if (!unsaved) return;
    this.#isKept = true;
    // The server decides whether it still fits to what was saved since.
    if (unsaved.baseRevision !== project.revision) this.#saved = null;
    this.#revision = unsaved.baseRevision;
    this.#latest = unsaved.document;
    this.#sent = [...unsaved.after.map((id) => ({ id, document: null })), { id: unsaved.saveId, document: unsaved.document }];
  }

  /** Also true when it is not clear what the server holds. */
  get hasUnsavedChanges(): boolean {
    return this.#latest !== this.#saved || this.#sent.length > 0;
  }

  /** Whether changes would not reach the server if the page was closed now. */
  get isAtRisk(): boolean {
    return this.hasUnsavedChanges && (this.#stopped || this.#failures > 0 || !outlivesPage(this.#next()));
  }

  /** Call with every new version of the document. */
  change(document: ProjectDocument): void {
    this.#latest = this.#saved && isSameJson(document, this.#saved) ? this.#saved : document;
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

  /** For when the page is being hidden or closed. Nobody may be there to see the answer. */
  leave(): void {
    if (!this.hasUnsavedChanges) return;
    const save = this.#next();
    this.#keep(save);
    const isSafe = this.#underway.get(save.saveId);
    if (this.#stopped || isSafe || (isSafe === false && !outlivesPage(save))) return;
    clearTimeout(this.#timer);
    void this.#send(save, true);
  }

  /** Looks for changes made elsewhere, for example when the user returns to this tab. */
  async check(): Promise<void> {
    if (this.#stopped || this.#running) return;
    const revision = this.#revision;
    let theirs: StoredProject;
    try {
      theirs = await this.#options.load();
    } catch (error) {
      if (isGone(error)) this.#stop({ type: 'deleted' });
      else if (this.hasUnsavedChanges && !this.#stopped) this.#schedule(0);
      return;
    }
    // What was saved since the question is newer than the answer.
    if (this.#stopped || this.#running || this.#revision !== revision) return;
    this.#receive(theirs);
    if (this.hasUnsavedChanges && !this.#stopped) this.#schedule(0);
  }

  /** Continues from another version, after the user chose it. */
  adopt({ revision, document }: StoredProject): void {
    this.#revision = revision;
    this.#saved = document;
    this.#latest = document;
    this.#sent = [];
    this.#failures = 0;
    this.#stopped = false;
    this.#keep(null);
    this.#options.onStatus({ type: 'saved' });
  }

  /** Gives up what is unsaved, because it is safe somewhere else. */
  abandon(): void {
    this.dispose();
    this.#saved = this.#latest;
    this.#sent = [];
    this.#keep(null);
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#stopped = true;
  }

  async #run(): Promise<void> {
    while (this.hasUnsavedChanges && !this.#stopped) {
      this.#options.onStatus({ type: 'saving' });
      if (!(await this.#send(this.#next(), false))) return;
    }
  }

  /** The save that brings the server up to date. One that is repeated keeps its id. */
  #next(): TimelineSave {
    let last = this.#sent.at(-1);
    if (last?.document !== this.#latest) {
      last = { id: createId(), document: this.#latest };
      this.#sent.push(last);
    }
    const after = this.#sent.slice(0, -1).map(({ id }) => id);
    return { document: this.#latest, baseRevision: this.#revision, saveId: last!.id, after: after.slice(-MOST_UNANSWERED) };
  }

  /** True when the server answered, so that it is clear what it holds. */
  async #send(save: TimelineSave, isLeaving: boolean): Promise<boolean> {
    this.#underway.set(save.saveId, isLeaving && outlivesPage(save));
    try {
      const { revision } = await this.#options.save(save, isLeaving);
      this.#confirm(this.#sent.findIndex(({ id }) => id === save.saveId) + 1, revision, save.document);
      return true;
    } catch (error) {
      if (this.#stopped) return false;
      if (isGone(error)) {
        this.#stop({ type: 'deleted' });
        return false;
      }
      if (error instanceof ApiError && error.code === 'project_conflict') {
        // This one did not arrive, so whatever the server holds is something else.
        this.#sent = this.#sent.filter(({ id }) => id !== save.saveId);
        this.#receive(error.details.project as StoredProject);
        return true;
      }
      this.#failures += 1;
      this.#keep(this.#next());
      this.#options.onStatus({ type: 'retrying', message: error instanceof ApiError ? error.message : 'Kaydedilemedi.' });
      this.#schedule(this.#retryDelay());
      return false;
    } finally {
      this.#underway.delete(save.saveId);
    }
  }

  /** The server holds the first `count` saves of those without an answer. */
  #confirm(count: number, revision: number, document: ProjectDocument): void {
    // The answer to a newer save was faster.
    if (revision < this.#revision && count === 0) return;
    this.#sent = this.#sent.slice(count);
    this.#revision = revision;
    this.#saved = isSameJson(document, this.#latest) ? this.#latest : document;
    this.#failures = 0;
    this.#keep(null);
    if (!this.hasUnsavedChanges && !this.#stopped) this.#options.onStatus({ type: 'saved' });
  }

  /** Decides what a version means that the server holds. */
  #receive(theirs: StoredProject): void {
    const known: Sent[] = [{ id: '', document: this.#saved }, ...this.#sent];
    const held = known.findLastIndex(
      ({ id, document }) =>
        id === theirs.saveId || (document !== null && isSameJson(withoutName(document), withoutName(theirs.document))),
    );
    if (held !== -1) {
      // It comes from here, only the answer got lost. Somebody may have changed the name since.
      const before = known[held]!.document?.name ?? theirs.document.name;
      const isRenamedHere = this.#latest.name !== before;
      this.#confirm(held, theirs.revision, theirs.document);
      if (theirs.document.name !== before && !isRenamedHere) this.#options.onRenamed(theirs.document.name);
    } else if (this.hasUnsavedChanges || theirs.revision < this.#revision) {
      this.#stop({ type: 'conflict', theirs });
    } else {
      this.adopt(theirs);
      this.#options.onNewer(theirs);
    }
  }

  #stop(status: SaveStatus): void {
    if (status.type === 'deleted') this.abandon();
    else this.#keep(this.#next());
    this.dispose();
    this.#options.onStatus(status);
  }

  #keep(save: TimelineSave | null): void {
    if (save === null && !this.#isKept) return;
    this.#isKept = save !== null;
    this.#options.keep(save);
  }

  #retryDelay(): number {
    return Math.min(LONGEST_RETRY, FIRST_RETRY * 2 ** (this.#failures - 1));
  }

  #schedule(delay: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), delay);
  }
}

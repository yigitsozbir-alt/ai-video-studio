import { createStore, type StoreApi } from 'zustand/vanilla';
import { api, ApiError, detailOf, messageOf } from '@/client/api';
import { keepDraft, readDraft } from '@/client/drafts';
import { Library, libraryOf } from '@/client/library';
import { sendUnsaved } from '@/client/unsaved';
import type { Asset } from '@/core/asset';
import { stampOf, type Brief, type EditError, type EditJob, type EditList } from '@/core/edit';
import { isRunning } from '@/core/export';
import { HOST } from '@/core/host';
import { createId } from '@/core/ids';
import { UNNAMED } from '@/core/project';
import { removeAssetClips, usesAsset } from '@/core/timeline';

export interface ProductionState extends EditList {
  /** What is being asked for. */
  wish: Brief;
  /** The wish is sent as soon as the browser has sent all files. */
  waiting: { isChange: boolean } | null;
  /** True while the server is asked to do something. */
  isBusy: boolean;
  /** Why the last thing that somebody asked for did not work. */
  failure: EditError | null;
  /** Why the server cannot make films at the moment. */
  problem: EditError | null;
  isGone: boolean;
}

/** What the server knows about a project when the page is opened. */
export interface ProductionRecord {
  projectId: string;
  assets: Asset[];
  list: EditList;
}

export const NO_WISH: Brief = { request: '', aspect: null, seconds: null, captions: null, music: null };
const NOTHING: EditList = {
  ...{ name: UNNAMED, edits: [], kept: [] },
  current: { editId: null, isByHand: false, isEmpty: true, seconds: 0, shots: [], video: null },
};

/** Milliseconds between two questions. While nothing is being done, only a page that is looked at asks: another device may have started something. */
const POLL = { visible: 1000, hidden: 5000, offline: 3000, idle: 20_000 };

export const isOpen = ({ status }: Pick<EditJob, 'status'>): boolean => status === 'queued' || status === 'working';

/** A project on its way from footage to a film: what is there, what is asked for, and how far the AI is. */
export class Production {
  readonly projectId: string;
  readonly library: Library;
  readonly store: StoreApi<ProductionState>;
  #users = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts the questions, to recognise outdated answers. */
  #asked = 0;

  constructor(library: Library, list: EditList = NOTHING) {
    this.projectId = library.projectId;
    this.library = library;
    this.store = createStore<ProductionState>(() => ({
      ...list,
      ...{ wish: NO_WISH, waiting: null, isBusy: false, failure: null, problem: null, isGone: false },
    }));
    library.store.subscribe(() => {
      const { waiting } = this.store.getState();
      if (!waiting || library.isUploading) return;
      this.store.setState({ waiting: null });
      void this.#send(waiting.isChange);
    });
  }

  /** Follows the work while a page shows it. Returns the function that ends it. */
  open(): () => void {
    this.#users += 1;
    const close = this.library.open();
    const onShow = () => document.visibilityState === 'visible' && void this.refresh();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('online', onShow);
    this.store.setState(({ wish }) => (wish.request === '' ? { wish: readDraft(this.projectId) ?? wish } : {}));
    void this.refresh();
    void this.#check();
    return () => {
      this.#users -= 1;
      close();
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('online', onShow);
      if (this.#users === 0) clearTimeout(this.#timer);
    };
  }

  /** How many more files a film of this project can have. */
  get room(): number {
    const { assets, uploads } = this.library.store.getState();
    return Math.max(0, HOST.mostFootage - uploads.length - assets.filter(({ made }) => made === null).length);
  }

  /** Adds as many of the files as there is room for. Returns whether that was all of them. */
  add(files: File[]): boolean {
    const { room } = this;
    this.library.add(files.slice(0, room));
    if (files.length <= room) return true;
    const outcome = room > 0 ? `Seçtiğiniz ${files.length} dosyadan ilk ${room} tanesi eklendi.` : 'Yenisini eklemek için önce birini silin.';
    this.store.setState({ failure: { message: `Bir filmde en fazla ${HOST.mostFootage} dosya kullanılabilir. ${outcome}`, detail: null } });
    return false;
  }

  /* ---------------------------------------------------------------- */
  /* Asking for a film                                                 */
  /* ---------------------------------------------------------------- */

  write(change: Partial<Brief>): void {
    const wish = { ...this.store.getState().wish, ...change };
    this.store.setState({ wish, failure: null });
    keepDraft(this.projectId, wish);
  }

  /** With `isChange` the film on the timeline is changed. Otherwise a new one is made. */
  async start(isChange: boolean): Promise<void> {
    this.store.setState({ failure: null });
    if (this.library.isUploading) this.store.setState({ waiting: { isChange } });
    else await this.#send(isChange);
  }

  stopWaiting(): void {
    this.store.setState({ waiting: null });
  }

  #send(isChange: boolean): Promise<void> {
    return this.#act(async () => {
      const { wish } = this.store.getState();
      const edit = await api.startEdit(this.projectId, { ...wish, isChange });
      // Somebody may have gone on writing in the meantime.
      if (this.store.getState().wish === wish) this.write(NO_WISH);
      this.store.setState(({ edits }) => ({ edits: [edit, ...edits] }));
    });
  }

  retry(editId: string): Promise<void> {
    return this.#act(async () => {
      const next = await api.retryEdit(this.projectId, editId);
      this.store.setState(({ edits }) => ({ edits: edits.map((edit) => (edit.id === editId ? next : edit)) }));
    });
  }

  /** Stops an edit, or deletes a finished one. What was asked for comes back, so it can be asked for differently. */
  remove(edit: EditJob): Promise<void> {
    return this.#act(async () => {
      await api.deleteEdit(this.projectId, edit.id);
      if (edit.status !== 'done' && this.store.getState().wish.request === '') this.write(edit.brief);
      this.store.setState(({ edits }) => ({ edits: edits.filter(({ id }) => id !== edit.id) }));
    });
  }

  restore(version: { edit: string } | { kept: string }): Promise<void> {
    return this.#act(async () => {
      await api.restoreTimeline(this.projectId, version);
    });
  }

  /** Makes a video of the timeline as it is now, with what was changed by hand. */
  render(): Promise<void> {
    return this.#act(async () => {
      const { document } = (await api.openProject(this.projectId)).project;
      await api.startExport(this.projectId, { document, resolution: 1080, quality: 'standard' });
    });
  }

  async rename(name: string): Promise<void> {
    const before = this.store.getState().name;
    this.store.setState({ name });
    await this.#act(async () => {
      try {
        await api.renameProject(this.projectId, name);
      } catch (error) {
        this.store.setState({ name: before });
        throw error;
      }
    });
  }

  /** Deletes a file, and the scenes on the timeline that show it. */
  removeAsset(assetId: string): Promise<void> {
    return this.#act(async () => {
      const { project } = await api.openProject(this.projectId);
      if (usesAsset(project.document, assetId)) {
        const document = removeAssetClips(project.document, assetId);
        await api.saveProject(this.projectId, { document, baseRevision: project.revision, saveId: createId(), after: [] });
      }
      await this.library.remove(assetId);
    });
  }

  retryAsset(assetId: string): Promise<void> {
    return this.#act(() => this.library.retry(assetId));
  }

  turnAsset(asset: Asset): Promise<void> {
    return this.#act(() => this.library.turn(asset));
  }

  async #act(action: () => Promise<void>): Promise<void> {
    this.store.setState({ isBusy: true, failure: null });
    try {
      await action();
    } catch (error) {
      this.store.setState({ failure: { message: messageOf(error), detail: detailOf(error) } });
    }
    await this.refresh();
    this.store.setState({ isBusy: false });
  }

  /* ---------------------------------------------------------------- */
  /* Following                                                         */
  /* ---------------------------------------------------------------- */

  async refresh(): Promise<void> {
    await this.#ask(async () => {
      // The page before may not have been able to save the timeline. If this one cannot either, the question fails as well.
      await sendUnsaved(this.projectId).catch(() => {});
      return api.listEdits(this.projectId);
    });
  }

  /** Sets what an answer changes, and asks again later. */
  async #ask(question: () => Promise<Partial<ProductionState> | null>): Promise<void> {
    clearTimeout(this.#timer);
    this.#asked += 1;
    const number = this.#asked;
    let delay: number | null = null;
    try {
      const answer = await question();
      if (number !== this.#asked) return;
      if (answer === null) return await this.refresh();
      this.store.setState(answer);
      const isVisible = document.visibilityState === 'visible';
      if (this.#isWorking) delay = isVisible ? POLL.visible : POLL.hidden;
      else if (isVisible) delay = POLL.idle;
    } catch (error) {
      if (number !== this.#asked) return;
      if (error instanceof ApiError && error.code === 'project_not_found') return this.store.setState({ isGone: true });
      // The edit may have been deleted in another window.
      if (error instanceof ApiError && error.status === 404) return await this.refresh();
      delay = POLL.offline;
    }
    if (delay !== null && this.#users > 0) this.#timer = setTimeout(() => void this.#ask(() => this.#progress()), delay);
  }

  get #isWorking(): boolean {
    const { edits, current } = this.store.getState();
    return edits.some(isOpen) || (current.video !== null && isRunning(current.video));
  }

  /** How far the work is. Null when there is none any more, because that changes more than its progress. */
  async #progress(): Promise<Partial<ProductionState> | null> {
    const { edits, current } = this.store.getState();
    const edit = edits.find(isOpen);
    if (edit) {
      const update = await api.followEdit(this.projectId, edit.id, stampOf(edit.events));
      const next: EditJob = { ...update, events: update.events ?? edit.events };
      if (isOpen(next)) return { edits: edits.map((other) => (other.id === next.id ? next : other)) };
      // The film may have brought its own music.
      this.library.refresh();
    } else if (current.video) {
      const { id } = current.video;
      const video = (await api.listExports(this.projectId)).find((job) => job.id === id);
      if (video && isRunning(video)) return { current: { ...current, video } };
    }
    return null;
  }

  async #check(): Promise<void> {
    try {
      this.store.setState({ problem: await api.claudeProblem() });
    } catch {
      // Whoever asks for a film will hear about it.
    }
  }
}

const productions = new Map<string, Production>();

/** The production of a project, always the same one in this browser tab. */
export function productionOf(projectId: string, record?: ProductionRecord): Production {
  const known = productions.get(projectId);
  if (known) return known;
  const production = new Production(libraryOf(projectId, record?.assets), record?.list);
  productions.set(projectId, production);
  return production;
}

/** For drawing the page on the server, where nothing may be shared between two people. */
export const strangerOf = ({ projectId, assets, list }: ProductionRecord): Production => new Production(new Library(projectId, assets), list);

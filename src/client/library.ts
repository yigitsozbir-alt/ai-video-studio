import { createStore, type StoreApi } from 'zustand/vanilla';
import { addTurns, isPending, type Asset } from '@/core/asset';
import type { ImportItem, ImportResult } from '@/core/drive';
import { isSameJson } from '@/core/equal';
import { api } from './api';
import { Uploader, type Upload } from './uploads';

export interface LibraryState {
  assets: Asset[];
  uploads: Upload[];
}

interface LibraryListener {
  /** An upload became an asset. The list of assets changes right after this. */
  onArrived?: (uploadId: string, asset: Asset) => void;
  /** Somebody cancelled an upload, or removed it after it had failed. */
  onRemoved?: (uploadId: string) => void;
}

const POLL_MS = 700;
const RETRY_MS = 3000;

/**
 * The files of one project: those on their way to the server and those that it
 * has. A library outlives the page that opened it, so uploads go on while
 * somebody moves between the pages of the app.
 */
export class Library {
  readonly projectId: string;
  readonly store: StoreApi<LibraryState>;
  readonly #uploader: Uploader;
  readonly #listeners = new Set<LibraryListener>();
  #users = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Changes with every local change to the assets, to recognise outdated answers. */
  #version = 0;
  /** Resolves when the last picture that somebody turned is noted by the server. */
  #turned: Promise<unknown> = Promise.resolve();

  constructor(projectId: string, assets: Asset[] = []) {
    this.projectId = projectId;
    this.store = createStore<LibraryState>(() => ({ assets, uploads: [] }));
    this.#uploader = new Uploader({
      projectId,
      onChange: (uploads) => this.#setUploads(uploads),
      onDone: (uploadId, asset) => {
        for (const { onArrived } of this.#listeners) onArrived?.(uploadId, asset);
        this.#change((current) => [...current, asset]);
        this.refresh();
      },
      onRemoved: (uploadId) => {
        for (const { onRemoved } of this.#listeners) onRemoved?.(uploadId);
      },
    });
  }

  /** Follows the files while a page shows them. Returns the function that ends it. */
  open(listener: LibraryListener = {}): () => void {
    this.#users += 1;
    this.#listeners.add(listener);
    const onShow = () => document.visibilityState === 'visible' && this.refresh();
    document.addEventListener('visibilitychange', onShow);
    this.refresh();
    return () => {
      this.#users -= 1;
      this.#listeners.delete(listener);
      document.removeEventListener('visibilitychange', onShow);
      if (this.#users === 0) clearTimeout(this.#timer);
    };
  }

  /** True while the browser is still sending something. */
  get isUploading(): boolean {
    return this.store.getState().uploads.some(({ status }) => status !== 'failed');
  }

  /** Takes in what the server knew when it sent a page. */
  adopt(assets: Asset[]): void {
    this.#change(() => assets);
  }

  /** Starts uploading and returns the ids of the uploads in the same order. */
  add(files: File[]): string[] {
    return files.length === 0 ? [] : this.#uploader.add(files);
  }

  /** The server fetches the files, also after this page is closed. */
  async importFromDrive(items: ImportItem[]): Promise<ImportResult> {
    const result = await api.importFromDrive(this.projectId, items);
    this.#change((current) => [...current, ...result.assets]);
    this.refresh();
    return result;
  }

  retryUpload(uploadId: string): void {
    this.#uploader.retry(uploadId);
  }

  removeUpload(uploadId: string): void {
    this.#uploader.remove(uploadId);
  }

  async retry(assetId: string): Promise<void> {
    this.#replace(await api.retryMedia(this.projectId, assetId));
  }

  /** Turns a picture by a quarter, clockwise. Whoever presses again before the server has answered turns it further. */
  turn({ id }: Asset): Promise<void> {
    const work = this.#turned.then(async () => {
      const asset = this.store.getState().assets.find((other) => other.id === id);
      if (asset) this.#replace(await api.turnMedia(this.projectId, id, addTurns(asset.turn, 1)));
    });
    this.#turned = work.catch(() => {});
    return work;
  }

  #replace(asset: Asset): void {
    this.#change((assets) => assets.map((other) => (other.id === asset.id ? asset : other)));
    this.refresh();
  }

  async remove(assetId: string): Promise<void> {
    await api.deleteMedia(this.projectId, assetId);
    this.#change((assets) => assets.filter(({ id }) => id !== assetId));
  }

  /** Asks the server for the list, and goes on asking until all of the files are ready. */
  refresh(): void {
    clearTimeout(this.#timer);
    if (this.#users === 0) return;
    const version = this.#version;
    const again = (delay: number) => {
      clearTimeout(this.#timer);
      if (this.#users > 0) this.#timer = setTimeout(() => this.refresh(), delay);
    };
    api.listMedia(this.projectId).then(
      (assets) => {
        if (version !== this.#version) return again(0);
        this.#set(assets);
        if (assets.some(isPending)) again(POLL_MS);
      },
      () => {
        if (this.store.getState().assets.some(isPending)) again(RETRY_MS);
      },
    );
  }

  #change(change: (assets: Asset[]) => Asset[]): void {
    this.#version += 1;
    this.#set(change(this.store.getState().assets));
  }

  /** Unchanged entries stay the same objects, so asking again does not redraw anything. */
  #set(incoming: Asset[]): void {
    const { assets } = this.store.getState();
    const known = new Map(assets.map((asset) => [asset.id, asset]));
    const next = incoming.map((asset) => {
      const old = known.get(asset.id);
      return old && isSameJson(old, asset) ? old : asset;
    });
    const isSame = next.length === assets.length && next.every((asset, index) => asset === assets[index]);
    if (!isSame) this.store.setState({ assets: next });
  }

  #setUploads(uploads: Upload[]): void {
    const wasUploading = this.isUploading;
    this.store.setState({ uploads });
    if (this.isUploading === wasUploading) return;
    if (wasUploading) window.removeEventListener('beforeunload', askBeforeLeaving);
    else window.addEventListener('beforeunload', askBeforeLeaving);
  }
}

/** Leaving the app would end the uploads. */
function askBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

const libraries = new Map<string, Library>();

/** The library of a project, always the same one in this browser tab. `assets` came with the page. */
export function libraryOf(projectId: string, assets?: Asset[]): Library {
  const known = libraries.get(projectId);
  if (known) {
    if (assets) known.adopt(assets);
    return known;
  }
  const library = new Library(projectId, assets);
  libraries.set(projectId, library);
  return library;
}

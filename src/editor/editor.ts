import { createStore, type StoreApi } from 'zustand/vanilla';
import { api, messageOf } from '@/client/api';
import { Uploader, type Upload } from '@/client/uploads';
import { isPending, type Asset, type MediaMap } from '@/core/asset';
import { clipEnd, type ProjectDocument } from '@/core/document';
import type { ImportItem, ImportResult } from '@/core/drive';
import { isSameJson } from '@/core/equal';
import type { ExportJob, ExportQuality, ExportResolution } from '@/core/export';
import { commit, createHistory, redo, rewrite, undo, type History } from '@/core/history';
import { createId } from '@/core/ids';
import type { StoredProject } from '@/core/project';
import { clamp } from '@/core/time';
import { addAsset, addAssetAt, locateClip, removeAssetClips, settle, type Target } from '@/core/timeline';
import type { ClipSource } from '@/remotion/props';
import { Autosave, type SaveStatus } from './autosave';
import { Playback } from './playback';

export interface EditorState {
  history: History<ProjectDocument>;
  /** The document during a drag or while a slider moves. Becomes one undo step. */
  draft: ProjectDocument | null;
  assets: Asset[];
  /** Derived from the assets. */
  media: MediaMap;
  sources: Record<string, ClipSource | undefined>;
  uploads: Upload[];
  selectedId: string | null;
  isSnapping: boolean;
  /** Timeline scale, in pixels per second. */
  zoom: number;
  save: SaveStatus;
  /** Newest first. Null until they were loaded once. */
  exports: ExportJob[] | null;
  notice: { id: string; text: string } | null;
}

/** Where a clip goes when nobody pointed at a place, or the place itself. */
type Placement = { at: number } | Target;

interface PendingPlacement {
  uploadId: string;
  assetId: string | null;
  placement: Placement;
}

export const documentOf = (state: EditorState): ProjectDocument => state.draft ?? state.history.present;

const MEDIA_POLL_MS = 700;
const EXPORT_POLL_MS = 1000;
const DEFAULT_ZOOM = 60;
/** At this scale a single frame is easy to hit with the mouse. */
const PIXELS_PER_FRAME_MAX = 24;

function derive(assets: Asset[]): Pick<EditorState, 'assets' | 'media' | 'sources'> {
  return {
    assets,
    media: Object.fromEntries(assets.map((asset) => [asset.id, asset.media ?? undefined])),
    sources: Object.fromEntries(
      assets
        .filter((asset) => asset.status === 'ready' && asset.media)
        .map((asset): [string, ClipSource] => [
          asset.id,
          { picture: asset.pictureUrl, audio: asset.audioUrl, media: asset.media!, speech: asset.speech },
        ]),
    ),
  };
}

/** Everything one open project needs. The interface reads the store and calls the methods. */
export class Editor {
  readonly projectId: string;
  readonly store: StoreApi<EditorState>;
  readonly playback = new Playback();
  /** Visible width of the timeline in pixels, kept up to date by the timeline. */
  timelineWidth = 800;

  readonly #autosave: Autosave;
  readonly #uploader: Uploader;
  readonly #abort = new AbortController();
  #draggedAssetId: string | null = null;
  #placements: PendingPlacement[] = [];
  #exportTimer: ReturnType<typeof setTimeout> | undefined;
  #mediaTimer: ReturnType<typeof setTimeout> | undefined;
  /** Changes with every local change to the asset list, to recognise outdated answers. */
  #mediaVersion = 0;

  constructor(project: StoredProject, assets: Asset[]) {
    this.projectId = project.id;
    this.store = createStore<EditorState>(() => ({
      history: createHistory(project.document),
      draft: null,
      ...derive(assets),
      uploads: [],
      selectedId: null,
      isSnapping: true,
      zoom: DEFAULT_ZOOM,
      save: { type: 'saved' },
      exports: null,
      notice: null,
    }));
    this.#autosave = new Autosave({
      project,
      save: (document, revision, keepalive) => api.saveProject(project.id, document, revision, keepalive),
      load: async () => (await api.openProject(project.id)).project,
      onStatus: (save) => this.store.setState({ save }),
      onNewer: (newer) => this.#replaceDocument(newer.document),
    });
    this.#uploader = new Uploader({
      projectId: project.id,
      onChange: (uploads) => this.store.setState({ uploads }),
      onDone: (uploadId, asset) => {
        const pending = this.#placements.find((entry) => entry.uploadId === uploadId);
        if (pending) pending.assetId = asset.id;
        this.#changeAssets((current) => [...current, asset]);
        this.#watchMedia();
      },
      onRemoved: (uploadId) => {
        this.#placements = this.#placements.filter((entry) => entry.uploadId !== uploadId);
        this.#placeReadyAssets();
      },
    });
    this.store.subscribe((state, previous) => {
      if (state.history.present !== previous.history.present) this.#autosave.change(state.history.present);
      const [fps, before] = [documentOf(state).settings.fps, documentOf(previous).settings.fps];
      if (fps !== before) this.playback.convert(fps / before);
    });
    this.playback.setDuration(0);
  }

  /** Connects to the page. Returns the function that ends the session. */
  start(): () => void {
    const { signal } = this.#abort;
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') {
          this.#autosave.flushOnExit();
        } else {
          void this.#autosave.check();
          this.#watchMedia();
        }
      },
      { signal },
    );
    window.addEventListener('pagehide', () => this.#autosave.flushOnExit(), { signal });
    window.addEventListener('online', () => void this.#autosave.flush(), { signal });
    window.addEventListener(
      'beforeunload',
      (event) => {
        const { uploads, save } = this.store.getState();
        const isUploading = uploads.some((upload) => upload.status !== 'failed');
        if (isUploading || (save.type === 'retrying' && this.#autosave.hasUnsavedChanges)) event.preventDefault();
      },
      { signal },
    );
    this.#watchMedia();
    void this.refreshExports();
    return () => {
      this.#autosave.flushOnExit();
      this.#autosave.dispose();
      this.#uploader.dispose();
      this.#abort.abort();
      clearTimeout(this.#mediaTimer);
      clearTimeout(this.#exportTimer);
    };
  }

  get document(): ProjectDocument {
    return documentOf(this.store.getState());
  }

  get media(): MediaMap {
    return this.store.getState().media;
  }

  /* ---------------------------------------------------------------- */
  /* Editing                                                           */
  /* ---------------------------------------------------------------- */

  /** Applies a change as one undo step. */
  edit(change: (document: ProjectDocument) => ProjectDocument): void {
    this.store.setState(({ history, selectedId }) => {
      const next = commit(history, change(history.present));
      return { history: next, draft: null, selectedId: existing(next.present, selectedId) };
    });
  }

  /** Shows a change without committing it. Always relative to the last committed document. */
  preview(change: (document: ProjectDocument) => ProjectDocument): void {
    this.store.setState(({ history }) => {
      const draft = change(history.present);
      return { draft: draft === history.present ? null : draft };
    });
  }

  /** Turns what `preview` shows into one undo step. */
  commitPreview(): void {
    const { draft } = this.store.getState();
    if (draft) this.edit(() => settle(draft));
  }

  cancelPreview(): void {
    this.store.setState({ draft: null });
  }

  undo(): void {
    this.#travel(undo);
  }

  redo(): void {
    this.#travel(redo);
  }

  select(clipId: string | null): void {
    if (this.store.getState().selectedId !== clipId) this.store.setState({ selectedId: clipId });
  }

  /** The name is not part of the undo history, or undo would bring back an old one. */
  rename(name: string): void {
    const cleaned = name.trim().slice(0, 120);
    if (cleaned === '' || cleaned === this.document.name) return;
    this.store.setState(({ history }) => ({
      history: rewrite(history, (document) => ({ ...document, name: cleaned })),
      draft: null,
    }));
  }

  #travel(step: (history: History<ProjectDocument>) => History<ProjectDocument>): void {
    this.store.setState(({ history, selectedId }) => {
      const next = step(history);
      return { history: next, draft: null, selectedId: existing(next.present, selectedId) };
    });
  }

  #replaceDocument(document: ProjectDocument): void {
    this.store.setState({ history: createHistory(document), draft: null, selectedId: null });
    this.#watchMedia();
  }

  /* ---------------------------------------------------------------- */
  /* Timeline scale                                                    */
  /* ---------------------------------------------------------------- */

  /** Smallest and largest scale that make sense for the current length. */
  zoomRange(): { min: number; max: number } {
    const { fps } = this.document.settings;
    const seconds = Math.max(1, this.playback.duration / fps);
    return { min: Math.min(8, (this.timelineWidth * 0.5) / seconds), max: PIXELS_PER_FRAME_MAX * fps };
  }

  setZoom(zoom: number): void {
    const { min, max } = this.zoomRange();
    const next = clamp(zoom, min, max);
    if (next !== this.store.getState().zoom) this.store.setState({ zoom: next });
  }

  /** Makes the whole project visible. Short ones are not blown up beyond `max`. */
  zoomToFit(max = Number.POSITIVE_INFINITY): void {
    if (this.playback.duration === 0) return this.setZoom(DEFAULT_ZOOM);
    const seconds = this.playback.duration / this.document.settings.fps;
    this.setZoom(Math.min(max, (this.timelineWidth * 0.92) / seconds));
  }

  /* ---------------------------------------------------------------- */
  /* Media                                                             */
  /* ---------------------------------------------------------------- */

  /**
   * Uploads files. With a placement they also become clips once they are ready,
   * in the order they were chosen.
   */
  upload(files: File[], placement?: Placement): void {
    if (files.length === 0) return;
    const where = this.#placementFor(placement);
    const ids = this.#uploader.add(files);
    if (where) this.#placements.push(...ids.map((uploadId) => ({ uploadId, assetId: null, placement: where })));
  }

  /**
   * Brings files in from Google Drive. The server transfers them, also after this
   * page is closed. Like uploads, they become clips when there is a placement.
   */
  async importFromDrive(items: ImportItem[], placement?: Placement): Promise<ImportResult> {
    const result = await api.importFromDrive(this.projectId, items);
    const where = this.#placementFor(placement);
    if (where) {
      this.#placements.push(...result.assets.map(({ id }) => ({ uploadId: id, assetId: id, placement: where })));
    }
    this.#changeAssets((current) => [...current, ...result.assets]);
    this.#watchMedia();
    return result;
  }

  /** New media goes where the user pointed. An empty project always takes it in. */
  #placementFor(placement: Placement | undefined): Placement | null {
    if (placement) return { ...placement };
    const isEmpty = this.document.tracks.every((track) => track.clips.length === 0) && this.#placements.length === 0;
    return isEmpty ? { at: 0 } : null;
  }

  retryUpload(uploadId: string): void {
    this.#uploader.retry(uploadId);
  }

  removeUpload(uploadId: string): void {
    this.#uploader.remove(uploadId);
  }

  /** Adds a clip that uses the asset, selects it and shows its first frame. */
  addToTimeline(
    assetId: string,
    placement: Placement = { at: this.playback.frame },
    options?: { overlay?: boolean },
  ): string | null {
    const clipId = this.#insert(assetId, placement, options);
    const clip = clipId && locateClip(this.document, clipId)?.clip;
    if (!clip) return null;
    this.select(clip.id);
    this.playback.setDuration(Math.max(this.playback.duration, clipEnd(clip)));
    this.playback.seek(clip.start);
    return clip.id;
  }

  /** Files that were chosen together share a placement. The next one goes behind this one. */
  #continueAfter(clipId: string, placement: Placement): void {
    const located = locateClip(this.document, clipId);
    if (!located) return;
    const end = clipEnd(located.clip);
    if ('trackId' in placement) {
      placement.start = end;
      placement.trackId ??= located.track.id;
    } else if (located.clip.kind === 'audio') {
      placement.at = end;
    }
  }

  #insert(assetId: string, placement: Placement, options?: { overlay?: boolean }): string | null {
    const result =
      'trackId' in placement
        ? addAssetAt(this.store.getState().history.present, assetId, this.media, placement)
        : addAsset(this.store.getState().history.present, assetId, this.media, { ...placement, ...options });
    if (!result) return null;
    this.edit(() => result.document);
    return result.clipId;
  }

  async retryAsset(assetId: string): Promise<void> {
    try {
      const asset = await api.retryMedia(this.projectId, assetId);
      this.#changeAssets((assets) => assets.map((other) => (other.id === assetId ? asset : other)));
      this.#watchMedia();
    } catch (error) {
      this.notify(messageOf(error));
    }
  }

  /** The asset that is being dragged out of the media panel, if any. */
  get draggedAssetId(): string | null {
    return this.#draggedAssetId;
  }

  setDraggedAsset(assetId: string | null): void {
    this.#draggedAssetId = assetId;
  }

  /** Deletes a source and every clip that uses it. Undo does not bring them back. */
  async deleteAsset(assetId: string): Promise<void> {
    try {
      await api.deleteMedia(this.projectId, assetId);
    } catch (error) {
      this.notify(messageOf(error));
      return;
    }
    this.store.setState(({ history, selectedId }) => {
      const next = rewrite(history, (document) => removeAssetClips(document, assetId));
      return { history: next, draft: null, selectedId: existing(next.present, selectedId) };
    });
    this.#changeAssets((assets) => assets.filter((asset) => asset.id !== assetId));
  }

  /** Follows the preparation of new media until all of it is done. */
  #watchMedia(): void {
    clearTimeout(this.#mediaTimer);
    if (this.#abort.signal.aborted) return;
    const version = this.#mediaVersion;
    const again = (delay: number) => {
      if (this.#abort.signal.aborted) return;
      clearTimeout(this.#mediaTimer);
      this.#mediaTimer = setTimeout(() => this.#watchMedia(), delay);
    };
    api.listMedia(this.projectId).then(
      (assets) => {
        if (version !== this.#mediaVersion) return again(0);
        this.#setAssets(assets);
        if (assets.some(isPending)) again(MEDIA_POLL_MS);
      },
      () => {
        if (this.store.getState().assets.some(isPending)) again(3000);
      },
    );
  }

  #changeAssets(change: (assets: Asset[]) => Asset[]): void {
    this.#mediaVersion += 1;
    this.#setAssets(change(this.store.getState().assets));
  }

  #setAssets(incoming: Asset[]): void {
    this.store.setState((state) => {
      // Unchanged entries keep their identity, so polling does not redraw anything.
      const known = new Map(state.assets.map((asset) => [asset.id, asset]));
      const assets = incoming.map((asset) => {
        const old = known.get(asset.id);
        return old && isSameJson(old, asset) ? old : asset;
      });
      const isSame = assets.length === state.assets.length && assets.every((asset, index) => asset === state.assets[index]);
      if (isSame) return state;
      const derived = derive(assets);
      return {
        assets,
        media: isSameJson(derived.media, state.media) ? state.media : derived.media,
        sources: isSameJson(derived.sources, state.sources) ? state.sources : derived.sources,
      };
    });
    this.#placeReadyAssets();
  }

  #placeReadyAssets(): void {
    const { assets, uploads } = this.store.getState();
    const remaining: PendingPlacement[] = [];
    let isBlocked = false;
    for (const pending of this.#placements) {
      const asset = assets.find(({ id }) => id === pending.assetId);
      const isUploading = uploads.some(({ id, status }) => id === pending.uploadId && status !== 'failed');
      if (isBlocked || isUploading || (asset && isPending(asset))) {
        // Later files wait, so clips end up in the order they were chosen.
        isBlocked = true;
        remaining.push(pending);
      } else if (asset?.status === 'ready') {
        const isFirst = this.document.tracks.every((track) => track.clips.length === 0);
        const clipId = isFirst
          ? this.addToTimeline(asset.id, pending.placement)
          : this.#insert(asset.id, pending.placement);
        if (clipId) this.#continueAfter(clipId, pending.placement);
      } else if (!pending.assetId) {
        // The upload failed. It keeps its place in case the user tries again.
        remaining.push(pending);
      }
    }
    this.#placements = remaining;
  }

  /* ---------------------------------------------------------------- */
  /* Exports                                                           */
  /* ---------------------------------------------------------------- */

  /** Loads the list, and keeps following it while something is being exported. */
  async refreshExports(): Promise<void> {
    clearTimeout(this.#exportTimer);
    let delay: number | null = null;
    try {
      const exports = await api.listExports(this.projectId);
      if (!isSameJson(exports, this.store.getState().exports)) this.store.setState({ exports });
      if (exports.some(isRunning)) delay = EXPORT_POLL_MS;
    } catch {
      if (this.store.getState().exports?.some(isRunning)) delay = 3000;
    }
    clearTimeout(this.#exportTimer);
    if (delay !== null && !this.#abort.signal.aborted) {
      this.#exportTimer = setTimeout(() => void this.refreshExports(), delay);
    }
  }

  /** Exports the project as it is on screen now. Throws an ApiError if that is impossible. */
  async startExport(options: { resolution: ExportResolution; quality: ExportQuality }): Promise<void> {
    await api.startExport(this.projectId, { document: this.store.getState().history.present, ...options });
    await this.refreshExports();
  }

  /** Cancels an export, or deletes a finished one. */
  async deleteExport(jobId: string): Promise<void> {
    await api.deleteExport(this.projectId, jobId);
    this.store.setState(({ exports }) => ({ exports: exports?.filter((job) => job.id !== jobId) ?? null }));
    await this.refreshExports();
  }

  /* ---------------------------------------------------------------- */
  /* Saving                                                            */
  /* ---------------------------------------------------------------- */

  /** Sends pending changes now. */
  save(): Promise<void> {
    return this.#autosave.flush();
  }

  /** After a conflict: drop the changes made here and open the other version. */
  openTheirs(project: StoredProject): void {
    this.#autosave.adopt(project);
    this.#replaceDocument(project.document);
  }

  /** After a conflict: keep the changes made here as a project of their own. */
  async copyMine(): Promise<string> {
    const { document } = this;
    const name = `${document.name.slice(0, 110)} (kopya)`;
    return (await api.copyProject(this.projectId, { ...document, name })).id;
  }

  notify(text: string): void {
    this.store.setState({ notice: { id: createId(), text } });
  }

  dismissNotice(): void {
    this.store.setState({ notice: null });
  }
}

export function isRunning(job: ExportJob): boolean {
  return job.status === 'queued' || job.status === 'rendering';
}

function existing(document: ProjectDocument, clipId: string | null): string | null {
  return clipId && locateClip(document, clipId) ? clipId : null;
}

import { createStore, type StoreApi } from 'zustand/vanilla';
import { ApiError, api, detailOf, messageOf } from '@/client/api';
import type { Library } from '@/client/library';
import { keepUnsaved } from '@/client/unsaved';
import type { Upload } from '@/client/uploads';
import { isPending, type Asset, type MediaMap } from '@/core/asset';
import type { CaptionReport } from '@/core/captions';
import { clipEnd, type ProjectDocument } from '@/core/document';
import type { ImportItem, ImportResult } from '@/core/drive';
import { isSameJson } from '@/core/equal';
import { isRunning, type ExportJob, type ExportQuality, type ExportResolution } from '@/core/export';
import { settle } from '@/core/follow';
import { commit, createHistory, redo, rewrite, undo, type History } from '@/core/history';
import { createId } from '@/core/ids';
import type { StoredProject, TimelineSave } from '@/core/project';
import { clamp } from '@/core/time';
import { addAsset, addAssetAt, addCaptionLines, addTitle, adoptTurn, removeAssetClips, type Target } from '@/core/timeline';
import { locateClip } from '@/core/tracks';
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
  captions: CaptionWriting;
  notice: { id: string; text: string } | null;
}

/** Captions that are being written from what is said. */
interface CaptionWriting {
  /** Null while nothing is being written. */
  progress: Extract<CaptionReport, { isReady: false }> | null;
  problem: { message: string; detail: string | null } | null;
  /** Lines that were hard to understand, until somebody has corrected them. */
  unsure: readonly string[];
}

/** Where a clip goes when nobody pointed at a place, or the place itself. */
type Placement = { at: number } | Target;

interface PendingPlacement {
  uploadId: string;
  assetId: string | null;
  placement: Placement;
}

export const documentOf = (state: EditorState): ProjectDocument => state.draft ?? state.history.present;

const EXPORT_POLL_MS = 1000;
const CAPTION_POLL_MS = 1500;
/** Requests in a row that may not reach the server before writing captions is given up. */
const MAX_LOST = 5;
const DEFAULT_ZOOM = 60;
/** At this scale a single frame is easy to hit with the mouse. */
const PIXELS_PER_FRAME_MAX = 24;

function derive(assets: Asset[]): Pick<EditorState, 'assets' | 'media' | 'sources'> {
  return {
    assets,
    media: Object.fromEntries(assets.map((asset) => [asset.id, asset.media ?? undefined])),
    sources: Object.fromEntries(
      // A file that is being turned goes on playing as it was.
      assets
        .filter(({ media }) => media !== null)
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
  readonly #autosave: Autosave;
  readonly #library: Library;
  readonly #abort = new AbortController();
  #timelineWidth = 800;
  #draggedAssetId: string | null = null;
  #placements: PendingPlacement[] = [];
  #exportTimer: ReturnType<typeof setTimeout> | undefined;
  #unwrittenTitle: string | null = null;

  /** `unsaved` is what an earlier page of this browser could not bring to the server. */
  constructor(project: StoredProject, library: Library, unsaved: { session: string; save: TimelineSave } | null = null) {
    this.projectId = project.id;
    this.#library = library;
    const { assets, uploads } = library.store.getState();
    const history = createHistory(project.document);
    this.store = createStore<EditorState>(() => ({
      history: unsaved ? commit(history, unsaved.save.document) : history,
      draft: null,
      ...derive(assets),
      uploads,
      selectedId: null,
      isSnapping: true,
      zoom: DEFAULT_ZOOM,
      save: { type: 'saved' },
      exports: null,
      captions: { progress: null, problem: null, unsure: [] },
      notice: null,
    }));
    const session = unsaved?.session ?? createId();
    this.#autosave = new Autosave({
      ...{ project, unsaved: unsaved?.save },
      save: (save, keepalive) => api.saveProject(project.id, save, keepalive),
      load: async () => (await api.openProject(project.id)).project,
      keep: (save) => keepUnsaved(project.id, session, save),
      onStatus: (save) => this.store.setState({ save }),
      onNewer: (newer) => this.#replaceDocument(createHistory(newer.document)),
      onRenamed: (name) =>
        this.store.setState(({ history, draft }) => ({
          history: rewrite(history, (document) => ({ ...document, name })),
          draft: draft && { ...draft, name },
        })),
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
    const closeLibrary = this.#openLibrary();
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') this.#leave();
        else void this.#autosave.check();
      },
      { signal },
    );
    window.addEventListener('pagehide', () => this.#leave(), { signal });
    window.addEventListener('online', () => void this.#autosave.flush(), { signal });
    window.addEventListener(
      'beforeunload',
      (event) => {
        this.commitPreview();
        if (this.#autosave.isAtRisk) event.preventDefault();
      },
      { signal },
    );
    if (this.#autosave.hasUnsavedChanges) void this.#autosave.flush();
    void this.refreshExports();
    return () => {
      this.#leave();
      this.#autosave.dispose();
      closeLibrary();
      this.#abort.abort();
      clearTimeout(this.#exportTimer);
    };
  }

  /** Nobody may come back to this page, so a text that is being written counts as finished. */
  #leave(): void {
    this.commitPreview();
    this.#autosave.leave();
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

  /** Applies a change as one undo step. What is only shown so far, such as a text that is being written, is kept. */
  edit(change: (document: ProjectDocument) => ProjectDocument): void {
    this.commitPreview();
    this.#apply(change);
  }

  #apply(change: (document: ProjectDocument) => ProjectDocument): void {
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
    const { draft, media } = this.store.getState();
    if (draft) this.#apply((before) => settle(draft, { before, media }));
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
    this.commitPreview();
    this.store.setState(({ history, selectedId }) => {
      const next = step(history);
      return { history: next, draft: null, selectedId: existing(next.present, selectedId) };
    });
  }

  #replaceDocument(history: History<ProjectDocument>): void {
    this.store.setState({ history, draft: null, selectedId: null });
    this.#library.refresh();
  }

  /* ---------------------------------------------------------------- */
  /* Words                                                             */
  /* ---------------------------------------------------------------- */

  /** Moves the playhead to where a change to a clip can be seen, if it is somewhere else. */
  lookAt(clipId: string, place: 'clip' | 'cut'): void {
    const clip = locateClip(this.document, clipId)?.clip;
    const { frame, isPlaying } = this.playback.store.getState();
    if (!clip || clip.kind === 'audio' || isPlaying) return;
    // At the cut, both pictures of a transition can be seen.
    if (place === 'cut') this.playback.seek(clip.start);
    // In the middle, nothing is still coming or already going.
    else if (frame < clip.start || frame >= clipEnd(clip)) this.playback.seek(clip.start + clip.duration / 2);
  }

  /** Adds a title at the playhead, and lets its text field take the focus. */
  addTitle(): void {
    this.commitPreview();
    const { document, clipId } = addTitle(this.document, 'Yazınız', this.playback.frame);
    this.edit(() => document);
    this.#unwrittenTitle = clipId;
    this.select(clipId);
    const clip = locateClip(this.document, clipId)!.clip;
    this.playback.setDuration(Math.max(this.playback.duration, clipEnd(clip)));
    // Titles come in slowly, so the first frame would still be empty.
    this.playback.seek(clip.start + clip.duration / 2);
  }

  /** True once for a title that was just added. */
  takeUnwrittenTitle(clipId: string): boolean {
    if (this.#unwrittenTitle !== clipId) return false;
    this.#unwrittenTitle = null;
    return true;
  }

  /** Writes captions for everything that is said in the video and has none yet. The server may have to listen to it first. */
  async writeCaptions(): Promise<void> {
    const { captions } = this.store.getState();
    if (captions.progress) return;
    const change = (next: Partial<CaptionWriting>) =>
      this.store.setState((state) => ({ captions: { ...state.captions, ...next } }));
    change({ progress: { isReady: false, step: 'waiting', fraction: 0 }, problem: null });
    let isRetry = captions.problem !== null;
    try {
      for (let lost = 0; !this.#abort.signal.aborted; ) {
        try {
          const report = await api.writeCaptions(this.projectId, this.document, isRetry);
          if (report.isReady) return this.#addCaptions(report);
          change({ progress: report });
          isRetry = false;
          lost = 0;
        } catch (error) {
          lost += 1;
          if (!(error instanceof ApiError) || error.status !== 0 || lost > MAX_LOST) throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, CAPTION_POLL_MS));
      }
    } catch (error) {
      change({ problem: { message: messageOf(error), detail: detailOf(error) } });
    } finally {
      change({ progress: null });
    }
  }

  #addCaptions({ style, lines, unsure, heard }: Extract<CaptionReport, { isReady: true }>): void {
    if (lines.length > 0) this.edit((document) => addCaptionLines(document, { style, lines }));
    this.store.setState((state) => ({ captions: { ...state.captions, unsure: [...state.captions.unsure, ...unsure] } }));
    if (heard === 0) {
      const hasLines = (this.document.captions?.lines.length ?? 0) > 0;
      this.notify(hasLines ? 'Videoda altyazısı eksik olan bir konuşma yok.' : 'Videoda anlaşılır bir konuşma duyulmadı.');
    }
  }

  /** Somebody has looked at these words. */
  approveCaption(lineId: string): void {
    this.store.setState((state) => ({
      captions: { ...state.captions, unsure: state.captions.unsure.filter((id) => id !== lineId) },
    }));
  }

  /* ---------------------------------------------------------------- */
  /* Timeline scale                                                    */
  /* ---------------------------------------------------------------- */

  /** Has to know how many pixels of the timeline can be seen. */
  setTimelineWidth(width: number): void {
    this.#timelineWidth = width;
  }

  /** Smallest and largest scale that make sense for the current length. */
  zoomRange(): { min: number; max: number } {
    const { fps } = this.document.settings;
    const seconds = Math.max(1, this.playback.duration / fps);
    return { min: Math.min(8, (this.#timelineWidth * 0.5) / seconds), max: PIXELS_PER_FRAME_MAX * fps };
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
    this.setZoom(Math.min(max, (this.#timelineWidth * 0.92) / seconds));
  }

  /* ---------------------------------------------------------------- */
  /* Media                                                             */
  /* ---------------------------------------------------------------- */

  #openLibrary(): () => void {
    const library = this.#library;
    const unsubscribe = library.store.subscribe(({ assets, uploads }, previous) => {
      if (uploads !== previous.uploads) this.store.setState({ uploads });
      if (assets !== previous.assets) this.#setAssets(assets);
    });
    const close = library.open({
      onArrived: (uploadId, asset) => {
        const pending = this.#placements.find((entry) => entry.uploadId === uploadId);
        if (pending) pending.assetId = asset.id;
      },
      onRemoved: (uploadId) => {
        this.#placements = this.#placements.filter((entry) => entry.uploadId !== uploadId);
        this.#placeReadyAssets();
      },
    });
    return () => {
      close();
      unsubscribe();
    };
  }

  /**
   * Uploads files. With a placement they also become clips once they are ready,
   * in the order they were chosen.
   */
  upload(files: File[], placement?: Placement): void {
    if (files.length === 0) return;
    const where = this.#placementFor(placement);
    const ids = this.#library.add(files);
    if (where) this.#placements.push(...ids.map((uploadId) => ({ uploadId, assetId: null, placement: where })));
  }

  /**
   * Brings files in from Google Drive. The server transfers them, also after this
   * page is closed. Like uploads, they become clips when there is a placement.
   */
  async importFromDrive(items: ImportItem[], placement?: Placement): Promise<ImportResult> {
    const result = await this.#library.importFromDrive(items);
    const where = this.#placementFor(placement);
    if (where) {
      this.#placements.push(...result.assets.map(({ id }) => ({ uploadId: id, assetId: id, placement: where })));
    }
    return result;
  }

  /** New media goes where the user pointed. An empty project always takes it in. */
  #placementFor(placement: Placement | undefined): Placement | null {
    if (placement) return { ...placement };
    const isEmpty = this.document.tracks.every((track) => track.clips.length === 0) && this.#placements.length === 0;
    return isEmpty ? { at: 0 } : null;
  }

  retryUpload(uploadId: string): void {
    this.#library.retryUpload(uploadId);
  }

  removeUpload(uploadId: string): void {
    this.#library.removeUpload(uploadId);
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
    this.commitPreview();
    const result =
      'trackId' in placement
        ? addAssetAt(this.document, assetId, this.media, placement)
        : addAsset(this.document, assetId, this.media, { ...placement, ...options });
    if (!result) return null;
    this.edit(() => result.document);
    return result.clipId;
  }

  async retryAsset(assetId: string): Promise<void> {
    try {
      await this.#library.retry(assetId);
    } catch (error) {
      this.notify(messageOf(error));
    }
  }

  /** Turns a picture everywhere it is used. The timeline shows it as soon as the files are ready. */
  async turnAsset(asset: Asset): Promise<void> {
    try {
      await this.#library.turn(asset);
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
      await this.#library.remove(assetId);
    } catch (error) {
      this.notify(messageOf(error));
      return;
    }
    this.store.setState(({ history, selectedId }) => {
      const next = rewrite(history, (document) => removeAssetClips(document, assetId));
      return { history: next, draft: null, selectedId: existing(next.present, selectedId) };
    });
    // The server should not keep a timeline with clips of a file that is gone.
    await this.#autosave.flush();
  }

  #setAssets(assets: Asset[]): void {
    this.store.setState((state) => {
      const derived = derive(assets);
      const turned = assets.filter(({ id, media }) => media && state.media[id] && state.media[id].width !== media.width);
      const adopt = (document: ProjectDocument) => turned.reduce((next, { id, media }) => adoptTurn(next, id, media!), document);
      return {
        assets,
        // Undo does not turn a file back, so it does not bring back the old format either.
        history: turned.length > 0 ? rewrite(state.history, adopt) : state.history,
        draft: state.draft && adopt(state.draft),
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
    this.commitPreview();
    return this.#autosave.flush();
  }

  /** After a conflict: go on with the other version. Undo brings back the one from here. */
  openTheirs(project: StoredProject): void {
    this.commitPreview();
    this.#autosave.adopt(project);
    this.#replaceDocument(commit(this.store.getState().history, project.document));
  }

  /** After a conflict: keep the changes made here as a project of their own. */
  async copyMine(): Promise<string> {
    const { document } = this;
    const name = `${document.name.slice(0, 110)} (kopya)`;
    const { id } = await api.copyProject(this.projectId, { ...document, name });
    this.#autosave.abandon();
    return id;
  }

  notify(text: string): void {
    this.store.setState({ notice: { id: createId(), text } });
  }

  dismissNotice(): void {
    this.store.setState({ notice: null });
  }
}

function existing(document: ProjectDocument, clipId: string | null): string | null {
  return clipId && locateClip(document, clipId) ? clipId : null;
}

import type { Asset, QuarterTurns } from '@/core/asset';
import type { CaptionReport } from '@/core/captions';
import type {
  DriveListing,
  DriveReference,
  DriveSection,
  GoogleStatus,
  ImportItem,
  ImportResult,
  LinkResult,
} from '@/core/drive';
import type { ProjectDocument } from '@/core/document';
import type { AssetUses, Brief, EditError, EditJob, EditList, EditUpdate } from '@/core/edit';
import type { ExportJob, ExportQuality, ExportResolution } from '@/core/export';
import type { ProjectSummary, StoredProject, TimelineSave } from '@/core/project';
import { send } from './transport';

/** A failed request. The message is written for the user. */
export class ApiError extends Error {
  /** 0 when the server could not be reached. */
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const offlineError = () => new ApiError(0, 'offline', 'Sunucuya ulaşılamıyor. Bağlantınızı denetleyin.');

/** Turns the body of a failed response into an error. */
export function toApiError(status: number, body: string): ApiError {
  try {
    const { error } = JSON.parse(body) as { error: { code: string; message: string } & Record<string, unknown> };
    const { code, message, ...details } = error;
    return new ApiError(status, code, message, details);
  } catch {
    return new ApiError(status, 'unknown', `Sunucu beklenmeyen bir yanıt verdi (${status}).`);
  }
}

export function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Beklenmeyen bir hata oluştu.';
}

/** The original words of a service behind the server, such as Google. */
export function detailOf(error: unknown): string | null {
  return error instanceof ApiError && typeof error.details.detail === 'string' ? error.details.detail : null;
}

async function request<T>(method: string, path: string, json?: unknown, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await send(path, {
      method,
      cache: 'no-store',
      headers: json === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: json === undefined ? undefined : JSON.stringify(json),
      ...init,
    });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw offlineError();
  }
  if (!response.ok) throw toApiError(response.status, await response.text().catch(() => ''));
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

/** Browsers refuse larger bodies on requests that outlive the page. */
const MOST_KEEPALIVE = 60_000;

/** Whether a save arrives even if the page is closed right after it was sent. */
export const outlivesPage = (save: TimelineSave): boolean => new Blob([JSON.stringify(save)]).size < MOST_KEEPALIVE;

/** Newest save of each project that has not been answered. */
const saves = new Map<string, Promise<unknown>>();

export const api = {
  async listProjects() {
    return (await request<{ projects: ProjectSummary[] }>('GET', '/projects')).projects;
  },
  async createProject(name: string) {
    return (await request<{ project: StoredProject }>('POST', '/projects', { name })).project;
  },
  /** Waits for a save that the page before may have left on its way. */
  async openProject(projectId: string) {
    await saves.get(projectId)?.catch(() => {});
    return request<{ project: StoredProject; assets: Asset[]; isEditing: boolean }>('GET', `/projects/${projectId}`);
  },
  async renameProject(projectId: string, name: string) {
    return (await request<{ project: StoredProject }>('PATCH', `/projects/${projectId}`, { name })).project;
  },
  /** With `keepalive` the request outlives the page, if it is small enough. */
  async saveProject(projectId: string, save: TimelineSave, keepalive = false) {
    const sent = request<{ revision: number }>('PUT', `/projects/${projectId}`, save, { keepalive: keepalive && outlivesPage(save) });
    saves.set(projectId, sent);
    try {
      return await sent;
    } finally {
      if (saves.get(projectId) === sent) saves.delete(projectId);
    }
  },
  deleteProject(projectId: string) {
    return request<void>('DELETE', `/projects/${projectId}`);
  },
  /** Creates a project from `document` that has the same media as this one. */
  async copyProject(projectId: string, document: ProjectDocument) {
    return (await request<{ project: StoredProject }>('POST', `/projects/${projectId}/copy`, { document })).project;
  },
  /** What is said in the film and has no caption yet. Ask again until it is ready. */
  async writeCaptions(projectId: string, document: ProjectDocument, isRetry: boolean) {
    return (await request<{ captions: CaptionReport }>('POST', `/projects/${projectId}/captions`, { document, isRetry })).captions;
  },
  async listMedia(projectId: string) {
    return (await request<{ assets: Asset[] }>('GET', `/projects/${projectId}/media`)).assets;
  },
  async retryMedia(projectId: string, assetId: string) {
    return (await request<{ asset: Asset }>('POST', `/projects/${projectId}/media/${assetId}`)).asset;
  },
  /** `turn` counts from how the file was recorded. */
  async turnMedia(projectId: string, assetId: string, turn: QuarterTurns) {
    return (await request<{ asset: Asset }>('PATCH', `/projects/${projectId}/media/${assetId}`, { turn })).asset;
  },
  /** Where a file plays. Waits for a save as well. */
  async usesOfMedia(projectId: string, assetId: string) {
    await saves.get(projectId)?.catch(() => {});
    return (await request<{ uses: AssetUses }>('GET', `/projects/${projectId}/media/${assetId}`)).uses;
  },
  deleteMedia(projectId: string, assetId: string) {
    return request<void>('DELETE', `/projects/${projectId}/media/${assetId}`);
  },
  /** Why the server cannot make films, or null when it can. */
  async claudeProblem() {
    return (await request<{ problem: EditError | null }>('GET', '/claude')).problem;
  },
  /** Waits for a save as well. */
  async listEdits(projectId: string) {
    await saves.get(projectId)?.catch(() => {});
    return request<EditList>('GET', `/projects/${projectId}/edits`);
  },
  async startEdit(projectId: string, wish: Brief & { isChange: boolean }) {
    return (await request<{ edit: EditJob }>('POST', `/projects/${projectId}/edits`, wish)).edit;
  },
  /** `known` is the stamp of the events that are here already. */
  async followEdit(projectId: string, editId: string, known: string) {
    const query = new URLSearchParams({ known });
    return (await request<{ edit: EditUpdate }>('GET', `/projects/${projectId}/edits/${editId}?${query}`)).edit;
  },
  async retryEdit(projectId: string, editId: string) {
    return (await request<{ edit: EditJob }>('POST', `/projects/${projectId}/edits/${editId}/retry`)).edit;
  },
  deleteEdit(projectId: string, editId: string) {
    return request<void>('DELETE', `/projects/${projectId}/edits/${editId}`);
  },
  /** Puts the film of an edit, or a timeline that was kept, back on the timeline. */
  async restoreTimeline(projectId: string, version: { edit: string } | { kept: string }) {
    return (await request<{ project: StoredProject }>('POST', `/projects/${projectId}/restore`, version)).project;
  },
  async listExports(projectId: string) {
    return (await request<{ exports: ExportJob[] }>('GET', `/projects/${projectId}/exports`)).exports;
  },
  async startExport(
    projectId: string,
    options: { document: ProjectDocument; resolution: ExportResolution; quality: ExportQuality },
  ) {
    return (await request<{ export: ExportJob }>('POST', `/projects/${projectId}/exports`, options)).export;
  },
  deleteExport(projectId: string, jobId: string) {
    return request<void>('DELETE', `/projects/${projectId}/exports/${jobId}`);
  },
  async googleStatus(signal?: AbortSignal) {
    return (await request<{ google: GoogleStatus }>('GET', '/google', undefined, { signal })).google;
  },
  disconnectGoogle() {
    return request<void>('DELETE', '/google');
  },
  readDriveLinks(text: string, signal?: AbortSignal) {
    return request<LinkResult>('POST', '/google/links', { text }, { signal });
  },
  browseDrive(
    place: { section: DriveSection; folder: DriveReference | null; search: string; page: string | null },
    signal?: AbortSignal,
  ) {
    const query = new URLSearchParams({ section: place.section });
    if (place.folder) query.set('folder', place.folder.id);
    if (place.folder?.resourceKey) query.set('resourceKey', place.folder.resourceKey);
    if (place.search) query.set('search', place.search);
    if (place.page) query.set('page', place.page);
    return request<DriveListing>('GET', `/google/files?${query}`, undefined, { signal });
  },
  /** The transfer itself runs on the server and goes on after this page is closed. */
  importFromDrive(projectId: string, items: ImportItem[]) {
    return request<ImportResult>('POST', `/projects/${projectId}/imports`, { items });
  },
};

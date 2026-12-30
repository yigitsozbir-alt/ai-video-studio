import type { Asset } from '@/core/asset';
import type { ProjectDocument } from '@/core/document';
import type { ExportJob, ExportQuality, ExportResolution } from '@/core/export';
import type { ProjectSummary, StoredProject } from '@/core/project';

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

async function request<T>(method: string, path: string, json?: unknown, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      cache: 'no-store',
      headers: json === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: json === undefined ? undefined : JSON.stringify(json),
      ...init,
    });
  } catch {
    throw offlineError();
  }
  if (!response.ok) throw toApiError(response.status, await response.text().catch(() => ''));
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

/** Browsers refuse larger bodies on requests that outlive the page. */
const KEEPALIVE_BYTES = 60_000;

export const api = {
  async listProjects() {
    return (await request<{ projects: ProjectSummary[] }>('GET', '/projects')).projects;
  },
  async createProject(name: string) {
    return (await request<{ project: StoredProject }>('POST', '/projects', { name })).project;
  },
  openProject(projectId: string) {
    return request<{ project: StoredProject; assets: Asset[] }>('GET', `/projects/${projectId}`);
  },
  /** With `keepalive` the request outlives the page, if it is small enough. */
  saveProject(projectId: string, document: ProjectDocument, baseRevision: number, keepalive = false) {
    const body = { document, baseRevision };
    const fits = keepalive && new Blob([JSON.stringify(body)]).size < KEEPALIVE_BYTES;
    return request<{ revision: number }>('PUT', `/projects/${projectId}`, body, { keepalive: fits });
  },
  deleteProject(projectId: string) {
    return request<void>('DELETE', `/projects/${projectId}`);
  },
  /** Creates a project from `document` that has the same media as this one. */
  async copyProject(projectId: string, document: ProjectDocument) {
    return (await request<{ project: StoredProject }>('POST', `/projects/${projectId}/copy`, { document })).project;
  },
  async listMedia(projectId: string) {
    return (await request<{ assets: Asset[] }>('GET', `/projects/${projectId}/media`)).assets;
  },
  async retryMedia(projectId: string, assetId: string) {
    return (await request<{ asset: Asset }>('POST', `/projects/${projectId}/media/${assetId}`)).asset;
  },
  deleteMedia(projectId: string, assetId: string) {
    return request<void>('DELETE', `/projects/${projectId}/media/${assetId}`);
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
};

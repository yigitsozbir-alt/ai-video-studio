import type { Asset } from '@/core/asset';
import { createId } from '@/core/ids';
import { ApiError, offlineError, toApiError } from './api';

/** One file on its way to the server. It leaves the list once it is an asset. */
export interface Upload {
  id: string;
  name: string;
  size: number;
  /** Bytes the server has. */
  sent: number;
  status: 'waiting' | 'sending' | 'retrying' | 'failed';
  error: string | null;
}

interface UploaderOptions {
  projectId: string;
  onChange: (uploads: Upload[]) => void;
  onDone: (uploadId: string, asset: Asset) => void;
  /** The user cancelled it, or removed it after a failure. */
  onRemoved: (uploadId: string) => void;
}

interface ServerUpload {
  id: string;
  offset: number;
  asset: Asset | null;
}

/** Small enough to lose little on a bad connection, large enough to be fast on a good one. */
const CHUNK_BYTES = 8 * 1024 * 1024;
const PARALLEL = 2;
const LONGEST_RETRY = 15_000;

/** Problems that go away by themselves: no connection, or a server that restarts. */
const isTemporary = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 0 || error.status === 408 || (error.status >= 500 && error.status !== 507);

export class Uploader {
  readonly #options: UploaderOptions;
  readonly #files = new Map<string, { file: File; chosenAt: number; abort: AbortController; remoteId: string | null }>();
  #uploads: Upload[] = [];

  constructor(options: UploaderOptions) {
    this.#options = options;
  }

  /** Queues files and returns their upload ids in the same order. */
  add(files: File[]): string[] {
    const now = Date.now();
    const added = files.map((file, index): Upload => {
      const id = createId();
      this.#files.set(id, { file, chosenAt: now + index, abort: new AbortController(), remoteId: null });
      return { id, name: file.name, size: file.size, sent: 0, status: 'waiting', error: null };
    });
    this.#set([...this.#uploads, ...added]);
    this.#startNext();
    return added.map((upload) => upload.id);
  }

  retry(uploadId: string): void {
    if (this.#uploads.some((upload) => upload.id === uploadId && upload.status === 'failed')) {
      this.#update(uploadId, { status: 'waiting', error: null });
      this.#startNext();
    }
  }

  remove(uploadId: string): void {
    const entry = this.#files.get(uploadId);
    if (!entry) return;
    entry.abort.abort();
    if (entry.remoteId) void send('DELETE', `/api/uploads/${entry.remoteId}`).catch(() => {});
    this.#forget(uploadId);
    this.#options.onRemoved(uploadId);
    this.#startNext();
  }

  dispose(): void {
    for (const { abort } of this.#files.values()) abort.abort();
    this.#files.clear();
  }

  #startNext(): void {
    const running = this.#uploads.filter(({ status }) => status === 'sending' || status === 'retrying').length;
    for (const upload of this.#uploads.filter(({ status }) => status === 'waiting').slice(0, PARALLEL - running)) {
      this.#update(upload.id, { status: 'sending' });
      void this.#run(upload.id);
    }
  }

  async #run(uploadId: string): Promise<void> {
    const entry = this.#files.get(uploadId);
    if (!entry) return;
    const { signal } = entry.abort;
    let failures = 0;
    while (!signal.aborted) {
      try {
        const asset = await this.#transfer(uploadId, () => {
          failures = 0;
        });
        if (signal.aborted) return;
        this.#forget(uploadId);
        this.#options.onDone(uploadId, asset);
        this.#startNext();
        return;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.code === 'upload_not_found') {
          // The server cleaned up an upload that rested for too long. Start over.
          entry.remoteId = null;
        } else if (!isTemporary(error)) {
          this.#update(uploadId, { status: 'failed', error: (error as ApiError).message });
          this.#startNext();
          return;
        }
        failures += 1;
        this.#update(uploadId, { status: 'retrying' });
        await wait(Math.min(LONGEST_RETRY, 1000 * 2 ** (failures - 1)), signal);
      }
    }
  }

  async #transfer(uploadId: string, onProgress: () => void): Promise<Asset> {
    const entry = this.#files.get(uploadId);
    if (!entry) throw offlineError();
    const { file, chosenAt, abort } = entry;
    const { signal } = abort;
    let state: ServerUpload;
    if (entry.remoteId) {
      state = await send('GET', `/api/uploads/${entry.remoteId}`, { signal });
    } else {
      const body = JSON.stringify({ projectId: this.#options.projectId, name: file.name, size: file.size, chosenAt });
      state = await send('POST', '/api/uploads', { signal, body, type: 'application/json' });
      entry.remoteId = state.id;
    }
    while (!state.asset) {
      const { offset } = state;
      this.#update(uploadId, { status: 'sending', sent: offset });
      try {
        state = await send('PATCH', `/api/uploads/${state.id}`, {
          signal,
          body: file.slice(offset, offset + CHUNK_BYTES),
          type: 'application/octet-stream',
          headers: { 'Upload-Offset': String(offset) },
          onProgress: (bytes) => this.#update(uploadId, { sent: Math.min(file.size, offset + bytes) }),
        });
        onProgress();
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'offset_mismatch')) throw error;
        // A previous attempt arrived after all, or only in part.
        state = { ...state, offset: error.details.offset as number };
      }
    }
    return state.asset;
  }

  #forget(uploadId: string): void {
    this.#files.delete(uploadId);
    this.#set(this.#uploads.filter((upload) => upload.id !== uploadId));
  }

  #update(uploadId: string, patch: Partial<Upload>): void {
    this.#set(this.#uploads.map((upload) => (upload.id === uploadId ? { ...upload, ...patch } : upload)));
  }

  #set(uploads: Upload[]): void {
    this.#uploads = uploads;
    this.#options.onChange(uploads);
  }
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      window.removeEventListener('online', done);
      resolve();
    }
    signal.addEventListener('abort', done);
    window.addEventListener('online', done);
  });
}

interface SendOptions {
  signal?: AbortSignal;
  body?: XMLHttpRequestBodyInit;
  type?: string;
  headers?: Record<string, string>;
  onProgress?: (bytes: number) => void;
}

/** XMLHttpRequest, because fetch cannot report how much of a request was sent. */
function send(method: string, url: string, options: SendOptions = {}): Promise<ServerUpload> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, url);
    if (options.type) request.setRequestHeader('Content-Type', options.type);
    for (const [name, value] of Object.entries(options.headers ?? {})) request.setRequestHeader(name, value);
    if (options.onProgress) {
      request.upload.addEventListener('progress', (event) => options.onProgress?.(event.loaded));
    }
    const abort = () => request.abort();
    options.signal?.addEventListener('abort', abort);
    request.addEventListener('loadend', () => {
      options.signal?.removeEventListener('abort', abort);
      if (request.status === 0) return reject(offlineError());
      if (request.status >= 400) return reject(toApiError(request.status, request.responseText));
      if (request.status === 204) return resolve({ id: '', offset: 0, asset: null });
      try {
        resolve((JSON.parse(request.responseText) as { upload: ServerUpload }).upload);
      } catch {
        reject(offlineError());
      }
    });
    if (options.signal?.aborted) return reject(offlineError());
    request.send(options.body ?? null);
  });
}

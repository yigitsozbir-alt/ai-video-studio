import type * as server from '../../../client/uploads.ts';
import { messageOf } from '../../../client/api.ts';
import { createId } from '../../../core/ids.ts';
import { addAsset } from '../../../server/assets.ts';
import { HttpError } from '../../../server/errors.ts';
import { paths } from '../../../server/paths.ts';
import { disk } from '../../disk/disk.ts';

export type Upload = server.Upload;
type Options = ConstructorParameters<typeof server.Uploader>[0];

/** Takes chosen files into the storage of the app. Nothing is sent anywhere. */
export class Uploader {
  readonly #options: Options;
  readonly #files = new Map<string, { file: File; chosenAt: number }>();
  #uploads: Upload[] = [];
  #isWorking = false;

  constructor(options: Options) {
    this.#options = options;
  }

  add(files: File[]): string[] {
    const now = Date.now();
    const added = files.map((file, index): Upload => {
      const id = createId();
      this.#files.set(id, { file, chosenAt: now + index });
      return { id, name: file.name, size: file.size, sent: 0, status: 'waiting', error: null };
    });
    this.#set([...this.#uploads, ...added]);
    void this.#work();
    return added.map(({ id }) => id);
  }

  retry(uploadId: string): void {
    this.#update(uploadId, { status: 'waiting', error: null });
    void this.#work();
  }

  remove(uploadId: string): void {
    if (!this.#files.has(uploadId)) return;
    this.#forget(uploadId);
    this.#options.onRemoved(uploadId);
  }

  dispose(): void {
    this.#files.clear();
  }

  /** One after the other, because each is copied from the photo library of the device. */
  async #work(): Promise<void> {
    if (this.#isWorking) return;
    this.#isWorking = true;
    for (let next = this.#next(); next; next = this.#next()) await this.#take(next.id);
    this.#isWorking = false;
  }

  #next = (): Upload | undefined => this.#uploads.find(({ id, status }) => status === 'waiting' && this.#files.has(id));

  async #take(uploadId: string): Promise<void> {
    const { file, chosenAt } = this.#files.get(uploadId)!;
    const place = `${paths.uploads()}/${uploadId}`;
    this.#update(uploadId, { status: 'sending' });
    try {
      await disk().makeFolder(paths.uploads(), true);
      await disk().write(place, file);
      if (!this.#files.has(uploadId)) return await disk().remove(place);
      const asset = await addAsset(this.#options.projectId, { file: place, name: file.name, size: file.size, time: chosenAt });
      this.#forget(uploadId);
      this.#options.onDone(uploadId, asset);
    } catch (error) {
      console.error('Could not take over a file:', error);
      this.#update(uploadId, { status: 'failed', error: error instanceof HttpError ? error.message : messageOf(error) });
    }
  }

  #forget(uploadId: string): void {
    this.#files.delete(uploadId);
    this.#set(this.#uploads.filter(({ id }) => id !== uploadId));
  }

  #update(uploadId: string, patch: Partial<Upload>): void {
    this.#set(this.#uploads.map((upload) => (upload.id === uploadId ? { ...upload, ...patch } : upload)));
  }

  #set(uploads: Upload[]): void {
    this.#uploads = uploads;
    this.#options.onChange(uploads);
  }
}

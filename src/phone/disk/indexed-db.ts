import { DiskError } from './disk.ts';
import type { Change, Store, Stored } from './page-disk.ts';

/** Keeps files in the database of the browser. */

const NAMES = 'names';
const CONTENTS = 'contents';

export class IndexedDbStore implements Store {
  readonly #name: string;
  #database: IDBDatabase | null = null;

  private constructor(name: string) {
    this.#name = name;
  }

  /** Throws where nothing can be stored, as in some private windows. */
  static async open(name: string): Promise<IndexedDbStore> {
    const store = new IndexedDbStore(name);
    // Some browsers have a database that does not take files.
    await store.keep('trial', new Blob(['trial']));
    if ((await (await store.contents('trial')).text()) !== 'trial') throw new Error('The database does not keep files');
    await store.change({ put: [], remove: [], drop: ['trial'] });
    return store;
  }

  async load(): Promise<{ stored: Stored[]; contents: string[] }> {
    const [stored, contents] = await Promise.all([
      this.#run('readonly', NAMES, (names) => names.getAll() as IDBRequest<Stored[]>),
      this.#run('readonly', CONTENTS, (all) => all.getAllKeys() as IDBRequest<string[]>),
    ]);
    return { stored, contents };
  }

  async change({ put, remove, drop }: Change): Promise<void> {
    await this.#during('readwrite', [NAMES, CONTENTS], (transaction) => {
      const names = transaction.objectStore(NAMES);
      const contents = transaction.objectStore(CONTENTS);
      for (const stored of put) names.put(stored);
      for (const id of remove) names.delete(id);
      for (const id of drop) contents.delete(id);
    });
  }

  async keep(id: string, contents: Blob): Promise<void> {
    await this.#run('readwrite', CONTENTS, (all) => all.put(contents, id));
  }

  async contents(id: string): Promise<Blob> {
    const contents = await this.#run('readonly', CONTENTS, (all) => all.get(id) as IDBRequest<Blob | undefined>);
    if (!contents) throw new DiskError('EIO', id);
    return contents;
  }

  async #run<T>(mode: IDBTransactionMode, store: string, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    let request!: IDBRequest<T>;
    await this.#during(mode, [store], (transaction) => {
      request = ask(transaction.objectStore(store));
    });
    return request.result;
  }

  async #during(mode: IDBTransactionMode, stores: string[], work: (transaction: IDBTransaction) => void): Promise<void> {
    try {
      await this.#once(mode, stores, work);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError') throw error;
      // Phones close the database while the page is in the background, and only say so at the next use.
      this.#database?.close();
      this.#database = null;
      await this.#once(mode, stores, work);
    }
  }

  async #once(mode: IDBTransactionMode, stores: string[], work: (transaction: IDBTransaction) => void): Promise<void> {
    const database = (this.#database ??= await this.#connect());
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(stores, mode);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('The database gave up a change'));
      work(transaction);
    });
  }

  #connect(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.#name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(NAMES, { keyPath: 'id' });
        request.result.createObjectStore(CONTENTS);
      };
      request.onerror = () => reject(request.error ?? new Error('The database cannot be opened'));
      request.onblocked = () => reject(new Error('Another page is using an older database'));
      request.onsuccess = () => {
        const database = request.result;
        const forget = () => {
          if (this.#database === database) this.#database = null;
        };
        database.onclose = forget;
        database.onversionchange = () => {
          database.close();
          forget();
        };
        resolve(database);
      };
    });
  }
}

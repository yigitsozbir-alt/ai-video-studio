import { setTimeout as sleep } from '../node/timers.ts';
import { DiskError } from './disk.ts';
import type { Change, Store, Stored } from './page-disk.ts';

/** Keeps files in the database of the browser. */

const NAMES = 'names';
const CONTENTS = 'contents';

/** Times that the database is asked before it is given up. */
const TRIES = 3;

export class IndexedDbStore implements Store {
  readonly #name: string;
  #database: IDBDatabase | null = null;

  private constructor(name: string) {
    this.#name = name;
  }

  /**
   * Null where nothing can be stored, as in some private windows. Throws where
   * something was stored before and cannot be reached now, because an empty app
   * would look as if everything had been deleted.
   */
  static async open(name: string): Promise<IndexedDbStore | null> {
    const store = new IndexedDbStore(name);
    for (let attempt = 1; ; attempt += 1) {
      try {
        if ((await store.#run('readonly', NAMES, (names) => names.count())) === 0) await store.#tryOut();
        rememberToHaveStored(name);
        return store;
      } catch (error) {
        if (attempt < TRIES) {
          await sleep(250 * attempt);
          continue;
        }
        if (hasStored(name)) throw error;
        console.warn('Nothing can be stored here:', error);
        return null;
      }
    }
  }

  /** Some browsers have a database that does not take files. */
  async #tryOut(): Promise<void> {
    await this.keep('trial', new Blob(['trial']));
    if ((await (await this.contents('trial')).text()) !== 'trial') throw new Error('The database does not keep files');
    await this.change({ put: [], remove: [], drop: ['trial'] });
  }

  async load(): Promise<{ stored: Stored[]; contents: string[] }> {
    const [stored, contents] = await Promise.all([
      this.#run('readonly', NAMES, (names) => names.getAll() as IDBRequest<Stored[]>),
      this.#run('readonly', CONTENTS, (all) => all.getAllKeys() as IDBRequest<string[]>),
    ]);
    return { stored, contents };
  }

  async change({ put, remove, drop }: Change): Promise<void> {
    await untilReadable();
    await this.#during('readwrite', [NAMES, CONTENTS], (transaction) => {
      const names = transaction.objectStore(NAMES);
      const contents = transaction.objectStore(CONTENTS);
      for (const stored of put) names.put(stored);
      for (const id of remove) names.delete(id);
      for (const id of drop) contents.delete(id);
    });
  }

  async keep(id: string, contents: Blob): Promise<void> {
    await untilReadable();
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

/**
 * In a page that is being left Safari lets everything fail that is being read,
 * and the app would write down that its files are broken. So nothing is written
 * as long as even this cannot be read. Usually the page is gone a moment later.
 */
async function untilReadable(): Promise<void> {
  for (;;) {
    try {
      await new Blob(['?']).text();
      return;
    } catch {
      await sleep(250);
    }
  }
}

function rememberToHaveStored(name: string): void {
  try {
    localStorage.setItem(`${name}:stored`, 'yes');
  } catch {
    // Then it is taken for a browser that does not store anything.
  }
}

function hasStored(name: string): boolean {
  try {
    return localStorage.getItem(`${name}:stored`) !== null;
  } catch {
    return false;
  }
}

import { createId } from '../../core/ids.ts';
import { DiskError, sizeOf, toBlob, toBytes, type Contents, type Disk, type Entry } from './disk.ts';

/**
 * All names are in memory, and a store keeps them together with the contents
 * for the next time. A file is a name with the id of its contents, so moving
 * and linking never copies anything.
 */

/** A file or folder as it is stored. */
export interface Stored {
  id: string;
  /** Id of the folder around it. */
  parent: string;
  name: string;
  modified: number;
  /** The contents of a small file, or the id of those of a large one. Missing for folders. */
  data?: Uint8Array<ArrayBuffer> | string;
  size?: number;
}

export interface Change {
  put: Stored[];
  /** Ids of files and folders. */
  remove: string[];
  /** Ids of contents that no name leads to any more. */
  drop: string[];
}

export interface Store {
  /** Every file and folder, and the ids of all contents. */
  load(): Promise<{ stored: Stored[]; contents: string[] }>;
  /** All of it happens or nothing. */
  change(change: Change): Promise<void>;
  keep(id: string, contents: Blob): Promise<void>;
  contents(id: string): Promise<Blob>;
}

interface Folder {
  id: string;
  name: string;
  parent: Folder | null;
  modified: number;
  entries: Map<string, Node>;
}

interface File {
  id: string;
  name: string;
  parent: Folder;
  modified: number;
  data: Uint8Array<ArrayBuffer> | string;
  size: number;
  /** Whether the store has it. */
  isKept: boolean;
  /** What the store has under this name because there was no room for this file. */
  before: File | null;
}

type Node = Folder | File;

const isFolder = (node: Node): node is Folder => 'entries' in node;

/** Files up to this size are stored with their name, and are always in memory. */
const SMALL = 64 * 1024;
const ROOT = 'root';

export class PageDisk implements Disk {
  readonly #store: Store | null;
  readonly #root: Folder = { id: ROOT, name: '', parent: null, modified: 0, entries: new Map() };
  /** Large contents that the store has no room for. They are gone when the page is closed. */
  readonly #loose = new Map<string, Blob>();
  /** How many names lead to large contents. */
  readonly #uses = new Map<string, number>();
  /** The last change on its way to the store. They have to arrive in order. */
  #last: Promise<unknown> = Promise.resolve();
  #hasLoose: boolean;

  private constructor(store: Store | null) {
    this.#store = store;
    this.#hasLoose = store === null;
  }

  /** Without a store everything lasts until the page is closed. */
  static async open(store: Store | null): Promise<PageDisk> {
    const disk = new PageDisk(store);
    if (store) await disk.#build(await store.load());
    return disk;
  }

  /** Whether something would be lost if the page was closed. */
  get hasLoose(): boolean {
    return this.#hasLoose;
  }

  async stat(path: string): Promise<Entry> {
    const node = this.#require(path);
    return { isFolder: isFolder(node), size: isFolder(node) ? 0 : node.size, modified: node.modified };
  }

  async list(folder: string): Promise<Array<{ name: string; isFolder: boolean }>> {
    return [...this.#folder(folder).entries.values()].map((node) => ({ name: node.name, isFolder: isFolder(node) }));
  }

  async read(file: string): Promise<Contents> {
    const node = this.#require(file);
    if (isFolder(node)) throw new DiskError('EISDIR', file);
    const { data } = node;
    return typeof data === 'string' ? (this.#loose.get(data) ?? this.#store!.contents(data)) : data;
  }

  async write(file: string, contents: Contents, isNew = false): Promise<void> {
    this.#placeOf(file, isNew);
    const data = sizeOf(contents) <= SMALL ? (await toBytes(contents)).slice() : await this.#keep(toBlob(contents));
    try {
      const { parent, name } = this.#placeOf(file, isNew);
      this.#use(data);
      await this.#put({ ...newFile(parent, name, data), size: sizeOf(contents) });
    } catch (error) {
      // The folder was deleted in the meantime.
      if (typeof data === 'string') await this.#change({ put: [], remove: [], drop: this.#forget(data) });
      throw error;
    }
  }

  async makeFolder(folder: string, isWhole = false): Promise<void> {
    const made: Folder[] = [];
    let current = this.#root;
    const names = namesOf(folder);
    for (const [index, name] of names.entries()) {
      const next = current.entries.get(name);
      const isLast = index === names.length - 1;
      if (next && !isFolder(next)) throw new DiskError(isLast ? 'EEXIST' : 'ENOTDIR', folder);
      if (next && isLast && !isWhole) throw new DiskError('EEXIST', folder);
      if (!next && !isLast && !isWhole) throw new DiskError('ENOENT', folder);
      current = next ?? addFolder(current, name);
      if (!next) made.push(current);
    }
    if (made.length > 0) await this.#change({ put: made.map(toStored), remove: [], drop: [] });
  }

  async move(from: string, to: string): Promise<void> {
    const node = this.#require(from);
    if (!node.parent) throw new DiskError('EINVAL', from);
    const names = namesOf(to);
    const name = names.pop();
    if (name === undefined) throw new DiskError('EINVAL', to);
    const parent = this.#folder(names.join('/'), to);
    for (let around: Folder | null = parent; around; around = around.parent) if (around === node) throw new DiskError('EINVAL', to);
    const there = parent.entries.get(name);
    if (there === node) return;
    if (there && isFolder(there) !== isFolder(node)) throw new DiskError(isFolder(there) ? 'EISDIR' : 'ENOTDIR', to);
    if (there && isFolder(there) && there.entries.size > 0) throw new DiskError('ENOTEMPTY', to);

    node.parent.entries.delete(node.name);
    const left = isFolder(node) ? null : node.before;
    if (isFolder(node)) {
      parent.entries.set(name, Object.assign(node, { name, parent }));
      await this.#change({ put: [toStored(node)], remove: there ? [there.id] : [], drop: [] });
    } else {
      await this.#put(Object.assign(node, { name, parent, before: null }));
    }
    if (left) await this.#change(this.#leaving([left]));
  }

  async remove(path: string, isWhole = false): Promise<void> {
    const node = this.#require(path);
    if (!node.parent) throw new DiskError('EINVAL', path);
    if (isFolder(node) && !isWhole) throw new DiskError('EISDIR', path);
    node.parent.entries.delete(node.name);
    await this.#change(this.#leaving([node]));
  }

  async link(from: string, to: string): Promise<void> {
    const node = this.#require(from);
    if (isFolder(node)) throw new DiskError('EPERM', from);
    const { parent, name } = this.#placeOf(to, true);
    this.#use(node.data);
    await this.#put({ ...newFile(parent, name, node.data), size: node.size, modified: node.modified });
  }

  #find(path: string): Node | null {
    let current: Node = this.#root;
    for (const name of namesOf(path)) {
      if (!isFolder(current)) return null;
      const next = current.entries.get(name);
      if (!next) return null;
      current = next;
    }
    return current;
  }

  #require(path: string): Node {
    const node = this.#find(path);
    if (!node) throw new DiskError('ENOENT', path);
    return node;
  }

  #folder(path: string, wanted = path): Folder {
    const node = this.#find(path);
    if (!node) throw new DiskError('ENOENT', wanted);
    if (!isFolder(node)) throw new DiskError('ENOTDIR', wanted);
    return node;
  }

  /** Where a file can go. */
  #placeOf(file: string, isNew: boolean): { parent: Folder; name: string } {
    const names = namesOf(file);
    const name = names.pop();
    if (name === undefined) throw new DiskError('EISDIR', file);
    const parent = this.#folder(names.join('/'), file);
    const there = parent.entries.get(name);
    if (there && isNew) throw new DiskError('EEXIST', file);
    if (there && isFolder(there)) throw new DiskError('EISDIR', file);
    return { parent, name };
  }

  /** Stores large contents before a name leads to them. */
  async #keep(contents: Blob): Promise<string> {
    const id = createId();
    try {
      if (!this.#store) throw new Error('Nothing can be stored here');
      await this.#store.keep(id, contents);
    } catch (error) {
      if (this.#store) console.warn('There is no room for a file, so it only lasts as long as the page:', error);
      this.#loose.set(id, contents);
      this.#hasLoose = true;
    }
    return id;
  }

  /** Gives a file its place. What was there goes, unless the store has no room for the new one. */
  async #put(file: File): Promise<void> {
    const { parent, name, data } = file;
    const there = parent.entries.get(name) as File | undefined;
    parent.entries.set(name, file);
    if (typeof data !== 'string' || !this.#loose.has(data)) {
      file.isKept = true;
      const change = this.#leaving(there ? [there] : []);
      if (await this.#change({ ...change, put: [toStored(file)] })) return;
      file.isKept = false;
      file.before = there ?? null;
    } else if (there) {
      // The store keeps the older one. It is better than none if the page is closed.
      file.before = there.isKept ? there : there.before;
      if (!there.isKept) await this.#change(this.#leaving([{ ...there, before: null }]));
    }
  }

  #use(data: File['data']): void {
    if (typeof data === 'string') this.#uses.set(data, (this.#uses.get(data) ?? 0) + 1);
  }

  /** Everything that has to be deleted when these are gone. */
  #leaving(nodes: Node[]): Change {
    const change: Change = { put: [], remove: [], drop: [] };
    const visit = (node: Node) => {
      change.remove.push(node.id);
      if (isFolder(node)) {
        for (const entry of node.entries.values()) visit(entry);
        return;
      }
      if (typeof node.data === 'string') change.drop.push(...this.#forget(node.data));
      if (node.before) visit(node.before);
    };
    nodes.forEach(visit);
    return change;
  }

  /** One name less leads to these contents. Returns their id when the store can drop them. */
  #forget(id: string): string[] {
    const uses = (this.#uses.get(id) ?? 1) - 1;
    if (uses > 0) {
      this.#uses.set(id, uses);
      return [];
    }
    this.#uses.delete(id);
    return this.#loose.delete(id) ? [] : [id];
  }

  /** Tells the store. False when it could not do it. The page goes on without it then. */
  async #change(change: Change): Promise<boolean> {
    const store = this.#store;
    if (!store) return false;
    const done = this.#last.then(() => store.change(change));
    this.#last = done.catch(() => {});
    try {
      await done;
      return true;
    } catch (error) {
      console.warn('Could not store a change of the files:', error);
      this.#hasLoose = true;
      return false;
    }
  }

  /** Takes over what is stored, and has the store delete what no name leads to. */
  async #build({ stored: all, contents }: Awaited<ReturnType<Store['load']>>): Promise<void> {
    const present = new Set(contents);
    const inside = new Map<string, Map<string, Stored>>();
    for (const stored of all) {
      if (typeof stored.data === 'string' && !present.has(stored.data)) continue;
      const names = inside.get(stored.parent) ?? new Map<string, Stored>();
      inside.set(stored.parent, names);
      // Two only have the same name when a change did not get through. The newer one counts.
      const other = names.get(stored.name);
      if (!other || other.modified <= stored.modified) names.set(stored.name, stored);
    }
    const reached = new Set<string>();
    const fill = (folder: Folder) => {
      for (const { id, name, modified, data, size = 0 } of inside.get(folder.id)?.values() ?? []) {
        reached.add(id);
        if (data === undefined) {
          const next: Folder = { id, name, parent: folder, modified, entries: new Map() };
          folder.entries.set(name, next);
          fill(next);
        } else {
          folder.entries.set(name, { ...newFile(folder, name, data), id, modified, size, isKept: true });
          this.#use(data);
        }
      }
    };
    fill(this.#root);
    const remove = all.map(({ id }) => id).filter((id) => !reached.has(id));
    const drop = contents.filter((id) => !this.#uses.has(id));
    if (remove.length + drop.length > 0) await this.#change({ put: [], remove, drop });
  }
}

const namesOf = (path: string): string[] => path.split('/').filter(Boolean);

function addFolder(parent: Folder, name: string): Folder {
  const folder: Folder = { id: createId(), name, parent, modified: Date.now(), entries: new Map() };
  parent.entries.set(name, folder);
  return folder;
}

const newFile = (parent: Folder, name: string, data: File['data']): File => ({
  ...{ id: createId(), name, parent, modified: Date.now(), data },
  ...{ size: 0, isKept: false, before: null },
});

function toStored(node: Node): Stored {
  const { id, name, modified } = node;
  const stored = { id, name, modified, parent: node.parent!.id };
  return isFolder(node) ? stored : { ...stored, data: node.data, size: node.size };
}

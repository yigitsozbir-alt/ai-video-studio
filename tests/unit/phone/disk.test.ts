import { constants } from 'node:fs';
import * as nodeFiles from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toBytes, mountDisk } from '../../../src/phone/disk/disk.ts';
import { PageDisk, type Change, type Store, type Stored } from '../../../src/phone/disk/page-disk.ts';
import { answer, RemoteDisk } from '../../../src/phone/disk/remote-disk.ts';
import * as pageFiles from '../../../src/phone/node/fs.ts';

/** A database that may run out of space. */
class TestStore implements Store {
  readonly names = new Map<string, Stored>();
  readonly blobs = new Map<string, Blob>();
  /** Whether the next piece of work fails. */
  fails: () => boolean = () => false;

  async load() {
    return { stored: [...this.names.values()].map((stored) => ({ ...stored })), contents: [...this.blobs.keys()] };
  }

  async change({ put, remove, drop }: Change): Promise<void> {
    if (this.fails()) throw new DOMException('', 'QuotaExceededError');
    // As a database would, this keeps copies.
    for (const stored of put) this.names.set(stored.id, structuredClone(stored));
    for (const id of remove) this.names.delete(id);
    for (const id of drop) this.blobs.delete(id);
  }

  async keep(id: string, contents: Blob): Promise<void> {
    if (this.fails()) throw new DOMException('', 'QuotaExceededError');
    this.blobs.set(id, contents);
  }

  async contents(id: string): Promise<Blob> {
    const contents = this.blobs.get(id);
    if (!contents) throw new Error(`The store has no ${id}`);
    return contents;
  }
}

type Files = Pick<typeof pageFiles, 'readFile' | 'writeFile' | 'copyFile' | 'mkdir' | 'rm' | 'readdir' | 'stat' | 'rename' | 'link' | 'access'>;

/** Everything below a folder, with the contents of the files. */
async function treeOf(files: Files, folder: string): Promise<Record<string, unknown>> {
  const tree: Record<string, unknown> = {};
  for (const name of (await files.readdir(folder)).toSorted()) {
    const inside = path.posix.join(folder, name);
    tree[name] = (await files.stat(inside)).isDirectory() ? await treeOf(files, inside) : (await files.readFile(inside, 'utf8')).slice(0, 12);
  }
  return tree;
}

const LARGE = 70_000;

type Step =
  | { do: 'write'; at: string; text: string; isNew: boolean }
  | { do: 'mkdir'; at: string; recursive: boolean }
  | { do: 'rm'; at: string; recursive: boolean; force: boolean }
  | { do: 'rename' | 'link' | 'copy'; at: string; to: string };

async function take(files: Files, root: string, step: Step): Promise<string> {
  const at = path.posix.join(root, step.at);
  try {
    if (step.do === 'write') await files.writeFile(at, step.text, { flag: step.isNew ? 'wx' : 'w' });
    if (step.do === 'mkdir') await files.mkdir(at, step);
    if (step.do === 'rm') await files.rm(at, step);
    if (step.do === 'rename') await files.rename(at, path.posix.join(root, step.to));
    if (step.do === 'link') await files.link(at, path.posix.join(root, step.to));
    if (step.do === 'copy') await files.copyFile(at, path.posix.join(root, step.to));
    return 'done';
  } catch (error) {
    return String((error as { code: string }).code).replace('ERR_FS_', '');
  }
}

const name = fc.constantFrom('a', 'b', 'c');
const place = fc.array(name, { minLength: 1, maxLength: 3 }).map((names) => names.join('/'));
const text = fc.tuple(fc.string({ minLength: 1, maxLength: 8 }), fc.boolean()).map(([start, isLarge]) => (isLarge ? start.padEnd(LARGE, '.') : start));
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('write' as const), at: place, text, isNew: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('mkdir' as const), at: place, recursive: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('rm' as const), at: place, recursive: fc.boolean(), force: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constantFrom('rename' as const, 'link' as const, 'copy' as const), at: place, to: place }) },
);

/** What one of these returns depends on the order in which a system looks for problems. */
const OTHER_ORDER = new Set(['EPERM', 'EINVAL', 'EISDIR', 'ENOTDIR', 'ENOTEMPTY']);

/** On Windows it is the same whether a folder is missing or a file is in its place. */
const known = (result: string) => (process.platform === 'win32' && result === 'ENOTDIR' ? 'ENOENT' : result);

describe('files in the page', () => {
  let folder = '';

  beforeEach(async () => {
    folder = await nodeFiles.mkdtemp(path.join(os.tmpdir(), 'phone-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await nodeFiles.rm(folder, { recursive: true, force: true });
  });

  /** Node deletes the target when somebody copies a folder over it. */
  const copy = async (from: string, to: string, mode?: number) => {
    if ((await nodeFiles.stat(from)).isDirectory()) throw Object.assign(new Error(), { code: 'EISDIR' });
    await nodeFiles.copyFile(from, to, mode);
  };
  /** Windows does not put a folder in the place of an empty one. All other systems do. */
  const rename = async (from: string, to: string) => {
    const [source, target] = await Promise.all([from, to].map((at) => nodeFiles.stat(at).catch(() => null)));
    if (source?.isDirectory() && target?.isDirectory() && from !== to) {
      if (to.startsWith(`${from}/`)) throw Object.assign(new Error(), { code: 'EINVAL' });
      await nodeFiles.rmdir(to);
    }
    await nodeFiles.rename(from, to);
  };
  /** Node's files. A link is a copy there, because nothing in the app writes into a file that exists. */
  const node = {
    ...nodeFiles,
    rename,
    copyFile: copy,
    link: (from: string, to: string) => copy(from, to, constants.COPYFILE_EXCL),
  } as unknown as Files;

  it('behave like those of Node, and are the same after a restart', async () => {
    let round = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 25 }), async (steps) => {
        round += 1;
        const root = path.join(folder, String(round));
        await nodeFiles.mkdir(root);
        const store = new TestStore();
        mountDisk(await PageDisk.open(store));
        for (const next of steps) {
          const [expected, actual] = [await take(node, root, next), await take(pageFiles, '/', next)];
          // Below a file there is nothing to delete, which Node calls a mistake.
          if (next.do === 'rm' && expected === 'ENOTDIR') continue;
          if (OTHER_ORDER.has(expected)) expect(actual).not.toBe('done');
          else expect(known(actual)).toBe(known(expected));
        }
        const tree = await treeOf(node, root);
        expect(await treeOf(pageFiles, '/')).toEqual(tree);
        mountDisk(await PageDisk.open(store));
        expect(await treeOf(pageFiles, '/')).toEqual(tree);
        // Nothing is left of what was deleted.
        await pageFiles.rm('/a', { recursive: true, force: true });
        await pageFiles.rm('/b', { recursive: true, force: true });
        await pageFiles.rm('/c', { recursive: true, force: true });
        expect([store.names.size, store.blobs.size]).toEqual([0, 0]);
      }),
      { numRuns: 300 },
    );
  });

  it('go on when the store is full', async () => {
    let round = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(step, fc.boolean()), { maxLength: 25 }), async (steps) => {
        round += 1;
        const root = path.join(folder, `full-${round}`);
        await nodeFiles.mkdir(root);
        const store = new TestStore();
        const disk = await PageDisk.open(store);
        mountDisk(disk);
        for (const [next, isFull] of steps) {
          store.fails = () => isFull;
          await take(node, root, next);
          await take(pageFiles, '/', next);
        }
        store.fails = () => false;
        expect(await treeOf(pageFiles, '/')).toEqual(await treeOf(node, root));
        // Whatever is there after a restart can be read, and nothing else is kept.
        mountDisk(await PageDisk.open(store));
        await treeOf(pageFiles, '/');
        for (const entry of ['/a', '/b', '/c']) await pageFiles.rm(entry, { recursive: true, force: true });
        expect([store.names.size, store.blobs.size]).toEqual([0, 0]);
      }),
      { numRuns: 300 },
    );
  });

  it('keep the older version when there is no room for the next', async () => {
    const store = new TestStore();
    const disk = await PageDisk.open(store);
    mountDisk(disk);
    await pageFiles.writeFile('/project.json', 'old');
    expect(disk.hasLoose).toBe(false);
    store.fails = () => true;
    await pageFiles.writeFile('/new.tmp', 'new');
    await pageFiles.rename('/new.tmp', '/project.json');
    expect(await pageFiles.readFile('/project.json', 'utf8')).toBe('new');
    expect(disk.hasLoose).toBe(true);
    mountDisk(await PageDisk.open(store));
    expect(await pageFiles.readFile('/project.json', 'utf8')).toBe('old');
  });

  it('last until the page is closed where nothing can be stored', async () => {
    const disk = await PageDisk.open(null);
    mountDisk(disk);
    await pageFiles.mkdir('/a');
    await pageFiles.writeFile('/a/large', 'x'.repeat(LARGE));
    await pageFiles.link('/a/large', '/a/same');
    await pageFiles.rm('/a/large');
    expect((await pageFiles.readFile('/a/same')).length).toBe(LARGE);
    expect(disk.hasLoose).toBe(true);
  });

  it('are read and written in pieces', async () => {
    mountDisk(await PageDisk.open(new TestStore()));
    const samples = Uint8Array.from({ length: 2_500_000 }, (_, index) => index % 251);
    const output = await pageFiles.open('/sound', 'w');
    for (let at = 0; at < samples.length; at += 400_000) {
      const block = samples.slice(at, at + 400_000);
      await output.write(block);
      // What was handed over must not change any more.
      block.fill(0);
    }
    await output.close();
    const input = await pageFiles.open('/sound');
    expect(await input.stat()).toEqual({ size: samples.length });
    const first = new Uint8Array(1_000_000);
    expect((await input.read(first)).bytesRead).toBe(first.length);
    expect(Buffer.compare(first, samples.subarray(0, first.length))).toBe(0);
    const middle = new Uint8Array(10);
    expect((await input.read(middle, 2, 5, 251)).bytesRead).toBe(5);
    expect([...middle]).toEqual([0, 0, 0, 1, 2, 3, 4, 0, 0, 0]);
    const rest = new Uint8Array(2_000_000);
    expect((await input.read(rest)).bytesRead).toBe(1_500_000);
    expect(Buffer.compare(rest.subarray(0, 1_500_000), samples.subarray(first.length))).toBe(0);
    expect((await input.read(rest)).bytesRead).toBe(0);
  });

  it('can be used by a worker', async () => {
    const disk = await PageDisk.open(null);
    const remote: RemoteDisk = new RemoteDisk((request) => {
      void answer(disk, structuredClone(request)).then((reply) => remote.receive(structuredClone(reply)));
    });
    mountDisk(remote);
    await pageFiles.mkdir('/a/b', { recursive: true });
    await Promise.all(['x', 'y', 'z'].map((name) => pageFiles.writeFile(`/a/b/${name}`, name)));
    expect(await treeOf(pageFiles, '/')).toEqual({ a: { b: { x: 'x', y: 'y', z: 'z' } } });
    expect(new TextDecoder().decode(await toBytes(await disk.read('/a/b/y')))).toBe('y');
    await expect(pageFiles.readFile('/nothing')).rejects.toMatchObject({ code: 'ENOENT', message: 'ENOENT: /nothing' });
  });
});

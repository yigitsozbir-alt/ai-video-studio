import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failed, film } from '../support/chat.ts';
import { temporaryDirectory } from '../support/media.ts';

/** Shared Drive files on their way to a film that is made in a chat. */

interface Shared {
  content?: Buffer;
  /** Ways in which Drive says no. */
  status?: number;
  isPage?: boolean;
  /** Bytes after which the connection breaks, once. */
  breaksAt?: number;
}

let root: string;
let folder: string;
let remove: () => Promise<void>;
let drive: Server;
const files = new Map<string, Shared & { title: string }>();
const requests: string[] = [];

beforeEach(async () => {
  ({ directory: root, remove } = await temporaryDirectory('shared'));
  folder = path.join(root, 'çekimler');
  files.clear();
  requests.length = 0;
  drive = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://drive.test');
    const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0);
    requests.push(`${request.method} ${searchParams.get('id')} ${from}`);
    const file = files.get(searchParams.get('id')!);
    if (pathname !== '/download' || !file || file.status) return response.writeHead(file?.status ?? 404).end();
    if (file.isPage) return response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>Too many people</h1>');
    const content = file.content!.subarray(from);
    response.writeHead(from > 0 ? 206 : 200, { 'content-type': 'video/mp4', 'content-length': content.length });
    if (file.breaksAt === undefined) return response.end(content);
    response.write(content.subarray(0, file.breaksAt));
    delete file.breaksAt;
    // Some systems lose what was not read yet when a connection breaks.
    const hasArrived = async () => expect((await stat(path.join(folder, `${file.title}.part`))).size).toBeGreaterThan(0);
    void vi.waitFor(hasArrived, { timeout: 10_000, interval: 10 }).finally(() => response.destroy());
  });
  await new Promise<void>((resolve) => drive.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('GOOGLE_DOWNLOAD_URL', `http://127.0.0.1:${(drive.address() as AddressInfo).port}`);
  vi.stubEnv('GOOGLE_RETRY_DELAY', '1');
});
afterEach(async () => {
  drive.closeAllConnections();
  await new Promise((resolve) => drive.close(resolve));
  await remove();
  vi.unstubAllEnvs();
});

/** Writes a list down the way the connector to Drive answers. */
async function list(...entries: Array<{ id: string; title: string; mimeType?: string } & Shared>): Promise<string> {
  const listed = entries.map(({ id, title, mimeType = 'video/mp4', ...file }) => {
    files.set(id, { title, ...file });
    return { id, title, mimeType, ...(file.content && { fileSize: String(file.content.length) }) };
  });
  const name = path.join(root, `list-${entries[0]!.id}.json`);
  await writeFile(name, JSON.stringify({ files: listed }));
  return name;
}
const bytes = (count: number, value: number) => Buffer.alloc(count, value);

describe('shared files', () => {
  it('arrive complete and under names of their own', async () => {
    const lists = [
      await list(
        { id: 'a', title: 'IMG_1.MOV', content: bytes(300_000, 1), breaksAt: 100_000 },
        { id: 'b', title: 'img_1.mov', content: bytes(20, 2) },
        { id: 'c', title: 'Sahil / akşam', content: bytes(30, 3) },
        { id: 'long', title: `${'Uzun '.repeat(60)}ad.mp4`, content: bytes(50, 5) },
        { id: 'empty', title: 'boş.mp4', content: bytes(0, 0) },
        { id: 'folder', title: 'Eski', mimeType: 'application/vnd.google-apps.folder' },
      ),
      // The second page names one of them again.
      await list({ id: 'd', title: 'Şarkı.mp3', mimeType: 'audio/mpeg', content: bytes(40, 4) }, { id: 'b', title: 'img_1.mov', content: bytes(20, 2) }),
    ];
    const output = await film(['fetch', ...lists, folder]);
    expect(output).toContain(`All 6 files are in ${folder}`);
    const names = ['IMG_1.MOV', 'Sahil - akşam.mp4', 'img_1 (2).mov', 'Şarkı.mp3', `${'Uzun '.repeat(20)}.mp4`, 'boş.mp4'];
    expect(new Set(await readdir(folder))).toEqual(new Set([...names, '.drive.json']));
    const contents = await Promise.all(names.map((name) => readFile(path.join(folder, name))));
    expect(contents.map(({ length, 0: first }) => [length, first])).toEqual([[300_000, 1], [30, 3], [20, 2], [40, 4], [50, 5], [0, undefined]]);
    // The long one goes on where it broke off. Nothing was asked of Drive but to read.
    expect(requests.filter((request) => request.startsWith('GET a '))).toEqual(['GET a 0', expect.stringMatching(/^GET a [1-9]/)]);
    expect(requests.every((request) => request.startsWith('GET '))).toBe(true);

    requests.length = 0;
    await film(['fetch', ...lists, folder]);
    expect(requests).toEqual([]);
  });

  it('that do not arrive are named with the reason', async () => {
    const entries = await list(
      { id: 'ok', title: 'var.mp4', content: bytes(10, 1) },
      { id: 'private', title: 'özel.mp4', status: 403 },
      { id: 'gone', title: 'silinmiş.mp4', status: 404 },
      { id: 'page', title: 'çok istenmiş.mp4', isPage: true },
      { id: 'broken', title: 'arızalı.mp4', status: 500 },
    );
    const output = await failed(['fetch', entries, folder]);
    expect(output).toContain('4 of 5 files did not arrive:');
    expect(output).toMatch(/^özel\.mp4: Drive does not give this file to everybody who has the link$/m);
    expect(output).toMatch(/^silinmiş\.mp4: Drive has no such file, or it is not shared/m);
    expect(output).toMatch(/^çok istenmiş\.mp4: Drive answered with a page instead of the file\./m);
    expect(output).toMatch(/^arızalı\.mp4: Drive answered with status 500$/m);
    expect(new Set(await readdir(folder))).toEqual(new Set(['var.mp4', '.drive.json']));
    // Only what may get better is tried again.
    expect(requests.filter((request) => request.includes('broken'))).toHaveLength(4);
    expect(requests.filter((request) => request.includes('private'))).toHaveLength(1);
  });

  it('cannot be fetched where the network does not allow it, and that is said', async () => {
    vi.stubEnv('GOOGLE_DOWNLOAD_URL', 'http://drive.invalid');
    const output = await failed(['fetch', await list({ id: 'a', title: 'a.mp4', content: bytes(5, 1) }), folder]);
    expect(output).toContain('This computer cannot reach drive.invalid. Its network has to allow that host first');
  });

  it('need a list with footage in it', async () => {
    await mkdir(folder);
    expect(await failed(['fetch', folder])).toMatch(/^Name one or more lists of files/);
    const documents = await list({ id: 'x', title: 'Notlar', mimeType: 'application/vnd.google-apps.document' });
    expect(await failed(['fetch', documents, folder])).toBe('The lists name no videos, photos or sounds.\n');
  });
});

import { mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listDirectory, readJson, remove, writeJson } from '../../src/server/files.ts';
import { sharp } from '../../src/server/sharp.ts';
import { emptyTrash, removeFolder } from '../../src/server/trash.ts';
import { temporaryDirectory } from '../support/media.ts';

/** Easy everywhere but on Windows, which neither replaces nor deletes a file that is open. */

let root: string;
let clean: () => Promise<void>;
beforeAll(async () => {
  ({ directory: root, remove: clean } = await temporaryDirectory('files'));
});
afterAll(() => clean());

describe('a record', () => {
  const recordOf = (version: number) => ({ version, text: 'a'.repeat(50_000) });

  it('can be replaced while many are reading it, and nobody ever gets half of it', async () => {
    const file = path.join(root, 'busy.json');
    await writeJson(file, recordOf(0));
    const seen = new Set<number>();
    let isDone = false;
    const readers = Array.from({ length: 8 }, async () => {
      while (!isDone) {
        seen.add((await readJson<{ version: number }>(file))!.version);
        // Pages ask again and again, but not without a break. On Windows the file would never be free.
        await sleep(Math.random() * 40);
      }
    });
    for (let version = 1; version <= 100; version += 1) await writeJson(file, recordOf(version));
    isDone = true;
    await Promise.all(readers);
    expect(await readJson(file)).toEqual(recordOf(100));
    expect(seen.size).toBeGreaterThan(3);
    // Nothing temporary stays behind.
    expect(await listDirectory(root)).toEqual(['busy.json']);
  });

  it('is replaced as soon as whoever has it open is through', async () => {
    const file = path.join(root, 'open.json');
    await writeJson(file, recordOf(1));
    const reader = await open(file);
    const written = writeJson(file, recordOf(2));
    await sleep(200);
    expect(JSON.parse(await reader.readFile('utf8'))).toEqual(recordOf(1));
    await reader.close();
    await written;
    expect(await readJson(file)).toEqual(recordOf(2));
  });
});

describe('a folder', () => {
  it('can be deleted right after its pictures were read', async () => {
    const folder = path.join(root, 'pictures');
    await mkdir(folder);
    for (const name of ['one.webp', 'two.jpg', 'three.png', 'four.avif', 'five.tif']) {
      const file = path.join(folder, name);
      await sharp({ create: { width: 400, height: 300, channels: 3, background: '#808080' } }).toFile(file);
      expect((await sharp(file).metadata()).width).toBe(400);
      expect(await sharp(file).resize(40).raw().toBuffer()).toHaveLength(40 * 30 * 3);
    }
    const before = performance.now();
    await remove(folder);
    expect(performance.now() - before).toBeLessThan(3000);
    expect(await listDirectory(root)).not.toContain('pictures');
    // Nothing is wrong when there is nothing to delete.
    await remove(folder);
  });

  it.each(['moved away', 'deleted where it is'])('is %s for good while others are still writing into it', async (way) => {
    const data = path.join(root, way);
    vi.stubEnv('DATA_DIR', data);
    await mkdir(data);
    // Where a file has the name of the trash, nothing can be moved there.
    if (way !== 'moved away') await writeFile(path.join(data, 'trash'), '');
    const folder = path.join(data, 'busy');
    for (let round = 0; round < 5; round += 1) {
      await mkdir(path.join(folder, 'inside'), { recursive: true });
      let written = 0;
      const writers = Array.from({ length: 4 }, async (_, writer) => {
        for (let number = 0; ; number += 1) {
          await writeFile(path.join(folder, 'inside', `${writer}-${number}`), 'a');
          written += 1;
          await sleep(Math.random() * 4);
        }
      });
      const ends = Promise.allSettled(writers);
      await vi.waitFor(() => expect(written).toBeGreaterThan(40));
      await removeFolder(folder);
      expect((await ends).map(({ status }) => status)).toEqual(Array(4).fill('rejected'));
      expect(await listDirectory(data)).toEqual(['trash']);
      if (way === 'moved away') expect(await listDirectory(path.join(data, 'trash'))).toEqual([]);
    }
    // Nothing is wrong when somebody else was faster.
    await removeFolder(folder);
  });

  it('that was being deleted when the server stopped is deleted afterwards', async () => {
    vi.stubEnv('DATA_DIR', path.join(root, 'data'));
    await mkdir(path.join(root, 'data/trash/half/inside'), { recursive: true });
    await writeFile(path.join(root, 'data/trash/half/inside/video.mp4'), 'a');
    await emptyTrash();
    expect(await listDirectory(path.join(root, 'data/trash'))).toEqual([]);
  });
});

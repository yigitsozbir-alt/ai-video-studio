import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressOf } from '../../../src/phone/addresses.ts';
import { disk, mountDisk, toBytes } from '../../../src/phone/disk/disk.ts';
import { GrowingFile } from '../../../src/phone/disk/growing-file.ts';
import { PageDisk } from '../../../src/phone/disk/page-disk.ts';
import { givePartsOfFiles } from '../../../src/phone/parts-of-files.ts';
import { stopWatchingBlobs, TestStore, watchBlobs } from '../../support/store.ts';

/** Large files, which are written and read in parts. */

const MIB = 1024 * 1024;

let store: TestStore;

beforeEach(async () => {
  watchBlobs();
  store = new TestStore();
  mountDisk(await PageDisk.open(store));
  await disk().makeFolder('/data');
});

afterEach(() => {
  expect(store.mistakes).toBe(0);
  stopWatchingBlobs();
  vi.unstubAllGlobals();
});

const contents = async (file: string) => toBytes(await disk().read(file));
const noise = (length: number, seed: number) => Uint8Array.from({ length }, (_, index) => (index * 31 + seed * 17 + (index >> 8)) & 255);

describe('a file that is made of others', () => {
  const place = fc.nat(300_000);
  const bytes = fc.integer({ min: 0, max: 100_000 }).map((length) => noise(length, length));
  const parts = fc.array(fc.oneof(bytes, fc.record({ file: fc.constantFrom('/data/large', '/data/small', '/data/made'), one: place, other: place })), { maxLength: 6 });

  it('has what is asked for, also after a restart and without the others', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(parts, { minLength: 1, maxLength: 4 }), async (versions) => {
        const files = new Map([['/data/large', noise(250_000, 1)], ['/data/small', noise(900, 2)], ['/data/made', noise(0, 0)]]);
        for (const [file, contents] of files) await disk().write(file, contents);
        for (const version of versions) {
          const wanted = version.map((part) => {
            if (part instanceof Uint8Array) return part;
            const [from, until] = [part.one, part.other].toSorted((a, b) => a - b) as [number, number];
            return { file: part.file, from, until };
          });
          const expected = Buffer.concat(wanted.map((part) => (part instanceof Uint8Array ? part : files.get(part.file)!.subarray(part.from, part.until))));
          await disk().compose('/data/made', wanted);
          files.set('/data/made', new Uint8Array(expected));
        }
        await disk().remove('/data/large');
        await disk().remove('/data/small');
        const made = files.get('/data/made')!;
        expect(Buffer.compare(await contents('/data/made'), made)).toBe(0);
        mountDisk(await PageDisk.open(store));
        expect((await disk().stat('/data/made')).size).toBe(made.length);
        expect(Buffer.compare(await contents('/data/made'), made)).toBe(0);
        await disk().remove('/data/made');
        expect(store.blobs.size).toBe(0);
      }),
      { numRuns: 150 },
    );
  });

  it('is not there when something is missing', async () => {
    await expect(disk().compose('/data/made', [noise(100_000, 1), { file: '/data/nothing', from: 0, until: 5 }])).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await disk().list('/data')).toEqual([]);
    expect(store.blobs.size).toBe(0);
  });
});

describe('a file that grows', () => {
  it('ends up like one that was written at once', async () => {
    const steps = fc.array(fc.record({ length: fc.integer({ min: 0, max: 400 }), back: fc.nat(900) }), { maxLength: 30 });
    await fc.assert(
      fc.asyncProperty(steps, async (all) => {
        const file = new GrowingFile('/data/film.mp4');
        let expected = new Uint8Array();
        for (const [index, { length, back }] of all.entries()) {
          const data = noise(length, index);
          // Some of it goes over what is there, as the places of the pictures do at the end of a film.
          const position = index % 3 === 2 ? Math.max(0, expected.length - back) : expected.length;
          const next = new Uint8Array(Math.max(expected.length, position + length));
          next.set(expected);
          next.set(data, position);
          expected = next;
          await file.write(data, position);
          expect(file.size).toBe(expected.length);
        }
        await file.finish();
        expect(await contents('/data/film.mp4')).toEqual(expected);
      }),
      { numRuns: 60 },
    );
  });

  it('puts every piece on the disk, and only the film is left of them', async () => {
    const file = new GrowingFile('/data/film.mp4');
    const pieces = [5, 5, 5, 5].map((size, index) => noise(size * MIB, index));
    for (const piece of pieces) await file.write(piece);
    expect(await disk().list('/data')).toHaveLength(2);
    // The table of contents of a film is only known in the end.
    const table = noise(100_000, 7);
    await file.write(table, 32);
    pieces[0]!.set(table, 32);
    await file.finish();
    expect((await disk().list('/data')).map(({ name }) => name)).toEqual(['film.mp4']);
    mountDisk(await PageDisk.open(store));
    const whole = await contents('/data/film.mp4');
    expect(whole).toHaveLength(20 * MIB);
    expect(pieces.every((piece, index) => Buffer.compare(whole.subarray(index * 5 * MIB, (index + 1) * 5 * MIB), piece) === 0)).toBe(true);
  });

  it('keeps what it got, even if the memory is used for something else afterwards', async () => {
    const file = new GrowingFile('/data/film.mp4');
    const memory = noise(100, 1);
    await file.write(memory);
    memory.fill(0);
    await file.write(memory.subarray(0, 10), 20);
    memory.fill(9);
    await file.finish();
    const expected = noise(100, 1).fill(0, 20, 30);
    expect(await contents('/data/film.mp4')).toEqual(expected);
  });

  it('leaves nothing behind when it is given up, and has no holes', async () => {
    const file = new GrowingFile('/data/film.mp4');
    await file.write(noise(9 * MIB, 0));
    await expect(file.write(noise(1, 0), 10 * MIB)).rejects.toThrow(/hole/);
    await file.abandon();
    expect(await disk().list('/data')).toEqual([]);
    expect(store.blobs.size).toBe(0);
  });
});

describe('parts of a file', () => {
  const bytes = noise(1000, 5);
  let others: ReturnType<typeof vi.fn>;
  let address: string;

  beforeEach(async () => {
    others = vi.fn(async () => new Response('from elsewhere'));
    vi.stubGlobal('fetch', others);
    givePartsOfFiles();
    await disk().write('/data/video.mp4', bytes);
    address = await addressOf('/data/video.mp4', 'video/mp4');
  });

  const ask = (range: string) => fetch(address, { headers: { Range: range } });

  it.each([
    ['bytes=0-99', 0, 100],
    ['bytes=250-', 250, 1000],
    ['bytes=900-5000', 900, 1000],
    ['bytes=999-999', 999, 1000],
  ])('%s', async (range, from, until) => {
    const response = await ask(range);
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe(`bytes ${from}-${until - 1}/1000`);
    expect(response.headers.get('Content-Length')).toBe(String(until - from));
    expect(response.headers.get('Content-Type')).toBe('video/mp4');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.subarray(from, until));
    expect(others).not.toHaveBeenCalled();
  });

  it('says so when there is nothing left to read', async () => {
    const response = await ask('bytes=1000-');
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */1000');
  });

  it('leaves everything else to the browser', async () => {
    await fetch(address);
    await fetch('https://example.com/video.mp4', { headers: { Range: 'bytes=0-99' } });
    await fetch(new Request('https://example.com/'));
    expect(others).toHaveBeenCalledTimes(3);
  });

  it('gives nothing to somebody who has stopped waiting', async () => {
    await expect(fetch(address, { headers: { Range: 'bytes=0-99' }, signal: AbortSignal.abort() })).rejects.toThrow();
  });
});

import type * as server from '../../../../server/google/download.ts';
import { HOST } from '../../../../core/host.ts';
import { hasErrorCode, HttpError } from '../../../../server/errors.ts';
import { backoff, driveGet, unreachable } from '../../../../server/google/api.ts';
import { getMedia } from '../../../../server/google/drive.ts';
import { mapLimited } from '../../../../server/parallel.ts';
import { DRIVE_PART } from '../../../../site/protocol.ts';
import { awake } from '../../../awake.ts';
import { disk } from '../../../disk/disk.ts';
import { whenVisible } from '../../../foreground.ts';

/**
 * Brings a file from Drive to the phone. Google gives files to no page of
 * another site, so they come through the site of this one, in parts that it can
 * send. Whatever has arrived goes to the disk. So the size of a file never
 * matters for memory, and nothing comes twice when the page was closed.
 */

/** Parts on their way at the same time. One after the other, most of the time would go into waiting. */
const AT_ONCE = 3;
/** Milliseconds without any data. */
const IDLE = 45_000;
const MOST_FAILURES = 4;

interface Part {
  from: number;
  until: number;
}

export const transferDriveFile: typeof server.transferDriveFile = (credential, reference, target, { signal, onProgress }) =>
  awake(async () => {
    const { file, size } = await getMedia(credential, reference, signal);
    // Pieces of what somebody has replaced in Drive since then would not fit.
    const folder = `${target}.part-${size}-${Date.parse(file.modifiedTime ?? '') || 0}`;
    await removeOthers(target, folder);
    await disk().makeFolder(folder, true);
    const missing = missingIn(await piecesIn(folder), size);
    let left = missing.reduce((sum, { from, until }) => sum + until - from, 0);
    // The site counts what it sends, and is told once how much that will be.
    let isCounted = false;
    const over = new AbortController();
    const either = AbortSignal.any([signal, over.signal]);

    /** Resolves with what has arrived, also when the connection breaks in the middle. */
    const receive = async ({ from, until }: Part): Promise<{ bytes: Uint8Array<ArrayBuffer>; problem: unknown }> => {
      const connection = new AbortController();
      const giveUp = () => connection.abort(new Error('Nothing has come for a while'));
      let timer = setTimeout(giveUp, IDLE);
      const bytes = new Uint8Array(until - from);
      let length = 0;
      let problem: unknown = null;
      try {
        const response = await driveGet(credential, `files/${file.id}`, {
          query: { alt: 'media', from: `${from}`, until: `${until}`, size: `${size}`, total: isCounted ? undefined : `${left}` },
          resourceKeys: [{ id: file.id, resourceKey: file.resourceKey ?? null }],
          signal: AbortSignal.any([either, connection.signal]),
        });
        isCounted = true;
        const reader = response.body!.getReader();
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          clearTimeout(timer);
          timer = setTimeout(giveUp, IDLE);
          bytes.set(next.value, length);
          length += next.value.length;
          left -= next.value.length;
          onProgress((size - left) / size);
        }
        if (length < bytes.length) problem = new Error('The answer has ended too early');
      } catch (error) {
        problem = error;
      }
      clearTimeout(timer);
      return { bytes: length < bytes.length ? bytes.slice(0, length) : bytes, problem };
    };

    const bring = async ({ from, until }: Part): Promise<void> => {
      let position = from;
      let failures = 0;
      while (position < until) {
        await whenVisible(either);
        const { bytes, problem } = await receive({ from: position, until });
        either.throwIfAborted();
        if (bytes.length > 0) await keep(`${folder}/${nameOf(position)}`, bytes);
        position += bytes.length;
        if (problem === null) continue;
        if (problem instanceof HttpError && problem.code !== 'google_unreachable') throw problem;
        console.warn(`The connection broke after ${position} of ${size} bytes:`, problem);
        failures = bytes.length > 0 ? 1 : failures + 1;
        if (failures >= MOST_FAILURES) throw unreachable();
        await backoff(failures - 1, either);
      }
    };

    try {
      // The others wait until the site has agreed to the first one.
      const [first, ...others] = missing;
      if (first) await bring(first);
      await mapLimited(others, AT_ONCE, bring);
    } finally {
      over.abort();
    }
    const pieces = await piecesIn(folder);
    await disk().compose(target, pieces.map(({ name, from, until }) => ({ file: name, from: 0, until: until - from })));
    await disk().remove(folder, true);
    return { size };
  });

async function keep(piece: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  try {
    await disk().write(piece, bytes, { mustLast: true });
  } catch (error) {
    throw hasErrorCode(error, 'ENOSPC') ? noRoom() : error;
  }
}

/** In the order of their places in the file. */
const nameOf = (position: number) => String(position).padStart(14, '0');

const namesIn = async (folder: string) => (await disk().list(folder)).map(({ name }) => name).toSorted();

/** What has arrived so far, in order. */
async function piecesIn(folder: string): Promise<Array<Part & { name: string }>> {
  const names = await namesIn(folder);
  return Promise.all(
    names.map(async (position) => {
      const name = `${folder}/${position}`;
      const from = Number(position);
      return { name, from, until: from + (await disk().stat(name)).size };
    }),
  );
}

/** What is not there yet, in parts that the site can send. */
function missingIn(pieces: Part[], size: number): Part[] {
  const parts: Part[] = [];
  let at = 0;
  for (const piece of [...pieces, { from: size, until: size }]) {
    for (; at < piece.from; at += DRIVE_PART) parts.push({ from: at, until: Math.min(at + DRIVE_PART, piece.from) });
    at = piece.until;
  }
  return parts;
}

async function removeOthers(target: string, folder: string): Promise<void> {
  const around = target.slice(0, target.lastIndexOf('/'));
  for (const name of await namesIn(around)) {
    const other = `${around}/${name}`;
    if (other.startsWith(`${target}.part`) && other !== folder) await disk().remove(other, true);
  }
}

const noRoom = () => new HttpError(507, 'disk_full', HOST.words.isFull);

export const requireSpace: typeof server.requireSpace = async (_directory, bytes) => {
  const { quota, usage } = (await navigator.storage?.estimate?.().catch(() => null)) ?? {};
  if (quota !== undefined && usage !== undefined && quota - usage < bytes) throw noRoom();
};

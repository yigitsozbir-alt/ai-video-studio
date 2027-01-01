import type * as server from '../../../../server/google/download.ts';
import type { DriveReference } from '../../../../core/drive.ts';
import { HOST } from '../../../../core/host.ts';
import { hasErrorCode, HttpError } from '../../../../server/errors.ts';
import { backoff, downloadAddress, explainFailure, unreachable, type DriveCredential } from '../../../../server/google/api.ts';
import { getMedia } from '../../../../server/google/drive.ts';
import { awake } from '../../../awake.ts';
import { disk, type Excerpt } from '../../../disk/disk.ts';
import { whenVisible } from '../../../foreground.ts';

/**
 * Brings a file from Drive to the phone. It comes straight from Google, and
 * goes to the disk piece by piece. So its size never matters for memory, and
 * what is there already is not fetched again when the page was closed.
 */

/** Bytes that stay in memory before they go to the disk. */
const PIECE = 8 * 1024 * 1024;
/** Bytes of one request. Safari takes in all that comes, however slowly the page reads it. */
const MOST_AT_ONCE = 64 * 1024 * 1024;
/** Milliseconds without any data. */
const IDLE = 45_000;
const MOST_FAILURES = 6;

export const transferDriveFile: typeof server.transferDriveFile = (credential, reference, target, { signal, onProgress }) =>
  awake(async () => {
    const { file, size } = await getMedia(credential, reference, signal);
    const address = downloadAddress({ id: file.id, resourceKey: file.resourceKey ?? null });
    // Pieces of what somebody has replaced in Drive since then would not fit.
    const folder = `${target}.part-${size}-${Date.parse(file.modifiedTime ?? '') || 0}`;
    await removeOthers(target, folder);
    await disk().makeFolder(folder, true);
    const pieces = await piecesIn(folder);
    let position = pieces.reduce((sum, { until }) => sum + until, 0);
    let failures = 0;
    while (position < size) {
      const before = position;
      try {
        await whenVisible(signal);
        await receive(address, { from: position, until: Math.min(size, position + MOST_AT_ONCE), size }, {
          signal,
          onArrived: (bytes) => onProgress((before + bytes) / size),
          keep: async (bytes) => {
            const piece = `${folder}/${nameOf(position)}`;
            await disk().write(piece, bytes, { mustLast: true });
            pieces.push({ file: piece, from: 0, until: bytes.length });
            position += bytes.length;
          },
        });
      } catch (error) {
        signal.throwIfAborted();
        if (hasErrorCode(error, 'ENOSPC')) throw noRoom();
        if (error instanceof HttpError) throw error;
        console.warn(`The connection to Google broke after ${position} of ${size} bytes:`, error);
        failures = position > before ? 1 : failures + 1;
        if (failures >= MOST_FAILURES) throw unreachable();
        await backoff(failures - 1, signal);
        if (position === before) await findReason(credential, reference, signal);
      }
    }
    await disk().compose(target, pieces);
    await disk().remove(folder, true);
    return { size };
  });

/** In the order of their places in the file. */
const nameOf = (position: number) => String(position).padStart(14, '0');

const namesIn = async (folder: string) => (await disk().list(folder)).map(({ name }) => name).toSorted();

/** What has arrived before the page was closed, as far as nothing is missing in between. */
async function piecesIn(folder: string): Promise<Excerpt[]> {
  const pieces: Excerpt[] = [];
  let position = 0;
  for (const name of await namesIn(folder)) {
    if (name !== nameOf(position)) break;
    const file = `${folder}/${name}`;
    const { size } = await disk().stat(file);
    pieces.push({ file, from: 0, until: size });
    position += size;
  }
  return pieces;
}

async function removeOthers(target: string, folder: string): Promise<void> {
  const around = target.slice(0, target.lastIndexOf('/'));
  for (const name of await namesIn(around)) {
    const other = `${around}/${name}`;
    if (other.startsWith(`${target}.part`) && other !== folder) await disk().remove(other, true);
  }
}

interface Reception {
  signal: AbortSignal;
  /** Called with all bytes that have come through this connection. */
  onArrived: (bytes: number) => void;
  keep: (bytes: Uint8Array<ArrayBuffer>) => Promise<void>;
}

interface Part {
  from: number;
  until: number;
  /** Of the whole file. */
  size: number;
}

async function receive(address: URL, part: Part, { signal, onArrived, keep }: Reception): Promise<void> {
  const connection = new AbortController();
  const stop = () => connection.abort(signal.reason);
  signal.addEventListener('abort', stop);
  const giveUp = () => connection.abort(new Error('Nothing has come from Google for a while'));
  let timer = setTimeout(giveUp, IDLE);

  let fresh: Array<Uint8Array<ArrayBuffer>> = [];
  let freshSize = 0;
  const put = async () => {
    if (freshSize === 0) return;
    const bytes = new Uint8Array(freshSize);
    let at = 0;
    for (const chunk of fresh) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    [fresh, freshSize] = [[], 0];
    await keep(bytes);
  };

  let arrived = 0;
  try {
    const response = await fetch(address, { signal: connection.signal, cache: 'no-store', headers: { range: `bytes=${part.from}-${part.until - 1}` } });
    const length = check(response, part);
    const reader = response.body!.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      clearTimeout(timer);
      arrived += next.value.length;
      onArrived(arrived);
      fresh.push(next.value);
      freshSize += next.value.length;
      if (freshSize >= PIECE) await put();
      timer = setTimeout(giveUp, IDLE);
    }
    if (arrived !== length) throw new Error(`Google sent ${arrived} bytes`);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    connection.abort();
    // A slow connection may never get as far as a whole piece before it breaks.
    if (!signal.aborted) await put();
  }
}

/** Returns how many bytes there should be. */
function check({ headers, status }: Response, { from, until, size }: Part): number {
  // Google shows a page when too many people have fetched a file.
  if (headers.get('content-type')?.startsWith('text/html')) throw explainFailure({ status: 403, reasons: ['downloadQuotaExceeded'], message: '' }, 'link');
  // All of it may come at once, whatever was asked for.
  const isAll = status === 200 && from === 0;
  if (status !== 206 && !isAll) throw new Error(`Google answered with ${status}`);
  const wanted = isAll ? size : until - from;
  if (Number(headers.get('content-length') ?? wanted) !== wanted) throw new HttpError(409, 'drive_file_changed', 'Dosya aktarılırken değişti. Yeniden deneyin.');
  return wanted;
}

/** All that a page learns from Google is that it did not work. The site finds out why. */
async function findReason(credential: DriveCredential, reference: DriveReference, signal: AbortSignal): Promise<void> {
  try {
    await getMedia(credential, reference, signal);
  } catch (error) {
    // The phone has no connection at all. That mostly passes.
    if (!(error instanceof HttpError) || error.code !== 'google_unreachable') throw error;
  }
}

const noRoom = () => new HttpError(507, 'disk_full', HOST.words.isFull);

export const requireSpace: typeof server.requireSpace = async (_directory, bytes) => {
  const { quota, usage } = (await navigator.storage?.estimate?.().catch(() => null)) ?? {};
  if (quota !== undefined && usage !== undefined && quota - usage < bytes) throw noRoom();
};

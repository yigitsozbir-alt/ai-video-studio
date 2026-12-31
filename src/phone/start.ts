import { resumeWork } from '../server/resume.ts';
import { emptyTrash } from '../server/trash.ts';
import { mountDisk } from './disk/disk.ts';
import { IndexedDbStore } from './disk/indexed-db.ts';
import { PageDisk } from './disk/page-disk.ts';
import { givePartsOfFiles } from './parts-of-files.ts';

export type Start =
  | { state: 'starting' }
  /** Another page has the app open. Two at once would write over each other’s files. */
  | { state: 'elsewhere' }
  /** The browser cannot work with videos. */
  | { state: 'unsupported' }
  /** `isLasting` tells whether everything is still there the next time. */
  | { state: 'ready'; isLasting: () => boolean };

const NAME = 'ai-video-studio';

const canWorkWithVideos = () =>
  ['VideoDecoder', 'VideoEncoder', 'OffscreenCanvas', 'Worker', 'indexedDB'].every((name) => name in globalThis) && 'withResolvers' in Promise;

/** Opens the storage of the app and goes on with what was being done. With `isForced` the other page has to stop. */
export async function start(isForced: boolean): Promise<Start> {
  if (!canWorkWithVideos()) return { state: 'unsupported' };
  if (!(await isAlone(isForced))) return { state: 'elsewhere' };
  const store = await IndexedDbStore.open(NAME).catch((error: unknown) => {
    console.warn('Nothing can be stored here:', error);
    return null;
  });
  const disk = await PageDisk.open(store);
  mountDisk(disk);
  givePartsOfFiles();
  // Otherwise the browser may delete everything when it needs room.
  void navigator.storage?.persist?.().catch(() => {});
  resumeWork().catch((error: unknown) => console.error('Could not go on with interrupted work:', error));
  emptyTrash().catch((error: unknown) => console.warn('Could not empty the trash:', error));
  return { state: 'ready', isLasting: () => !disk.hasLoose };
}

/** Milliseconds for which a page that is just being left may still keep the app. */
const PATIENCE = 1500;

/** Keeps the app for this page as long as it is open. */
function isAlone(isForced: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    if (!navigator.locks) {
      resolve(true);
      return;
    }
    let isMine = false;
    navigator.locks
      .request(NAME, isForced ? { steal: true } : { signal: AbortSignal.timeout(PATIENCE) }, () => {
        isMine = true;
        resolve(true);
        return new Promise(() => {});
      })
      .catch((error: unknown) => {
        if (isMine) {
          console.warn('Another page has taken over, so this one must not touch the files any more:', error);
          window.location.reload();
        } else if (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name)) {
          resolve(false);
        } else {
          // Some frames may not ask for locks at all.
          console.warn('There are no locks here:', error);
          resolve(true);
        }
      });
  });
}

import { resumeWork } from '../server/resume.ts';
import { emptyTrash } from '../server/trash.ts';
import { mountDisk } from './disk/disk.ts';
import { IndexedDbStore } from './disk/indexed-db.ts';
import { PageDisk } from './disk/page-disk.ts';
import { setTimeout as sleep } from './node/timers.ts';
import { givePartsOfFiles } from './parts-of-files.ts';

export type Start =
  | { state: 'starting' }
  /** Another page has the app open. Two at once would write over each other’s files. */
  | { state: 'elsewhere' }
  /** The browser cannot work with videos. */
  | { state: 'unsupported' }
  /** `details` are not for everybody, but help to find out why. */
  | { state: 'failed'; details: string }
  /** `isLasting` tells whether everything is still there the next time. */
  | { state: 'ready'; isLasting: () => boolean };

const NAME = 'ai-video-studio';

const canWorkWithVideos = () =>
  ['VideoDecoder', 'VideoEncoder', 'OffscreenCanvas', 'Worker', 'indexedDB'].every((name) => name in globalThis) && 'withResolvers' in Promise;

/** Milliseconds after which something must be wrong. */
const TOO_LONG = 20_000;

/** Opens the storage of the app and goes on with what was being done. With `isForced` the other page has to stop. */
export function start(isForced: boolean, tell: (start: Start) => void): void {
  let step = 'nothing';
  const timer = setTimeout(() => {
    console.error(`The app does not start. It is still waiting for ${step}.`);
    tell({ state: 'failed', details: `Waiting for ${step}` });
  }, TOO_LONG);
  open(isForced, (next) => (step = next))
    .catch((error: unknown): Start => {
      console.error('The app could not start:', error);
      return { state: 'failed', details: String(error) };
    })
    .then((result) => {
      clearTimeout(timer);
      tell(result);
    });
}

async function open(isForced: boolean, waitFor: (step: string) => void): Promise<Start> {
  if (!canWorkWithVideos()) return { state: 'unsupported' };
  waitFor('the other pages');
  if (!(await isAlone(isForced))) return { state: 'elsewhere' };
  waitFor('the storage');
  const store = await IndexedDbStore.open(NAME);
  waitFor('the files');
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
async function isAlone(isForced: boolean): Promise<boolean> {
  if (!navigator.locks) return true;
  // Waiting in line with a time limit would be simpler, but Safari can forget to answer when the time is over.
  for (const began = performance.now(); !(await takeApp(isForced)); await sleep(100)) {
    if (performance.now() - began > PATIENCE) return false;
  }
  return true;
}

function takeApp(isForced: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    let isMine = false;
    let isLeaving = false;
    navigator.locks
      .request(NAME, isForced ? { steal: true } : { ifAvailable: true }, (lock) => {
        isMine = lock !== null;
        resolve(isMine);
        if (!isMine) return undefined;
        window.addEventListener('pagehide', () => (isLeaving = true));
        // The browser had put the page aside, and others may have used the files since.
        window.addEventListener('pageshow', ({ persisted }) => persisted && window.location.reload());
        return new Promise(() => {});
      })
      .catch((error: unknown) => {
        if (!isMine) {
          // Some frames may not ask for locks at all.
          console.warn('There are no locks here:', error);
          resolve(true);
        } else if (!isLeaving) {
          console.warn('Another page has taken over, so this one must not touch the files any more:', error);
          window.location.reload();
        }
      });
  });
}

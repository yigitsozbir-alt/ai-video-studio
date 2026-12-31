import { useSyncExternalStore } from 'react';

/** What the app needs of Next.js to move between its pages. The address is kept behind a #, so any server can give out the page. */

const read = () => window.location.hash.slice(1) || '/';

function listen(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export const useAddress = (): string => useSyncExternalStore(listen, read);

export function go(address: string): void {
  if (address === read()) return;
  window.location.hash = address;
  window.scrollTo(0, 0);
}

const router = {
  push: go,
  replace(address: string) {
    window.history.replaceState(null, '', `#${address}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    window.scrollTo(0, 0);
  },
};

export const useRouter = () => router;

import { disk, toBlob } from './disk/disk.ts';

/**
 * Pictures, players and `fetch` need an address for every file. A server gives
 * them one. Here the browser makes one up for the file in its storage.
 */

export interface Addressed {
  blob: Blob;
  /** What the file is called when somebody saves it. */
  name: string;
}

interface Given extends Addressed {
  file: string;
  url: string;
}

const byFile = new Map<string, Promise<Given>>();
const byUrl = new Map<string, Given>();

/** Always the same for a file. What is in a file never changes here, a new version gets a new name. */
export async function addressOf(file: string, contentType: string, name = ''): Promise<string> {
  let given = byFile.get(file);
  if (!given) {
    given = make(file, contentType, name);
    byFile.set(file, given);
    given.catch(() => byFile.delete(file));
  }
  return (await given).url;
}

async function make(file: string, contentType: string, name: string): Promise<Given> {
  const contents = toBlob(await disk().read(file));
  // The same file with a type. Nothing is copied.
  const blob = contents.slice(0, contents.size, contentType);
  const given = { file, url: URL.createObjectURL(blob), blob, name };
  byUrl.set(given.url, given);
  return given;
}

/** What is at an address from here. Null for all others. */
export const fileAt = (url: string): Addressed | null => byUrl.get(url) ?? null;

/** Takes back the addresses of files that were deleted. Otherwise the browser would keep the files. */
export async function forgetDeleted(): Promise<void> {
  for (const { file, url } of [...byUrl.values()]) {
    const isThere = await disk().stat(file).then(
      () => true,
      () => false,
    );
    if (isThere) continue;
    byUrl.delete(url);
    byFile.delete(file);
    URL.revokeObjectURL(url);
  }
}

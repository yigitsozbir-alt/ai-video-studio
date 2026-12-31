import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { putInPlace } from '../server/files.ts';

/**
 * The export runs the composition in a browser of its own, from a bundle made
 * by Remotion. Bundles are named after the code they contain: an unchanged
 * composition is never bundled twice and a changed one is never missed.
 */

const root = path.resolve(import.meta.dirname, '../..');
const bundles = path.join(root, '.remotion');

/** Changes with everything that draws. */
export async function compositionFingerprint(): Promise<string> {
  const hash = createHash('sha256');
  for (const folder of ['src/core', 'src/remotion']) {
    for (const name of (await readdir(path.join(root, folder))).toSorted()) {
      hash.update(`${folder}/${name}\0`).update(await readFile(path.join(root, folder, name)));
    }
  }
  // Remotion, the effects and the fonts.
  hash.update(await readFile(path.join(root, 'package-lock.json')));
  return hash.digest('hex').slice(0, 16);
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

/** Returns the folder of an up-to-date bundle, creating it when needed. */
export async function ensureBundle(onProgress: (percent: number) => void = () => {}): Promise<string> {
  const target = path.join(bundles, await compositionFingerprint());
  if (await exists(path.join(target, 'index.html'))) return target;

  const { bundle } = await import('@remotion/bundler');
  await mkdir(bundles, { recursive: true });
  const temporary = await mkdtemp(path.join(bundles, 'new-'));
  try {
    await bundle({
      entryPoint: path.join(root, 'src/remotion/index.tsx'),
      rootDir: root,
      outDir: temporary,
      publicDir: null,
      onProgress,
    });
    try {
      await putInPlace(temporary, target);
    } catch (error) {
      // Another process may have finished the same bundle in the meantime.
      if (!(await exists(path.join(target, 'index.html')))) throw error;
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  await removeOldBundles(target);
  return target;
}

/** Leaves recent ones alone, because another process may still be using them. */
async function removeOldBundles(current: string): Promise<void> {
  const oldest = Date.now() - 60 * 60 * 1000;
  for (const name of await readdir(bundles)) {
    const folder = path.join(bundles, name);
    if (folder !== current && (await stat(folder)).mtimeMs < oldest) await rm(folder, { recursive: true, force: true });
  }
}

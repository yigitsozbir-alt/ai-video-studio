import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** The tests run against the build, so an old one would test yesterday's code. */
export default async function checkBuild(): Promise<void> {
  const built = await stat('.next/BUILD_ID').catch(() => null);
  if (!built) throw new Error('Nothing is built yet. Run "npm run build" first.');
  for (const name of await readdir('src', { recursive: true })) {
    const file = path.join('src', name);
    const { mtimeMs } = await stat(file);
    if (mtimeMs > built.mtimeMs) throw new Error(`${file} is newer than the build. Run "npm run build" again.`);
  }
}

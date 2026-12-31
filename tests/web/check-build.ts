import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** The tests run against the built page, so an old one would test yesterday's code. */
export default async function checkBuild(): Promise<void> {
  const built = await stat('web/dist/index.html').catch(() => null);
  if (!built) throw new Error('The page is not built yet. Run "npm run build:web" first.');
  const sources = [...(await readdir('src', { recursive: true })).map((name) => path.join('src', name)), ...(await readdir('web')).map((name) => path.join('web', name))];
  for (const file of sources) {
    const found = await stat(file);
    if (found.isFile() && found.mtimeMs > built.mtimeMs) throw new Error(`${file} is newer than the page. Run "npm run build:web" again.`);
  }
}

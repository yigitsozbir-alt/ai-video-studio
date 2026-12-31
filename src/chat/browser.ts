import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Chrome Headless Shell that Playwright already installed, if there is one, as
 * in the cloud machines of Claude Code. Otherwise exports fetch their own.
 */
export function installedHeadlessShell(): string | undefined {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.env.RENDER_BROWSER_EXECUTABLE) return process.env.RENDER_BROWSER_EXECUTABLE;
  if (!root || !existsSync(root)) return undefined;
  for (const name of readdirSync(root).toSorted().toReversed()) {
    const file = path.join(root, name, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(file)) return file;
  }
  return undefined;
}

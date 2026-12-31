import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Chrome Headless Shell that Playwright already installed, if there is one, so
 * tests need no second download. Otherwise exports fetch their own.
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

/** Process ids of the browsers that this process has opened. */
export function openBrowsers(): number[] {
  const list = `Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }`;
  const [program, ...options] = process.platform === 'win32' ? ['powershell', '-NoProfile', '-Command', list] : ['ps', '-eo', 'pid,ppid,args'];
  const processes = execFileSync(program!, options, { encoding: 'utf8' }).split(/\r?\n/);
  return processes
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((found) => found !== null && Number(found[2]) === process.pid && found[3]!.includes('--remote-debugging'))
    .map((found) => Number(found![1]));
}

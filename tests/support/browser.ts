import { execFileSync } from 'node:child_process';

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

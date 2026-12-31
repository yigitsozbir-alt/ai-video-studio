import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { temporaryDirectory } from '../support/media.ts';

/** Every server is a process of its own here, as it is in life. */

const MODULE = path.resolve('src/server/claim.ts');
/** Milliseconds. Much shorter than in life. */
const TIMES = { beat: 50, silence: 600 };

let root: string;
let remove: () => Promise<void>;
let data: string;
const running: ChildProcess[] = [];

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('claim'));
});
afterAll(() => remove());
beforeEach(async () => {
  data = path.join(root, String(running.length), 'data');
  await mkdir(path.dirname(data));
});
afterEach(() => running.forEach((server) => server.kill('SIGKILL')));

interface Started {
  server: ChildProcess;
  /** Milliseconds until it knew. */
  waited: number;
  isMine: boolean;
  /** What it told its owner so far. */
  errors: () => string;
}

/** Starts a server and waits until it knows whether the folder is its own. It ends on SIGTERM like Next.js. */
async function start(): Promise<Started> {
  const code = `
    process.on('SIGTERM', () => process.exit(0));
    const { claimDataFolder } = await import(${JSON.stringify(MODULE)});
    const isMine = await claimDataFolder(${JSON.stringify(TIMES)});
    process.send(isMine);
    if (isMine) setInterval(() => {}, 1000);
  `;
  const server = spawn(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, DATA_DIR: data },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  running.push(server);
  let errors = '';
  server.stderr!.on('data', (chunk: Buffer) => (errors += chunk.toString()));
  const before = performance.now();
  const [isMine] = (await once(server, 'message')) as [boolean];
  return { server, waited: performance.now() - before, isMine, errors: () => errors };
}

async function stop({ server }: Started, signal: NodeJS.Signals): Promise<void> {
  const ended = once(server, 'exit');
  server.kill(signal);
  await ended;
}

const note = () => path.join(data, 'server.json');

describe('a data folder', () => {
  it('belongs to one server at a time', async () => {
    const first = await start();
    expect(first.isMine).toBe(true);
    const second = await start();
    expect(second.isMine).toBe(false);
    expect(second.errors()).toContain(`Bu veri klasörünü başka bir sunucu kullanıyor: ${data}`);
    expect(first.server.exitCode).toBeNull();

    await stop(first, 'SIGTERM');
    expect(await readdir(data)).toEqual([]);
    expect((await start()).isMine).toBe(true);
  });

  it('is taken over at once after a crash', async () => {
    await stop(await start(), 'SIGKILL');
    const next = await start();
    expect(next.isMine).toBe(true);
    expect(next.waited).toBeLessThan(TIMES.silence);
  });

  it('is taken over from another computer only when that one is silent', async () => {
    const claim = JSON.stringify({ id: 'other', pid: 1, host: 'another computer' });
    await mkdir(data);
    await writeFile(note(), claim);
    const touching = setInterval(() => void utimes(note(), new Date(), new Date()), TIMES.beat);
    expect((await start()).isMine).toBe(false);
    clearInterval(touching);
    expect(await readFile(note(), 'utf8')).toBe(claim);

    const next = await start();
    expect(next.isMine).toBe(true);
    expect(next.waited).toBeGreaterThan(TIMES.silence);
  });

  it('can be used again after a power cut left an empty note', async () => {
    await mkdir(data);
    await writeFile(note(), '');
    expect((await start()).isMine).toBe(true);
  });

  it('is given up by a server that was asleep while another one took over', async () => {
    const first = await start();
    const ended = once(first.server, 'exit');
    first.server.kill('SIGSTOP');
    await writeFile(note(), JSON.stringify({ id: 'other', pid: 1, host: 'another computer' }));
    first.server.kill('SIGCONT');
    expect(await ended).toEqual([1, null]);
    expect(first.errors()).toContain('başka bir sunucu kullanıyor');
    // What it leaves behind belongs to the other one.
    expect(await readFile(note(), 'utf8')).toContain('other');
  });
});

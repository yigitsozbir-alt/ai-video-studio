import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { temporaryDirectory } from '../support/media.ts';

/** Every server is a process of its own here, as it is in life. */

const MODULE = pathToFileURL('src/server/claim.ts').href;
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

/** Starts a server and waits until it knows whether the folder is its own. */
async function start(): Promise<Started> {
  const code = `
    process.on('message', () => process.exit(0));
    const { claimDataFolder } = await import(${JSON.stringify(MODULE)});
    const before = performance.now();
    const isMine = await claimDataFolder(${JSON.stringify(TIMES)});
    process.send({ isMine, waited: performance.now() - before });
  `;
  const server = spawn(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, DATA_DIR: data },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  running.push(server);
  let errors = '';
  server.stderr!.on('data', (chunk: Buffer) => (errors += chunk.toString()));
  const [answer] = (await once(server, 'message')) as [Pick<Started, 'isMine' | 'waited'>];
  return { server, ...answer, errors: () => errors };
}

/** Lets it end like Next.js does. Windows has no signal for that, so it gets a message. */
async function stop({ server }: Started): Promise<void> {
  const ended = once(server, 'exit');
  server.send('stop');
  await ended;
}

async function crash({ server }: Started): Promise<void> {
  const ended = once(server, 'exit');
  server.kill('SIGKILL');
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

    await stop(first);
    expect(await readdir(data)).toEqual([]);
    expect((await start()).isMine).toBe(true);
  });

  it('is taken over at once after a crash', async () => {
    await crash(await start());
    const next = await start();
    expect(next.isMine).toBe(true);
    expect(next.waited).toBeLessThan(TIMES.silence);
  });

  it.runIf(process.platform === 'linux')('is taken over at once although nobody has noticed the crash', async () => {
    // The parent never asks how its child ended, so the number of that stays taken.
    const code = `
      const { claimDataFolder } = await import(${JSON.stringify(MODULE)});
      await claimDataFolder(${JSON.stringify(TIMES)});
      console.log(process.pid);
      setInterval(() => {}, 1000);
    `;
    const parent = spawn('sh', ['-c', '"$0" "$@" & exec sleep 60', process.execPath, '--input-type=module', '-e', code], {
      ...{ env: { ...process.env, DATA_DIR: data }, stdio: ['ignore', 'pipe', 'ignore'] },
    });
    running.push(parent);
    const pid = Number(await once(parent.stdout!, 'data'));
    process.kill(pid, 'SIGKILL');
    const next = await start();
    expect(next.isMine).toBe(true);
    expect(next.waited).toBeLessThan(TIMES.silence);
    expect(process.kill(pid, 0)).toBe(true);
  });

  it('is taken over from another computer only when that one is silent', async () => {
    const claim = JSON.stringify({ id: 'other', pid: 1, host: 'another computer' });
    await mkdir(data);
    await writeFile(note(), claim);
    const touching = setInterval(() => void utimes(note(), new Date(), new Date()).catch(() => {}), TIMES.beat);
    onTestFinished(() => clearInterval(touching));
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
    await writeFile(note(), JSON.stringify({ id: 'other', pid: 1, host: 'another computer' }));
    expect(await ended).toEqual([1, null]);
    expect(first.errors()).toContain('başka bir sunucu kullanıyor');
    // What it leaves behind belongs to the other one.
    expect(await readFile(note(), 'utf8')).toContain('other');
  });
});

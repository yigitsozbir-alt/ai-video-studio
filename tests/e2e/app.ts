import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test as base, type Download, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import type { ProjectDocument } from '../../src/core/document.ts';
import type { StoredProject } from '../../src/core/project.ts';
import { installedHeadlessShell } from '../support/browser.ts';
import { FakeClaude } from '../support/claude.ts';
import { FakeGoogle } from '../support/google.ts';
import { decodeBarcode, makeVideo, temporaryDirectory } from '../support/media.ts';

export { expect };

/** The app as somebody would run it, with stand-ins for the services of Anthropic and Google. */
export class App {
  readonly url: string;
  readonly claude: FakeClaude;
  readonly google: FakeGoogle;
  /** For the files of the tests. */
  readonly folder: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #remove: () => Promise<void>;
  #server: ChildProcess | null = null;
  #output = '';

  private constructor(url: string, claude: FakeClaude, google: FakeGoogle, env: NodeJS.ProcessEnv, folder: string, remove: () => Promise<void>) {
    this.url = url;
    this.claude = claude;
    this.google = google;
    this.folder = folder;
    this.#env = env;
    this.#remove = remove;
  }

  static async start(): Promise<App> {
    const { directory, remove } = await temporaryDirectory('e2e');
    const claude = await FakeClaude.start({ turn: () => [] });
    const google = new FakeGoogle();
    const env = {
      ...process.env,
      ...claude.env,
      ...(await google.start()),
      ...{ NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', ANTHROPIC_AUTH_TOKEN: '' },
      ...{ DATA_DIR: path.join(directory, 'data'), SPEECH_MODEL: 'off', RENDER_BROWSER_EXECUTABLE: installedHeadlessShell() },
    } as NodeJS.ProcessEnv;
    const app = new App(`http://localhost:${await freePort()}`, claude, google, env, directory, remove);
    await app.startServer();
    return app;
  }

  async stop(): Promise<void> {
    await this.stopServer('SIGTERM');
    await this.claude.stop();
    await this.google.stop();
    await this.#remove();
  }

  async startServer(): Promise<void> {
    const { port } = new URL(this.url);
    const server = spawn('node_modules/.bin/next', ['start', '-p', port], { env: this.#env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.#server = server;
    for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk: Buffer) => (this.#output += chunk.toString()));
    for (let attempt = 0; attempt < 300; attempt += 1) {
      if (await fetch(`${this.url}/api/claude`).then(({ ok }) => ok, () => false)) return;
      if (server.exitCode !== null) break;
      await sleep(100);
    }
    throw new Error(`The app did not start:\n${this.#output}`);
  }

  /** With SIGKILL it ends the way it does in a power cut. */
  async stopServer(signal: 'SIGTERM' | 'SIGKILL' = 'SIGKILL'): Promise<void> {
    const server = this.#server;
    this.#server = null;
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = once(server, 'exit');
    server.kill(signal);
    await Promise.race([exited, sleep(10_000).then(() => server.kill('SIGKILL'))]);
    await exited;
  }

  /** A video whose frames say which file and which frame they are. */
  video(name: string, options: Parameters<typeof makeVideo>[1]): Promise<string> {
    return makeVideo(path.join(this.folder, name), options);
  }

  async openProject(projectId: string): Promise<StoredProject> {
    const response = await fetch(`${this.url}/api/projects/${projectId}`);
    return ((await response.json()) as { project: StoredProject }).project;
  }

  async documentOf(projectId: string): Promise<ProjectDocument> {
    return (await this.openProject(projectId)).document;
  }
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

interface Fixtures {
  /** Collects what goes wrong inside of the page. A test fails when there is something. */
  problems: string[];
}

export const test = base.extend<Fixtures, { app: App }>({
  app: [
    async ({}, provide) => {
      const app = await App.start();
      await provide(app);
      await app.stop();
    },
    { scope: 'worker', timeout: 60_000 },
  ],
  baseURL: async ({ app }, provide) => provide(app.url),
  problems: [
    async ({ page }, provide) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(String(error)));
      page.on('console', (message) => {
        // The browser itself reports every failed request, also those that a test wants to fail.
        if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) problems.push(message.text());
      });
      await provide(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/* ------------------------------------------------------------------ */
/* Using the app                                                       */
/* ------------------------------------------------------------------ */

/** With a finger where there is a touch screen, otherwise with the mouse. */
export async function press(target: Locator): Promise<void> {
  const hasTouch = await target.page().evaluate(() => navigator.maxTouchPoints > 0);
  await (hasTouch ? target.tap() : target.click());
}

/** Chooses files in the picker that a button opens. */
export async function choose(button: Locator, files: string[]): Promise<void> {
  const [chooser] = await Promise.all([button.page().waitForEvent('filechooser'), press(button)]);
  await chooser.setFiles(files);
}

export const button = (page: Page, name: string | RegExp): Locator =>
  page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true });

/** What the AI is doing, in the words of the page. */
export const activity = (page: Page): Locator => page.getByRole('region', { name: 'İlerleme' }).getByRole('status');

/** The id of the project that the page shows. */
export async function projectOf(page: Page): Promise<string> {
  await page.waitForURL(/\/projects\/[^/]+/);
  return /\/projects\/([^/?#]+)/.exec(page.url())![1]!;
}

/** Saves what a click downloads and returns the path. */
export async function download(app: App, link: Locator): Promise<{ file: string; name: string }> {
  const [saved] = (await Promise.all([link.page().waitForEvent('download'), press(link)])) as [Download, void];
  const file = path.join(app.folder, `download-${Date.now()}${path.extname(saved.suggestedFilename())}`);
  await saved.saveAs(file);
  return { file, name: saved.suggestedFilename() };
}

/** Reads the bar code of what a part of the page shows right now. `rotate`: degrees that put it upright. */
export async function readPicture(target: Locator, { rotate = 0 } = {}): Promise<string> {
  const picture = await target.screenshot({ animations: 'disabled' });
  return decodeBarcode(rotate === 0 ? picture : await sharp(picture).rotate(rotate).png().toBuffer());
}

/** The picture of the film in the editor. */
export const previewOf = (page: Page): Locator => page.getByRole('region', { name: 'Önizleme' }).locator('.__remotion-player');

export const range = (id: number, from: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${id}:${from + index}`);

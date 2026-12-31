import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test as base, type Download, type Locator, type Page } from '@playwright/test';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import type { Asset } from '../../src/core/asset.ts';
import { isMediaClip, type ProjectDocument } from '../../src/core/document.ts';
import type { StoredProject } from '../../src/core/project.ts';
import { sharp } from '../../src/server/sharp.ts';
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

  /** What the server has written so far. */
  get output(): string {
    return this.#output;
  }

  async stop(): Promise<void> {
    await this.stopServer('SIGTERM');
    await this.claude.stop();
    await this.google.stop();
    await this.#remove();
  }

  async startServer(): Promise<void> {
    const { port } = new URL(this.url);
    const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', port], {
      env: this.#env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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

  async openProject(projectId: string): Promise<{ project: StoredProject; assets: Asset[] }> {
    const response = await fetch(`${this.url}/api/projects/${projectId}`);
    return (await response.json()) as { project: StoredProject; assets: Asset[] };
  }

  async documentOf(projectId: string): Promise<ProjectDocument> {
    return (await this.openProject(projectId)).project.document;
  }

  /** Saves another timeline, the way a second window would. */
  async change(projectId: string, change: (document: ProjectDocument, assets: Asset[]) => ProjectDocument): Promise<void> {
    const { project, assets } = await this.openProject(projectId);
    const body = JSON.stringify({ document: change(project.document, assets), baseRevision: project.revision });
    const { status } = await fetch(`${this.url}/api/projects/${projectId}`, { method: 'PUT', body });
    expect(status).toBe(200);
  }

  /**
   * What lies on the tracks of the saved timeline, from top to bottom. For example
   * `bir.mp4 30+60 (15)`: from frame 30 on, 60 frames, beginning with frame 15 of the file.
   */
  async outline(projectId: string): Promise<string[][]> {
    const { project, assets } = await this.openProject(projectId);
    const nameOf = (id: string) => assets.find((asset) => asset.id === id)?.name ?? '?';
    return project.document.tracks
      .filter(({ clips }) => clips.length > 0)
      .map(({ clips }) =>
        clips.map((clip) => {
          const place = `${clip.start}+${clip.duration}`;
          return isMediaClip(clip) ? `${nameOf(clip.assetId)} ${place} (${clip.sourceStart})` : `${clip.text} ${place}`;
        }),
      );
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

/** What is no problem of the page. */
const EXPECTED = [
  // Requests that a test wants to fail. The second and third come from what reads the videos.
  /^Failed to load resource/,
  /^Retrying failed fetch/,
  /^Error while reading response stream/,
  // Safari, about requests that end because the page is left, and about what only other browsers know.
  /^Fetch API cannot load .* due to access control checks/,
  /^Viewport argument key "interactive-widget" not recognized/,
  // Safari on a Mac, about the buttons of its own player.
  /^Button failed to load, iconName = /,
];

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
    async ({ page, app }, provide, testInfo) => {
      const problems: string[] = [];
      const { length } = app.output;
      const note = (problem: string) => {
        if (!EXPECTED.some((one) => one.test(problem))) problems.push(problem);
      };
      page.on('pageerror', (error) => note(String(error)));
      page.on('console', (message) => {
        if (message.type() === 'error') note(message.text());
      });
      await provide(problems);
      // Nobody can look at the logs of another computer.
      if (testInfo.status !== testInfo.expectedStatus) console.info(`The app said:\n${app.output.slice(length)}`);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/* ------------------------------------------------------------------ */
/* Using the app                                                       */
/* ------------------------------------------------------------------ */

/** A door that stays closed until the test has seen what it wanted to see. */
export function door() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

export const isPhone = (page: Page): Promise<boolean> => page.evaluate(() => matchMedia('(pointer: coarse)').matches);

/** With a finger on a phone, otherwise with the mouse. */
export async function press(target: Locator): Promise<void> {
  await ((await isPhone(target.page())) ? target.tap() : target.click());
}

/** Chooses files in the picker that a button opens. */
export async function choose(button: Locator, files: string[]): Promise<void> {
  const [chooser] = await Promise.all([button.page().waitForEvent('filechooser'), press(button)]);
  await chooser.setFiles(files);
}

export const button = (page: Page, name: string | RegExp): Locator =>
  page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true });

/** What folds a part of the page in and out. */
export const fold = (page: Page, title: RegExp): Locator => page.locator('summary').filter({ hasText: title, visible: true });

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

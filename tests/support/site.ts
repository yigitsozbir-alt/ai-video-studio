import { setEnvironmentContext } from '@netlify/blobs';
import { BlobsServer } from '@netlify/blobs/server';
import type { Config } from '@netlify/functions';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as claude from '../../netlify/functions/claude.mts';
import * as claudeAnswer from '../../netlify/functions/claude-answer.mts';
import { temporaryDirectory } from './media.ts';

/** The functions of the site as Netlify runs them, with a store of their own. */

interface Served {
  default: (request: Request) => Promise<Response>;
  config: Config;
}

const FUNCTIONS: Served[] = [claude, claudeAnswer];

export const CODE = 'abcd-efgh-jkmn';

const listOf = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** Stars are all that our addresses need of what Netlify knows. */
const fits = (pattern: string, pathname: string) => new RegExp(`^${pattern.replaceAll('*', '.*')}$`).test(pathname);

export class Site {
  readonly url: string;
  /** What the functions have been asked, as “GET /claude”. */
  readonly requests: string[] = [];
  /** While this is set, nothing gets through to the site. */
  isUnreachable = false;
  /** Answers for addresses that are none of the functions. */
  others: (request: IncomingMessage, response: ServerResponse) => void = (_, response) => response.writeHead(404).end();
  readonly #server: Server;
  readonly #working = new Set<Promise<unknown>>();
  readonly #end: () => Promise<void>;

  private constructor(server: Server, end: () => Promise<void>) {
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    this.#server = server;
    this.#end = end;
    server.on('request', (request: IncomingMessage, response: ServerResponse) => this.answer(request, response));
  }

  /** The settings are those of this process while the site is there. */
  static async start(settings: Record<string, string>): Promise<Site> {
    const { directory, remove } = await temporaryDirectory('site');
    const blobs = new BlobsServer({ directory: path.join(directory, 'blobs'), token: 'test' });
    // The real store looks and writes in one step. This one could bring back what was deleted in between.
    const store = blobs as unknown as { handleRequest(request: Request): Promise<Response> };
    const answer = store.handleRequest.bind(blobs);
    let last: Promise<unknown> = Promise.resolve();
    store.handleRequest = (request) => {
      if (request.method === 'GET') return answer(request);
      const done = last.then(() => answer(request));
      last = done.catch(() => {});
      return done;
    };
    const { port } = await blobs.start();
    const address = `http://127.0.0.1:${port}`;
    setEnvironmentContext({ edgeURL: address, uncachedEdgeURL: address, siteID: 'test-site', token: 'test' });
    const before = new Map(Object.keys({ APP_CODE: '', ...settings }).map((name) => [name, process.env[name]]));
    Object.assign(process.env, { APP_CODE: CODE, ...settings });

    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return new Site(server, async () => {
      await blobs.stop();
      await remove();
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
  }

  /** Waits for everything that runs in the background. */
  async rest(): Promise<void> {
    while (this.#working.size > 0) await Promise.allSettled(this.#working);
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
    await this.rest();
    await this.#end();
  }

  answer(request: IncomingMessage, response: ServerResponse): void {
    this.#answer(request, response).catch((error: unknown) => {
      console.error('The test site could not answer:', error);
      response.destroy();
    });
  }

  async #answer(message: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.isUnreachable) {
      message.destroy();
      return;
    }
    const { pathname } = new URL(message.url!, this.url);
    const served = FUNCTIONS.find(({ config: { path: paths, excludedPath, method } }) => {
      const isHere = listOf<string>(paths).some((one) => fits(one, pathname)) && !listOf<string>(excludedPath).some((one) => fits(one, pathname));
      return isHere && (!method || listOf<string>(method).includes(message.method!));
    });
    if (!served) return this.others(message, response);
    this.requests.push(`${message.method} ${pathname}`);
    const chunks: Buffer[] = [];
    for await (const chunk of message) chunks.push(chunk as Buffer);
    const headers = Object.entries(message.headers).map(([name, value]) => [name, String(value)] as [string, string]);
    const body = chunks.length > 0 ? Buffer.concat(chunks) : null;
    const work = served.default(new Request(new URL(message.url!, this.url), { method: message.method!, headers, body }));
    if (served.config.background) {
      this.#working.add(work);
      void work.finally(() => this.#working.delete(work));
      response.writeHead(202).end();
      return;
    }
    const answer = await work;
    // Netlify does not say how long an answer is.
    answer.headers.delete('content-length');
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    // Whoever goes away, the site or the page, takes the other one along.
    await pipeline(answer.body ?? [], response).catch(() => response.destroy());
  }
}

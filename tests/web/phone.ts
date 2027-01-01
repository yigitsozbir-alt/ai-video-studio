import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { usualAnswer, type Question, type Script, type Turn } from '../support/claude.ts';
import { makeVideo, temporaryDirectory } from '../support/media.ts';
import type { Site } from '../support/site.ts';
import { keepOutOfStatistics, LIMITS, openInClaude } from './in-claude.ts';

/** The page of `npm run build:web`, opened in Claude's app, with a test in the place of Claude. */

const PAGE = path.resolve(import.meta.dirname, '../../web/dist');
/** What the page may do on Netlify, and one more thing: the scripts of the test. */
const RULES = /Content-Security-Policy = "(.+)"/.exec(readFileSync(path.resolve(import.meta.dirname, '../../netlify.toml'), 'utf8'))![1]!.replace('script-src', "script-src 'nonce-test'");
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };

/** What Claude's app says when it does not answer a question. */
export class No extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export class Phone {
  readonly url: string;
  /** For the files of the test. */
  readonly folder: string;
  script: Script;
  /** Whether the page is opened in Claude's app, which offers more to it than a browser. */
  isInClaude = true;
  /** What asks Claude for the page where it is not. Otherwise its address only gives out files. */
  site: Site | null = null;
  /** Every question that was answered. */
  readonly questions: Question[] = [];
  readonly turns: Turn[] = [];
  /** How often the page itself was fetched. */
  visits = 0;
  /** Films that were handed over to the phone. */
  readonly saved: string[] = [];
  /** What scripts of the test told from inside of the page. */
  readonly said: string[] = [];
  /** Run before anything else of the page, after Claude's app has opened it. */
  readonly #scripts: string[] = [];
  #rules = RULES;
  readonly #server: Server;
  readonly #remove: () => Promise<void>;

  private constructor(server: Server, script: Script, folder: string, remove: () => Promise<void>) {
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    this.#server = server;
    this.script = script;
    this.folder = folder;
    this.#remove = remove;
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      this.#answer(request, response).catch((error: unknown) => {
        console.error('The test could not answer:', error);
        response.destroy();
      });
    });
  }

  static async start(script: Script): Promise<Phone> {
    const { directory, remove } = await temporaryDirectory('phone');
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return new Phone(server, script, directory, remove);
  }

  /** A video whose frames say which file and which frame they are. */
  video(name: string, options: Parameters<typeof makeVideo>[1]): Promise<string> {
    return makeVideo(path.join(this.folder, name), options);
  }

  /** Runs a function in every page that is opened from now on. It must not use anything from outside of it. */
  inject<Input>(work: (input: Input) => void, input: Input): void {
    this.#scripts.push(`(${work})(${JSON.stringify(input)});`);
  }

  /** Has what the page asks another server for come from the test. The site has to allow that server. */
  divert(from: string, to: string): void {
    if (!this.#rules.includes(` ${from}`)) throw new Error(`The page may not ask ${from}.`);
    this.#rules = this.#rules.replaceAll(from, to);
    this.inject(
      ([real, test]) => {
        const usual = window.fetch;
        window.fetch = (input, init) => usual(String(input).startsWith(real) ? String(input).replace(real, test) : input, init);
      },
      [from, to] as const,
    );
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
    await this.#remove();
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(request.url!, this.url);
    const send = (type: string, body: string | Buffer) =>
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': this.#rules, 'x-content-type-options': 'nosniff' }).end(body);
    if (pathname === '/test/claude') {
      const say = await this.#ask(await formIn(request)).catch((error: unknown) => {
        if (error instanceof No) return { code: error.code, message: 'As the test says.' };
        throw error;
      });
      send('application/json', JSON.stringify(say));
    } else if (pathname === '/test/saved' && request.method === 'GET') {
      send('text/plain', String(this.saved.length));
    } else if (pathname === '/test/saved') {
      const file = path.join(this.folder, `saved-${this.saved.length + 1}.mp4`);
      await writeFile(file, await contentsOf(request));
      this.saved.push(file);
      send('application/json', JSON.stringify({ text: searchParams.get('filename') }));
    } else if (pathname === '/test/said') {
      this.said.push((await contentsOf(request)).toString());
      send('text/plain', '');
    } else if (pathname.startsWith('/test/files/')) {
      send('application/octet-stream', await readFile(path.join(this.folder, path.basename(decodeURIComponent(pathname)))));
    } else if (this.site && /^\/claude(\/|$)/.test(pathname)) {
      this.site.answer(request, response);
    } else if (pathname === '/') {
      this.visits += 1;
      const page = await readFile(path.join(PAGE, 'index.html'), 'utf8');
      const scripts = [`(${keepOutOfStatistics})();`, ...(this.isInClaude ? [`(${openInClaude})(${JSON.stringify(LIMITS)});`] : []), ...this.#scripts];
      send(TYPES['.html']!, page.replace('<head>', () => `<head><script nonce="test">${scripts.join('\n')}</script>`));
    } else {
      const file = path.join(PAGE, path.normalize(pathname));
      const contents = await readFile(file).catch(() => null);
      if (contents) send(TYPES[path.extname(file)] ?? 'application/octet-stream', contents);
      else response.writeHead(404).end();
    }
  }

  /** As strict as Claude's app. */
  async #ask(form: FormData): Promise<{ text: string; truncated: boolean }> {
    const { turns } = JSON.parse(String(form.get('question'))) as { turns: Array<{ role: string; content: string }> };
    const isWhole = turns.every(({ role, content }) => ['user', 'assistant'].includes(role) && content.trim());
    if (!isWhole || turns[0]?.role !== 'user' || turns.at(-1)?.role !== 'user') throw new No('invalid_request');
    if (turns.reduce((sum, { content }) => sum + Buffer.byteLength(content), 0) > LIMITS.maxPromptBytes) throw new No('prompt_too_large');
    const files = form.getAll('pictures') as File[];
    if (files.length > LIMITS.images.maxCount || files.some(({ type, size }) => type !== 'image/jpeg' || size > LIMITS.images.maxInputBytes)) throw new No('image_rejected');
    const images = await Promise.all(files.map(async (file) => Buffer.from(await file.arrayBuffer())));

    const answer = (text: string) => ({ text, truncated: false });
    const [first, last] = [turns[0]!.content, turns.at(-1)!.content];
    if (first.startsWith('Answer with the word')) return answer('ready');
    if (first.includes('# How you work here')) {
      const turn: Turn = { text: last, pictures: images.length, images, number: turns.filter(({ role }) => role === 'assistant').length + 1 };
      this.turns.push(turn);
      const calls = await this.script.turn(turn);
      return answer(`Çekimlere baktım.\n\n\`\`\`json\n${JSON.stringify(calls, null, 2)}\n\`\`\``);
    }
    const [text = '', shape = ''] = last.split('Answer with one JSON value of this shape');
    const question: Question = { text, pictures: images.length, images, fields: [...shape.matchAll(/^ {2}(\w+): /gm)].map(([, name]) => name!) };
    this.questions.push(question);
    return answer(JSON.stringify((await this.script.ask?.(question)) ?? usualAnswer(question)));
  }
}

async function contentsOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const formIn = async (request: IncomingMessage): Promise<FormData> =>
  new Response(new Uint8Array(await contentsOf(request)), { headers: { 'content-type': request.headers['content-type']! } }).formData();

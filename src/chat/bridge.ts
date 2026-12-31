import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { listDirectory, readJson, writeInPlace, writeJson } from '../server/files.ts';
import { answerTo, REQUEST_FILE, type Answer, type Question } from './questions.ts';

/**
 * Stands where the API of Claude would be, so that a Claude who sits in a chat
 * can do the work. The app does not know the difference: each of its requests
 * is written down as a question and waits until somebody has answered it.
 *
 * The answers stay on disk. When the work has to start again, the app asks the
 * same questions once more and gets the same answers, so nobody has to think
 * about them twice.
 */

/** What is used of a request. */
interface Block {
  type: string;
  text?: string;
  source?: { data: string };
  id?: string;
  tool_use_id?: string;
  is_error?: boolean;
  content?: string | Block[];
}
interface Message {
  role: 'user' | 'assistant';
  content: string | Block[];
}
interface ApiRequest {
  model: string;
  stream?: boolean;
  system: Array<{ text: string }>;
  tools?: Array<{ name: string; description: string; input_schema: unknown }>;
  messages: Message[];
  output_config: { format?: { schema: { properties: Record<string, unknown> } } };
}

interface Asked {
  question: Question;
  /** Requests that wait for the answer. */
  waiting: number;
  /** The app has got the answer since this bridge was opened. */
  isDelivered: boolean;
}

export interface Bridge {
  address: string;
  /** Settings that bring the client of the API here. */
  env: Record<string, string>;
  close: () => Promise<void>;
}

/** Milliseconds between two looks for an answer. */
const POLL = 200;
/** Clients give up after five minutes of silence. */
const BEAT = 15_000;

/** What a question is about, by a field of its answer. */
const SUBJECTS: Record<string, { what: string; advice?: string }> = {
  recordings: { what: 'Which way is up?' },
  sheets: { what: 'Which way is up? A second look' },
  moments: { what: 'Watch a video' },
  photos: { what: 'Look at photos' },
  pictures: { what: 'Find the subject in pictures' },
  impression: {
    what: 'Watch the film as somebody who sees it for the first time',
    advice: 'Let a new helper answer this who knows nothing about the film. Whoever made it no longer sees what is unclear.',
  },
};

const hashOf = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const blocksOf = ({ content }: { content?: string | Block[] }): Block[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? []));

interface BridgeOptions {
  /** Holds the questions. */
  directory: string;
  /** Names the film. Only within the same one a conversation goes on where it stopped. */
  film: string;
  /** Gets the questions that somebody has to answer now. */
  onChange: (open: Question[]) => void;
  /** Milliseconds between two signs of life while there is no answer. */
  beat?: number;
}

export async function openBridge({ directory, film, onChange, beat = BEAT }: BridgeOptions): Promise<Bridge> {
  await mkdir(directory, { recursive: true });
  const desk = new Desk(directory, film, onChange);
  await desk.remember();
  const secret = randomUUID();
  const server = createServer((request, response) => {
    answer(request, response, { desk, secret, beat }).catch((error: unknown) => {
      console.error('Could not handle a request:', error);
      if (response.headersSent) response.destroy();
      else fail(response, 500, 'api_error', String(error));
    });
  });
  // Nobody else on this computer has a reason to come here, and other computers cannot.
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    address,
    env: { ANTHROPIC_BASE_URL: address, ANTHROPIC_API_KEY: secret, ANTHROPIC_AUTH_TOKEN: '' },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

interface Setup {
  desk: Desk;
  secret: string;
  beat: number;
}

async function answer(request: IncomingMessage, response: ServerResponse, { desk, secret, beat }: Setup): Promise<void> {
  // Whoever asked may be gone while something is written to them.
  response.on('error', () => {});
  const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (pathname === '/') return send(response, { pid: process.pid });
  if (request.headers.authorization !== `Bearer ${secret}`) return fail(response, 401, 'authentication_error', 'This is not the key of the bridge.');
  if (request.method === 'GET' && pathname.startsWith('/v1/models/')) {
    return send(response, { type: 'model', id: pathname.split('/').at(-1), display_name: 'Claude in a chat', created_at: '2026-01-01T00:00:00Z' });
  }
  if (request.method !== 'POST' || pathname !== '/v1/messages') return fail(response, 404, 'not_found_error', `There is no ${pathname} here.`);
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks);
  const body = JSON.parse(raw.toString()) as ApiRequest;
  const asked = await desk.ask(body, hashOf(raw));
  const reply = (body.stream ? streamed : plain)(response, body.model, asked.question);
  const pulse = setInterval(reply.beat, beat);
  const found = await desk.wait(asked, () => response.destroyed).finally(() => clearInterval(pulse));
  if (!found) return;
  reply.write(found);
  await new Promise<void>((resolve) => {
    response.once('close', resolve);
    response.end(resolve);
  });
  asked.isDelivered = response.writableFinished;
}

/** Keeps the questions. */
class Desk {
  readonly #directory: string;
  readonly #film: string;
  readonly #onChange: (open: Question[]) => void;
  /** By what was sent, so the same request finds its question again. */
  readonly #asked = new Map<string, Asked>();
  #count = 0;
  #writing: Promise<unknown> = Promise.resolve();

  constructor(directory: string, film: string, onChange: (open: Question[]) => void) {
    this.#directory = directory;
    this.#film = film;
    this.#onChange = onChange;
  }

  /** Reads the questions of earlier runs. */
  async remember(): Promise<void> {
    for (const name of (await listDirectory(this.#directory)).filter((entry) => /^\d+$/.test(entry)).toSorted((a, b) => Number(a) - Number(b))) {
      this.#count = Number(name);
      const stored = await readJson<Question & { key: string }>(path.join(this.#directory, name, 'question.json'));
      if (!stored) continue;
      const { key, ...question } = stored;
      // What was seen in a video stays true. A new film from the same footage has to be a new one.
      if (question.wants === 'calls' && question.film !== this.#film) continue;
      const found = await answerTo(question);
      if (!found || !('refusal' in found)) this.#asked.set(key, { question, waiting: 0, isDelivered: false });
    }
  }

  /** One after the other, because each needs a number of its own. */
  ask(body: ApiRequest, key: string): Promise<Asked> {
    const asked = this.#writing.then(async () => {
      const known = this.#asked.get(key);
      // A conversation goes on after a bad answer. A question with a fixed shape is asked again.
      if (known && (!known.isDelivered || known.question.wants === 'calls')) return known;
      const question = await this.#writeDown(body, key, known?.question ?? null);
      const next: Asked = { question, waiting: 0, isDelivered: false };
      this.#asked.set(key, next);
      return next;
    });
    this.#writing = asked.catch(() => {});
    return asked;
  }

  /** Null when nobody waits for the answer any more. */
  async wait(asked: Asked, isGone: () => boolean): Promise<Answer | null> {
    asked.waiting += 1;
    this.#changed();
    try {
      while (!isGone()) {
        const found = await answerTo(asked.question);
        if (found) return found;
        await sleep(POLL);
      }
      return null;
    } finally {
      asked.waiting -= 1;
      this.#changed();
    }
  }

  #changed(): void {
    const open = [...this.#asked.values()].filter(({ waiting }) => waiting > 0).map(({ question }) => question);
    this.#onChange(open.toSorted((a, b) => a.number - b.number));
  }

  /** `useless` is the same question when its answer was no good. */
  async #writeDown(body: ApiRequest, key: string, useless: Question | null): Promise<Question> {
    const number = (this.#count += 1);
    const directory = path.join(this.#directory, String(number).padStart(3, '0'));
    await mkdir(directory, { recursive: true });
    const format = body.output_config.format;
    const subject = format && Object.keys(format.schema.properties).map((field) => SUBJECTS[field]).find((known) => known);
    const lines = [`Instructions, unless you have read this file before: ${await this.#share('instructions', body.system.map(({ text }) => text).join('\n'), 'md')}`];
    let shape: string | null = null;
    if (format) {
      shape = await this.#share('shape', JSON.stringify(format.schema, null, 1), 'json');
      lines.push(`Shape of the answer, a JSON object: ${shape}`);
    } else {
      const tools = (body.tools ?? []).map(({ name, description, input_schema: input }) => `# ${name}\n\n${description}\n\nInput: ${JSON.stringify(input)}\n`);
      lines.push(
        `Tools, unless you have read this file before: ${await this.#share('tools', tools.join('\n'), 'md')}`,
        'The answer is one or more calls of tools, as JSON: [{"tool": "…", "input": {…}}]',
      );
      const earlier = numbersIn(body.messages);
      if (earlier.length > 0) lines.push(`This goes on from the questions ${earlier.join(', ')}. Their folders hold what was said before.`);
    }
    if (useless) lines.push(`This was asked before as question ${useless.number}, but the app could not use the answer. Compare it with the limits in the shape.`);

    const text: string[] = [];
    let pictures = 0;
    const write = async (block: Block): Promise<void> => {
      if (block.type === 'text') text.push(block.text ?? '');
      else if (block.type === 'image') {
        pictures += 1;
        const file = path.join(directory, `${String(pictures).padStart(2, '0')}.jpg`);
        await writeFile(file, Buffer.from(block.source!.data, 'base64'));
        text.push(`[picture: ${file}]`);
      } else if (block.type === 'tool_result') {
        text.push(`--- result of ${block.tool_use_id}${block.is_error ? ', which failed' : ''}`);
        for (const part of blocksOf(block)) await write(part);
      }
    };
    // Everything before the last message was asked already.
    for (const block of blocksOf(body.messages.at(-1)!)) await write(block);
    await writeFile(path.join(directory, REQUEST_FILE), `${[...lines, '', ...text].join('\n')}\n`);

    const question: Question = {
      ...{ number, film: this.#film, directory, pictures, shape, wants: format ? 'answer' : 'calls' },
      what: format ? (subject?.what ?? 'Answer a question') : 'Direct the film',
      about: (text.find((line) => line.trim()) ?? '').trim().split('\n')[0]!.slice(0, 160),
      advice: subject?.advice ?? null,
      tools: (body.tools ?? []).map(({ name }) => name),
    };
    await writeJson(path.join(directory, 'question.json'), { ...question, key });
    return question;
  }

  /** Writes a text down that many questions have in common, once. */
  async #share(name: string, text: string, extension: string): Promise<string> {
    const file = path.join(this.#directory, `${name}-${hashOf(text).slice(0, 8)}.${extension}`);
    const isThere = await access(file).then(() => true, () => false);
    if (!isThere) await writeInPlace(file, `${text}\n`);
    return file;
  }
}

/** Calls are named after the question that they answered. */
const callId = ({ number }: Question, index: number) => `toolu_${number}_${index}`;

function numbersIn(messages: Message[]): number[] {
  const ids = messages.flatMap((message) => (message.role === 'assistant' ? blocksOf(message) : [])).map(({ id }) => /^toolu_(\d+)_/.exec(id ?? '')?.[1]);
  return [...new Set(ids.filter((id) => id !== undefined))].map(Number);
}

/* ------------------------------------------------------------------ */
/* Replies                                                             */
/* ------------------------------------------------------------------ */

/** Nothing is billed for work that is done in a chat. */
const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

type Content = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };

function messageFor(model: string, question: Question, found: Answer) {
  const content: Content[] =
    'answer' in found
      ? [{ type: 'text', text: JSON.stringify(found.answer) }]
      : 'calls' in found
        ? found.calls.map(({ tool, input }, index) => ({ type: 'tool_use', id: callId(question, index), name: tool, input }))
        : [];
  return {
    ...{ id: `msg_${question.number}`, type: 'message', role: 'assistant', model, content, usage: USAGE },
    ...{ stop_reason: 'refusal' in found ? 'refusal' : 'calls' in found ? 'tool_use' : 'end_turn', stop_sequence: null },
    stop_details: 'refusal' in found ? { type: 'refusal', category: null, explanation: found.refusal } : null,
  };
}

interface Reply {
  /** A client gives up on a silent connection, so it gets a sign of life now and then. */
  beat: () => void;
  write: (found: Answer) => void;
}

function plain(response: ServerResponse, model: string, question: Question): Reply {
  response.writeHead(200, { 'content-type': 'application/json' }).flushHeaders();
  return {
    // JSON may have spaces in front.
    beat: () => response.write(' '),
    write: (found) => response.write(JSON.stringify(messageFor(model, question, found))),
  };
}

function streamed(response: ServerResponse, model: string, question: Question): Reply {
  const event = (data: { type: string } & Record<string, unknown>) => response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  event({ type: 'message_start', message: { ...messageFor(model, question, { calls: [] }), stop_reason: null } });
  return {
    beat: () => event({ type: 'ping' }),
    write: (found) => {
      const { content, stop_reason, stop_sequence, stop_details, usage } = messageFor(model, question, found);
      for (const [index, block] of content.entries()) {
        const isCall = block.type === 'tool_use';
        event({ type: 'content_block_start', index, content_block: isCall ? { ...block, input: {} } : { ...block, text: '' } });
        const delta = isCall ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text };
        event({ type: 'content_block_delta', index, delta });
        event({ type: 'content_block_stop', index });
      }
      event({ type: 'message_delta', delta: { stop_reason, stop_sequence, stop_details }, usage });
      event({ type: 'message_stop' });
    },
  };
}

function send(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

const fail = (response: ServerResponse, status: number, type: string, message: string) => send(response, { type: 'error', error: { type, message } }, status);

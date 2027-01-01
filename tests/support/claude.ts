import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sharp } from '../../src/server/sharp.ts';

/**
 * Stands where Claude's API would be. It is as strict about its requests as the
 * real one, and a test writes the answers. So it shows that the program works
 * with the API. It says nothing about how good the films of the model are.
 */

export interface Call {
  tool: string;
  input: unknown;
}

/** What was said since the last answer. */
interface Said {
  text: string;
  pictures: number;
  /** The pictures themselves. */
  images: Buffer[];
}

export interface Question extends Said {
  /** Names of the fields of the answer. */
  fields: string[];
}

export interface Turn extends Said {
  /** Counts the answers of a conversation from 1. */
  number: number;
}

export interface Script {
  /** Answers a question whose answer has a fixed shape, now or later. The usual answers do when that is undefined. */
  ask?: (question: Question, model?: string) => unknown;
  /** What the director does next. */
  turn: (turn: Turn) => Call[] | Promise<Call[]>;
  /** Waited for in the middle of every answer that is streamed. */
  pause?: () => Promise<void>;
}

/** An answer in which a safety check stopped the model. */
export const REFUSAL = Symbol('refusal');

/** Thrown by a script when the request is to fail. */
export class Failure extends Error {
  readonly status: number;
  readonly type: string;

  constructor(status: number, type: string, message: string) {
    super(message);
    this.status = status;
    this.type = type;
  }
}

const KEY = 'test-key';
const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-4-8', 'claude-sonnet-5'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/* eslint-disable @typescript-eslint/no-explicit-any -- requests are checked by hand here */
type Json = any;

export class FakeClaude {
  script: Script;
  /** Every request that was answered. */
  readonly questions: Question[] = [];
  readonly turns: Turn[] = [];
  /** The model and the effort that were asked for. */
  readonly wanted: Array<{ model: string; effort: string }> = [];
  /** Tokens that each of them could have. */
  readonly rooms: number[] = [];
  /** Netlify passes on what everybody may use, and nothing that has to be asked for with a header. Its free accounts may not send much at once. */
  isNetlify = false;
  readonly #server: Server;
  #count = 0;

  private constructor(script: Script) {
    this.script = script;
    this.#server = createServer((request, response) => {
      this.#answer(request, response).catch((error: unknown) => {
        const failure = error instanceof Failure ? error : new Failure(500, 'api_error', String(error));
        if (!(error instanceof Failure)) console.error('The fake API failed:', error);
        // The client is not meant to repeat what a test wants to fail.
        response.writeHead(failure.status, { 'content-type': 'application/json', 'x-should-retry': 'false' });
        response.end(JSON.stringify({ type: 'error', error: { type: failure.type, message: failure.message }, request_id: 'req_test' }));
      });
    });
  }

  static async start(script: Script): Promise<FakeClaude> {
    const fake = new FakeClaude(script);
    await new Promise<void>((resolve) => fake.#server.listen(0, '127.0.0.1', resolve));
    return fake;
  }

  /** Environment variables with which the program finds it. */
  get env(): Record<string, string> {
    return { ANTHROPIC_BASE_URL: `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`, ANTHROPIC_API_KEY: KEY };
  }

  get requests(): number {
    return this.questions.length + this.turns.length;
  }

  forget(): void {
    this.questions.length = 0;
    this.turns.length = 0;
    this.wanted.length = 0;
    this.rooms.length = 0;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Bearer ${KEY}`) throw new Failure(401, 'authentication_error', 'Invalid API key.');
    if (!/^\d{4}-\d\d-\d\d$/.test(String(request.headers['anthropic-version']))) throw invalid('anthropic-version: header is required');
    const { pathname } = new URL(request.url!, 'http://api.test');
    const model = /^\/v1\/models\/([^/]+)$/.exec(pathname)?.[1];
    if (request.method === 'GET' && model) {
      if (!MODELS.includes(model)) throw new Failure(404, 'not_found_error', `model: ${model}`);
      return send(response, { type: 'model', id: model, display_name: model, created_at: '2026-01-01T00:00:00Z' });
    }
    if (request.method !== 'POST' || pathname !== '/v1/messages') throw new Failure(404, 'not_found_error', 'Not found');

    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString();
    const body: Json = JSON.parse(text);
    const betas = String(request.headers['anthropic-beta'] ?? '');
    if (this.isNetlify && betas) throw invalid('anthropic-beta: not passed on');
    if (this.isNetlify && text.length > 750_000) throw invalid('Request size exceeds the allowed limit for your account tier');
    await fetchPictures(body.messages);
    await check(body, betas);
    this.wanted.push({ model: body.model, effort: body.output_config.effort });
    this.rooms.push(body.max_tokens);

    const said = saidSince(body.messages);
    let content: Json[];
    let stop = 'end_turn';
    if (body.output_config.format) {
      const question: Question = { ...said, fields: Object.keys(body.output_config.format.schema.properties) };
      this.questions.push(question);
      const answer = (await this.script.ask?.(question, body.model)) ?? usualAnswer(question);
      if (answer === REFUSAL) [content, stop] = [[], 'refusal'];
      else content = [{ type: 'text', text: JSON.stringify(answer) }];
    } else {
      const number = (body.messages.length + 1) / 2;
      this.turns.push({ ...said, number });
      const calls = await this.script.turn({ ...said, number });
      const uses = calls.map(({ tool, input }) => ({ type: 'tool_use', id: `toolu_${(this.#count += 1)}`, name: tool, input }));
      content = [{ type: 'thinking', thinking: '', signature: signatureOf(body, body.messages.length) }, ...uses];
      if (uses.length > 0) stop = 'tool_use';
    }
    const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10 };
    const message = {
      ...{ id: `msg_${(this.#count += 1)}`, type: 'message', role: 'assistant', model: body.model, content },
      ...{ stop_reason: stop, stop_sequence: null, stop_details: stop === 'refusal' ? { type: 'refusal', category: 'test', explanation: 'No.' } : null, usage },
    };
    if (body.stream) await stream(response, message, this.script.pause);
    else send(response, message);
  }
}

/** Before a test gives cookies to its page, which the API does not have. */
const load = fetch;

/** The API fetches pictures that are links. */
async function fetchPictures(messages: Json[]): Promise<void> {
  const blocks: Json[] = messages.flatMap(({ content }) => (Array.isArray(content) ? content : []));
  const parts: Json[] = blocks.flatMap((block) => (block.type === 'tool_result' ? block.content : [block]));
  const links = parts.filter(({ type, source }) => type === 'image' && source.type === 'url');
  await Promise.all(
    links.map(async (picture) => {
      const response = await load(picture.source.url).catch(() => null);
      if (!response?.ok) throw invalid('Unable to download the file. Please verify the URL and try again.');
      picture.source = { type: 'base64', media_type: response.headers.get('content-type'), data: Buffer.from(await response.arrayBuffer()).toString('base64') };
    }),
  );
}

const invalid = (message: string) => new Failure(400, 'invalid_request_error', message);

function send(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function stream(response: ServerResponse, message: Json, pause?: () => Promise<void>): Promise<void> {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = (data: Json) => response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  event({ type: 'message_start', message: { ...message, content: [], stop_reason: null } });
  for (const [index, block] of message.content.entries()) {
    const { empty, whole, delta } = {
      thinking: { empty: { signature: '' }, whole: block.signature, delta: (signature: string) => ({ type: 'signature_delta', signature }) },
      text: { empty: { text: '' }, whole: block.text, delta: (text: string) => ({ type: 'text_delta', text }) },
      tool_use: { empty: { input: {} }, whole: JSON.stringify(block.input), delta: (json: string) => ({ type: 'input_json_delta', partial_json: json }) },
    }[block.type as 'thinking' | 'text' | 'tool_use'];
    event({ type: 'content_block_start', index, content_block: { ...block, ...empty } });
    const size = block.type === 'thinking' ? whole.length : 200;
    for (let at = 0; at < whole.length; at += size) event({ type: 'content_block_delta', index, delta: delta(whole.slice(at, at + size)) });
    await pause?.();
    event({ type: 'content_block_stop', index });
  }
  event({ type: 'message_delta', delta: { stop_reason: message.stop_reason, stop_sequence: null, stop_details: message.stop_details }, usage: message.usage });
  event({ type: 'message_stop' });
  response.end();
}

/* ------------------------------------------------------------------ */
/* What the API accepts                                                */
/* ------------------------------------------------------------------ */

async function check(body: Json, betas: string): Promise<void> {
  const { model, max_tokens: most, messages, system, tools = [], output_config: output } = body;
  if (!MODELS.includes(model)) throw new Failure(404, 'not_found_error', `model: ${model}`);
  if (!Number.isInteger(most) || most < 1 || most > 128_000) throw invalid('max_tokens: out of range');
  for (const field of ['temperature', 'top_p', 'top_k', 'output_format', 'speed']) if (field in body) throw invalid(`${field}: not supported`);
  if (body.thinking && body.thinking.type !== 'adaptive') throw invalid('thinking: cannot be turned off');
  if (body.tool_choice && !['auto', 'none'].includes(body.tool_choice.type)) throw invalid('tool_choice: cannot be forced');
  if ('fallbacks' in body && !betas.includes('server-side-fallback-2026-07-01')) throw invalid('fallbacks: needs its beta header');
  if ('betas' in body) throw invalid('betas: Extra inputs are not permitted');
  if (!EFFORTS.includes(output?.effort)) throw invalid('output_config.effort: invalid');
  if (output.format) checkSchema(output.format.schema, 'output_config.format.schema', true);
  const names = new Set<string>();
  for (const { name, description, input_schema: schema } of tools) {
    if (!/^[\w-]{1,128}$/.test(name) || names.has(name)) throw invalid(`tools: bad name ${name}`);
    if (!description || schema?.type !== 'object') throw invalid(`tools.${name}: needs a description and an object`);
    checkSchema(schema, `tools.${name}`, false);
    names.add(name);
  }
  if (JSON.stringify(body).split('"cache_control"').length - 1 > 4) throw invalid('cache_control: at most 4 blocks');
  if (!system?.length || system.some(({ text }: Json) => !text)) throw invalid('system: text must not be empty');
  await checkMessages(body, messages);
}

/** Limits on numbers and lengths are not part of what can be enforced, so the client has to take them out. */
const FORBIDDEN = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'maxItems', 'oneOf', '$schema', 'propertyNames'];

function checkSchema(schema: Json, where: string, isEnforced: boolean): void {
  if (typeof schema !== 'object' || schema === null) return;
  if (isEnforced) {
    const forbidden = FORBIDDEN.find((keyword) => keyword in schema);
    if (forbidden) throw invalid(`${where}: "${forbidden}" is not supported`);
    if (schema.type === 'object' && schema.additionalProperties !== false) throw invalid(`${where}: additionalProperties must be false`);
  }
  for (const [name, property] of Object.entries(schema.properties ?? {})) checkSchema(property, `${where}.${name}`, isEnforced);
  for (const part of [schema.items, ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) checkSchema(part, where, isEnforced);
}

async function checkMessages(body: Json, messages: Json[]): Promise<void> {
  if (messages.at(-1)?.role !== 'user') throw invalid('messages: the last one must be from the user');
  const pictures: Json[] = [];
  for (const [index, { role, content }] of messages.entries()) {
    if (role !== (index % 2 === 0 ? 'user' : 'assistant')) throw invalid(`messages.${index}: roles must alternate`);
    const blocks: Json[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    if (blocks.length === 0) throw invalid(`messages.${index}: content must not be empty`);
    const before: Json[] = index > 0 && Array.isArray(messages[index - 1].content) ? messages[index - 1].content : [];
    const asked = role === 'user' ? before.filter(({ type }) => type === 'tool_use').map(({ id }) => id) : [];
    const answered = blocks.filter(({ type }) => type === 'tool_result').map(({ tool_use_id: id }) => id);
    if (asked.toSorted().join() !== answered.toSorted().join()) throw invalid(`messages.${index}: every tool_use needs its tool_result right after it`);
    if (answered.length > 0 && blocks.findIndex(({ type }) => type !== 'tool_result') < answered.length && blocks.length > answered.length) {
      throw invalid(`messages.${index}: tool_result blocks must come first`);
    }
    for (const block of blocks.flatMap((block) => (block.type === 'tool_result' ? block.content : [block]))) {
      if (block.type === 'text' && !block.text?.trim()) throw invalid(`messages.${index}: text content blocks must be non-empty`);
      if (block.type === 'image') pictures.push(block.source);
      // A thought only counts in the conversation that it was made in.
      if (block.type === 'thinking' && block.signature !== signatureOf(body, index)) throw invalid(`messages.${index}: the history before a thinking block was changed`);
    }
  }
  if (pictures.length > 600) throw invalid(`messages: ${pictures.length} pictures are too many`);
  for (const { type, media_type: format, data } of pictures) {
    if (type !== 'base64' || format !== 'image/jpeg' || data.length > 10 * 1024 * 1024) throw invalid('image: not accepted');
    const { width = 0, height = 0, format: real } = await sharp(Buffer.from(data, 'base64')).metadata();
    if (real !== 'jpeg' || Math.max(width, height) > (pictures.length > 20 ? 2000 : 8000)) throw invalid(`image: ${real} ${width}×${height} is not accepted`);
  }
}

/** Depends on everything that was said before a message. */
const signatureOf = ({ system, tools, messages }: Json, index: number): string =>
  createHash('sha256').update(JSON.stringify([system, tools, messages.slice(0, index)])).digest('hex');

function saidSince(messages: Json[]): Said {
  const { content } = messages.at(-1);
  const blocks: Json[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const parts = blocks.flatMap((block) => (block.type === 'tool_result' ? block.content : [block]));
  const images = parts.filter(({ type }) => type === 'image').map(({ source }) => Buffer.from(source.data, 'base64'));
  return { text: parts.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n'), pictures: images.length, images };
}

/* ------------------------------------------------------------------ */
/* Answers that are always the same                                    */
/* ------------------------------------------------------------------ */

const note = { what: 'A bar code.', shot: 'wide', subject: 'the bars', upright: 'easy', quality: 4, interest: 4, problems: '' };

/** Names of the recordings in the questions about which way is up. On phones, several share a picture. */
export const namesIn = (text: string): string[] =>
  /^The recordings are (.+)\.$/m.exec(text)?.[1]!.split(', ') ?? [...text.matchAll(/^(?:Photo|Video) (\S+):$/gm)].map(([, name]) => name!);

/** Notes on every video that a question is about. */
function notesOnVideos(text: string) {
  return [...text.matchAll(/^Video (\S+), file .*? ([\d.]+) s long/gm)].map(([, label, duration]) => {
    const end = Number(duration);
    return { label, summary: `${label} izlendi.`, cast: ['the bars'], moments: [{ ...note, start: 0, end, events: [], best: { start: 0, end }, peak: null }] };
  });
}

export function usualAnswer({ fields, text }: Pick<Question, 'fields' | 'text'>): unknown {
  if (fields.includes('videos')) return { videos: notesOnVideos(text) };
  if (fields.includes('moments')) {
    const { label: _, ...notes } = notesOnVideos(text)[0]!;
    return notes;
  }
  if (fields.includes('photos')) return { photos: [...text.matchAll(/^Photo (\S+), file/gm)].map(([, label]) => ({ ...note, label, summary: `${label} izlendi.` })) };
  if (fields.includes('sheets')) return { sheets: [] };
  if (fields.includes('pictures')) {
    // Where they are on a sheet is not in the text, so nothing is found there.
    const together = [...text.matchAll(/^Picture (\d+)\. Subject/gm)].map(([, number]) => Number(number));
    if (together.length > 0) return { pictures: together.map((picture) => ({ picture, visible: false, left: 0, top: 0, right: 0, bottom: 0, x: 0, y: 0 })) };
    const pictures = [...text.matchAll(/^Picture (\d+), (\d+)×(\d+) pixels/gm)].map(([, ...numbers]) => numbers.map(Number) as [number, number, number]);
    return {
      pictures: pictures.map(([picture, width, height]) => ({
        ...{ picture, visible: true, left: Math.round(width * 0.4), right: Math.round(width * 0.6), x: Math.round(width / 2) },
        ...{ top: Math.round(height * 0.3), bottom: Math.round(height * 0.7), y: Math.round(height / 2) },
      })),
    };
  }
  if (fields.includes('impression')) return { impression: 'Çubuklar.', problems: [] };
  if (fields.includes('recordings')) return { recordings: namesIn(text).map((name) => ({ name, shown_by: 'the bars', top: 'top' })) };
  throw new Error(`Nobody wrote an answer with ${fields.join(', ')}`);
}

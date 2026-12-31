import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../server/files.ts';

/**
 * What the app wants to know from Claude while a film is made in a chat. Every
 * question has a folder of its own with the text, the pictures and later the
 * answer, so whoever answers can take as long as it takes.
 */

export interface Question {
  /** Counts from 1, over all films. */
  number: number;
  /** The film that it was asked for. */
  film: string;
  directory: string;
  /** What it is about, in a few words, and its first line. */
  what: string;
  about: string;
  /** Who should answer it, where that matters. */
  advice: string | null;
  pictures: number;
  /** An `answer` has a fixed shape. `calls` are the next step of a conversation with tools. */
  wants: 'answer' | 'calls';
  /** The JSON schema of the answer. Null for calls. */
  shape: string | null;
  /** Names of the tools that can be called. */
  tools: string[];
}

export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
}

export type Answer = { answer: unknown } | { calls: ToolCall[] } | { refusal: string };

export const REQUEST_FILE = 'request.md';
const ANSWER_FILE = 'answer.json';

const answerFile = ({ directory }: Pick<Question, 'directory'>) => path.join(directory, ANSWER_FILE);

export const answerTo = (question: Pick<Question, 'directory'>): Promise<Answer | null> => readJson<Answer>(answerFile(question));

export const handIn = (question: Pick<Question, 'directory'>, answer: Answer): Promise<void> => writeJson(answerFile(question), answer);

/** What is wrong with an answer that somebody wrote. */
export class BadAnswer extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

/** Reads an answer. Mistakes are found here already, because the app would only say that it cannot use it. */
export async function readAnswer({ wants, shape, tools }: Pick<Question, 'wants' | 'shape' | 'tools'>, text: string): Promise<Answer> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new BadAnswer([`This is no valid JSON: ${(error as Error).message}`]);
  }
  if (wants === 'calls') return { calls: callsIn(value, tools) };
  const result = checkOf(await readJson(shape!))?.safeParse(value);
  if (result && !result.success) throw new BadAnswer(result.error.issues.map(inWords));
  return { answer: value };
}

const callSchema = z.strictObject({ tool: z.string(), input: z.record(z.string(), z.unknown()) });

function callsIn(value: unknown, tools: string[]): ToolCall[] {
  const parsed = z.array(callSchema).min(1).safeParse(Array.isArray(value) ? value : [value]);
  if (!parsed.success) throw new BadAnswer(['Write one or more calls like [{"tool": "…", "input": {…}}].', ...parsed.error.issues.map(inWords)]);
  const unknown = parsed.data.filter(({ tool }) => !tools.includes(tool)).map(({ tool }) => tool);
  if (unknown.length > 0) throw new BadAnswer([`There is no tool ${unknown.join(', ')}. There are ${tools.join(', ')}.`]);
  return parsed.data;
}

/** Null for a schema that cannot be read. The app then finds the mistakes by itself. */
function checkOf(schema: unknown): z.ZodType | null {
  try {
    return z.fromJSONSchema(withLimits(schema) as z.core.JSONSchema.JSONSchema);
  } catch {
    return null;
  }
}

/** The client of the API moves limits that the API does not know into the descriptions, such as `{minimum: 1, maximum: 5}`. */
const LIMITS = /\{([^{}]*)\}$/;
const LIMIT = /\b(minimum|maximum|minLength|maxLength|minItems|maxItems): (-?[\d.]+)/g;

/** Puts limits back where they came from. */
export function withLimits(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withLimits);
  if (typeof node !== 'object' || node === null) return node;
  const schema = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, withLimits(value)]));
  const limits = typeof schema.description === 'string' ? LIMITS.exec(schema.description)?.[1] : undefined;
  for (const [, name, value] of limits?.matchAll(LIMIT) ?? []) schema[name!] = Number(value);
  return schema;
}

function inWords(issue: z.core.$ZodIssue): string {
  const where = issue.path.map((part) => (typeof part === 'number' ? `[${part}]` : `.${String(part)}`)).join('');
  const reasons = issue.code === 'invalid_union' ? issue.errors.flatMap(([first]) => (first ? [first.message] : [])) : [];
  return `${where.replace(/^\./, '') || 'The answer'}: ${reasons.join(', or: ') || issue.message}`;
}

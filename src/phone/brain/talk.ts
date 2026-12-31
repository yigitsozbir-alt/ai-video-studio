import type { Content, Message, Tool } from '../../director/claude.ts';
import { JsonProblem, readLoosely } from './json.ts';
import type { Limits, Turn } from './sample.ts';
import { shapeOf, type JsonSchema } from './shape.ts';

/**
 * Conversations with tools and pictures, for an app that only takes text and a few
 * pictures and remembers nothing. Everything that was said is sent again each
 * time, tools are called with a block of JSON, and pictures are there for a while.
 */

type Picture = Extract<Content, { type: 'image' }>;
type Part = string | Picture;

export interface Talk {
  turns: Turn[];
  pictures: Picture[];
}

export interface Call {
  name: string;
  input: unknown;
}

/** Bytes that stay free for an answer that has to be continued. */
const ROOM = 48 * 1024;

export function instructionsFor(system: string, tools: readonly Tool[]): string {
  return `${system}

# How you work here

You work with the tools below. They are called in writing, so every answer of yours has two parts.

First a few plain sentences for yourself: what you have seen that matters for the film, and what you decide. Pictures are only there for a short while. What you have not written down about them is gone after that, so name the source and the second, what is good there and what is not.

Then one block of JSON with all of your calls, in the order in which they are carried out:

\`\`\`json
[
  { "tool": "name_of_a_tool", "input": {} },
  { "tool": "name_of_another_tool", "input": {} }
]
\`\`\`

The results come with the next message. The person waits a minute or more for each answer of yours, with the phone in their hand. So put everything into one answer that does not depend on a result: compose the music and submit the plan that uses it together, for example, and look at all footage that you have questions about at once.

It has to be correct JSON: names and texts in double quotes, \\" for a quote inside of a text, no comments. What belongs into the input of a tool is written like a type of TypeScript below. Fields with a question mark can be left out.

# The tools

${tools.map(describeTool).join('\n\n')}`;
}

const describeTool = ({ name, description, input_schema: schema }: Tool) =>
  `## ${name}\n\n${description ?? ''}\n\nInput: ${shapeOf(schema as JsonSchema)}`;

/** One question without tools, whose answer has a shape. */
export function questionOf(system: string, content: readonly Content[], schema: JsonSchema, limits: Limits): Talk {
  const shape = `Answer with one JSON value of this shape, written like a type of TypeScript, and with nothing else:\n${shapeOf(schema)}`;
  return write([{ role: 'user', parts: [system, ...partsOf(content), shape], short: null }], limits);
}

export function talkOf(instructions: string, messages: readonly Message[], limits: Limits): Talk {
  const names = new Map<string, string>();
  const said = messages.map((message): Said => {
    const { role, content } = message;
    if (role === 'assistant') return ownWords(content, names);
    return { role: 'user', ...heardWords(content, names) };
  });
  return write([{ role: 'user', parts: [instructions], short: null }, ...said], limits);
}

interface Said {
  role: Turn['role'];
  parts: Part[];
  /** What is left of it when there is no room for all. Null when nothing can go. */
  short: Part[] | null;
}

const blocksOf = (content: Message['content']) => (typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? [])) as Content[];

function ownWords(content: Message['content'], names: Map<string, string>): Said {
  const blocks = blocksOf(content);
  const thoughts = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  const calls = blocks.filter((block) => block.type === 'tool_use');
  for (const { id, name } of calls) names.set(id, name);
  if (calls.length === 0) return { role: 'assistant', parts: thoughts, short: null };
  const written = calls.map(({ name, input }) => `  ${JSON.stringify({ tool: name, input })}`).join(',\n');
  return {
    role: 'assistant',
    parts: [...thoughts, `\`\`\`json\n[\n${written}\n]\n\`\`\``],
    short: [...thoughts, `(Called ${calls.map(({ name }) => name).join(', ')}. The input is left out here, because it became too much.)`],
  };
}

function heardWords(content: Message['content'], names: ReadonlyMap<string, string>): Pick<Said, 'parts' | 'short'> {
  const blocks = blocksOf(content);
  if (!blocks.some((block) => block.type === 'tool_result')) return { parts: partsOf(blocks), short: null };
  const [parts, short]: [Part[], Part[]] = [[], []];
  for (const block of blocks) {
    if (block.type !== 'tool_result') {
      parts.push(...partsOf([block]));
      continue;
    }
    const name = names.get(block.tool_use_id) ?? 'a tool';
    const results = typeof block.content === 'string' ? [block.content] : partsOf((block.content ?? []) as Content[]);
    parts.push(block.is_error ? `Result of ${name}, which could not be done:` : `Result of ${name}:`, ...results);
    short.push(`(A result of ${name} that is left out here, because it became too much.)`);
  }
  return { parts, short };
}

const partsOf = (content: readonly Content[]): Part[] =>
  content.flatMap((block): Part[] => (block.type === 'text' ? [block.text] : block.type === 'image' ? [block] : []));

/** Makes everything fit, and gives the pictures that are shown their numbers. */
function write(said: Said[], limits: Limits): Talk {
  const newest = said.at(-1)!;
  // Results of long ago go first, then the inputs of long ago. The opening and the last answer with its results stay.
  const middle = said.slice(2, -2).filter(({ short }) => short);
  const canGo = (['user', 'assistant'] as const).flatMap((role) => middle.filter((one) => one.role === role));
  const cut = new Set<Said>();
  const partsNow = (one: Said) => (cut.has(one) ? one.short! : one.parts);
  const sizeNow = () => said.reduce((sum, one) => sum + bytesIn(partsNow(one).filter((part) => typeof part === 'string').join('\n')), 0);
  while (canGo.length > 0 && sizeNow() > limits.text - ROOM) cut.add(canGo.shift()!);

  const picturesIn = (one: Said) => partsNow(one).filter((part) => typeof part !== 'string');
  // What was asked for just now matters most, then the overview at the beginning.
  const wanted = [newest, ...said.slice(0, 2), ...said.slice(2, -1).reverse()].flatMap(picturesIn);
  const shown = new Set([...new Set(wanted)].slice(0, limits.pictures));

  const pictures: Picture[] = [];
  const turns = said.map((one): Turn => {
    const lines: string[] = [];
    let hidden = 0;
    const tellHidden = () => {
      if (hidden === 0) return;
      const which = hidden === 1 ? 'A picture' : `${hidden} pictures`;
      lines.push(one === newest ? `(${which} for which there is no room: ${limits.pictures} fit into one message. Ask for fewer at once.)` : `(${which} that you have seen before)`);
      hidden = 0;
    };
    for (const part of partsNow(one)) {
      if (typeof part === 'string') {
        tellHidden();
        lines.push(part);
      } else if (shown.has(part)) {
        tellHidden();
        lines.push(`[picture ${pictures.push(part)}]`);
      } else {
        hidden += 1;
      }
    }
    tellHidden();
    return { role: one.role, content: lines.join('\n\n') || '(nothing)' };
  });
  return { turns, pictures };
}

const encoder = new TextEncoder();
const bytesIn = (text: string) => encoder.encode(text).length;

/** The JSON in an answer, and what stands in front of it. Null when there is none. */
export function jsonIn(answer: string): { value: unknown; before: string } | null {
  const blocks = [...answer.matchAll(/```(?:json)?[^\S\n]*\n([\s\S]*?)(?:\n[^\S\n]*```|$)/g)].reverse();
  let problem: unknown = null;
  for (const { index, 1: json } of blocks) {
    try {
      return { value: readLoosely(json!), before: answer.slice(0, index).trim() };
    } catch (error) {
      problem ??= error;
    }
  }
  const start = answer.search(/[[{]\s*["{]/);
  if (start >= 0) {
    try {
      return { value: readLoosely(answer.slice(start, Math.max(answer.lastIndexOf(']'), answer.lastIndexOf('}')) + 1)), before: answer.slice(0, start).trim() };
    } catch (error) {
      // Brackets are common in plain sentences as well.
      if (/^[[{]\s*\{?\s*"tool"/.test(answer.slice(start))) problem ??= error;
    }
  }
  if (problem) throw problem;
  return null;
}

/** What an answer says and calls. Throws a JsonProblem that says what is wrong with it. */
export function callsIn(answer: string): { thoughts: string; calls: Call[] } {
  const found = jsonIn(answer);
  if (!found) return { thoughts: answer.trim(), calls: [] };
  const { value, before } = found;
  const calls = (Array.isArray(value) ? value : [value]).map((call: unknown, index): Call => {
    const { tool, input = {} } = (typeof call === 'object' && call !== null ? call : {}) as { tool?: unknown; input?: unknown };
    if (typeof tool !== 'string') throw new JsonProblem(`Call ${index + 1} does not name its tool. Every call is { "tool": …, "input": … }`);
    return { name: tool, input };
  });
  return { thoughts: before, calls };
}

/** The call that is being written at the end of an unfinished answer. */
export function draftIn(answer: string): { tool: string; json: string } | null {
  const start = answer.lastIndexOf('"tool"');
  const found = start < 0 ? null : /^"tool"\s*:\s*"(\w+)"/.exec(answer.slice(start, start + 100));
  return found && { tool: found[1]!, json: answer.slice(start + found[0].length) };
}

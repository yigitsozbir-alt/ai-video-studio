/** JSON that nobody can make sense of. The message says where it stops, for whoever has written it. */
export class JsonProblem extends Error {}

const SPACE = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
const TEXT = /"([^"\\]*(?:\\[\s\S][^"\\]*)*)"/y;
const PLAIN = /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/**
 * Reads JSON that a model has written by hand. Small slips that leave no doubt are
 * accepted: a comma too many, a comment, a line break inside of a text. About
 * everything else it says where it is, which Safari does not do.
 */
export function readLoosely(json: string): unknown {
  let at = 0;

  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(json);
    if (found) at = pattern.lastIndex;
    return found;
  };
  /** The next character that means something. */
  const next = (): string => {
    take(SPACE);
    return json[at] ?? '';
  };
  const skip = (character: string): boolean => {
    if (next() !== character) return false;
    at += 1;
    return true;
  };
  const fail = (wanted: string): never => {
    const found = at < json.length ? `after ${JSON.stringify(json.slice(Math.max(0, at - 60), at))} stands ${JSON.stringify(json.slice(at, at + 30))}` : 'it ends';
    throw new JsonProblem(`${wanted} is missing: ${found}`);
  };

  const readText = (): string => {
    const found = take(TEXT);
    if (!found) return fail('A text in double quotes');
    try {
      return JSON.parse(`"${found[1]!.replace(/[\u0000-\u001f]/g, escapeOf)}"`) as string;
    } catch {
      at -= found[0].length;
      return fail('A text without wrong backslashes');
    }
  };
  const readList = (): unknown[] => {
    const list: unknown[] = [];
    while (!skip(']')) {
      if (list.length > 0 && !skip(',')) fail('A comma or the end of the list');
      if (skip(']')) break;
      list.push(readValue());
    }
    return list;
  };
  const readObject = (): object => {
    const fields: Array<[string, unknown]> = [];
    while (!skip('}')) {
      if (fields.length > 0 && !skip(',')) fail('A comma or the end of the object');
      if (skip('}')) break;
      next();
      const name = readText();
      if (!skip(':')) fail('A colon');
      fields.push([name, readValue()]);
    }
    return Object.fromEntries(fields);
  };
  const readValue = (): unknown => {
    if (skip('{')) return readObject();
    if (skip('[')) return readList();
    if (next() === '"') return readText();
    const found = take(PLAIN);
    return found?.[0] ? JSON.parse(found[0]) : fail('A value');
  };

  const value = readValue();
  if (next() !== '') fail('The end');
  return value;
}

const escapeOf = (character: string) => JSON.stringify(character).slice(1, -1);

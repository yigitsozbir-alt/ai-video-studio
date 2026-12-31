/** What is used of a JSON schema. */
export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
}

/**
 * Writes a JSON schema like a type of TypeScript. That says the same in a third
 * of the letters, and Claude’s app counts them.
 */
export function shapeOf(schema: JsonSchema, indent = ''): string {
  const options = schema.anyOf ?? schema.oneOf;
  if (options) return options.map((option) => shapeOf(option, indent)).join(' | ');
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
  if (Array.isArray(schema.type)) return schema.type.map((type) => shapeOf({ ...schema, type }, indent)).join(' | ');
  if (schema.type === 'array') return `Array<${shapeOf(schema.items ?? {}, indent)}>`;
  if (schema.type !== 'object') return schema.type ?? 'unknown';
  if (!schema.properties) {
    const values = typeof schema.additionalProperties === 'object' ? shapeOf(schema.additionalProperties, indent) : 'unknown';
    return `Record<string, ${values}>`;
  }
  const inner = `${indent}  `;
  const fields = Object.entries(schema.properties).map(([name, field]) => {
    const text = `${name}${schema.required?.includes(name) ? '' : '?'}: ${shapeOf(field, inner)}`;
    const notes = notesOn(field);
    if (!notes) return inner + text;
    // A note about something long is only noticed in front of it.
    if (!text.includes('\n') && !notes.includes('\n')) return `${inner}${text} // ${notes}`;
    return [...notes.split('\n').map((line) => `// ${line}`), text].map((line) => inner + line).join('\n');
  });
  return `{\n${fields.join('\n')}\n${indent}}`;
}

function notesOn(schema: JsonSchema): string {
  const { description, type, pattern, items } = schema;
  const limits = [
    type === 'integer' ? 'whole number' : '',
    rangeOf(schema.minimum, schema.maximum, ''),
    rangeOf(schema.minLength, schema.maxLength, ' letters'),
    rangeOf(schema.minItems, schema.maxItems, ' items'),
    pattern ? `/${pattern}/` : '',
    // Limits of what is in a list have no place of their own when it is no object.
    items && !items.properties ? notesOn(items) : '',
  ].filter(Boolean);
  return [limits.join(', '), description ?? ''].filter(Boolean).join('. ');
}

function rangeOf(from = -Infinity, to = Infinity, unit: string): string {
  // Whole numbers have limits that nobody has set.
  const [isLimited, isOpen] = [from > Number.MIN_SAFE_INTEGER && from !== 0, to >= Number.MAX_SAFE_INTEGER];
  if (isOpen) return isLimited ? `${from} or more${unit}` : '';
  return isLimited ? `${from} to ${to}${unit}` : `up to ${to}${unit}`;
}

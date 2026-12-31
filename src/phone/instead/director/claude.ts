import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { z } from 'zod';
import type { Cost, Effort } from '../../../core/edit.ts';
import type * as server from '../../../director/claude.ts';
import { ClaudeError } from '../../brain/errors.ts';
import { JsonProblem } from '../../brain/json.ts';
import { answerOnce } from '../../brain/kept.ts';
import { answerTo, limitsHere, problemHere, type Question, type Turn } from '../../brain/sample.ts';
import type { JsonSchema } from '../../brain/shape.ts';
import { callsIn, draftIn, instructionsFor, jsonIn, questionOf, talkOf, type Talk } from '../../brain/talk.ts';

export { ClaudeError, Refusal } from '../../brain/errors.ts';

type AskOptions<Schema extends z.ZodType> = Parameters<typeof server.Claude.prototype.ask<Schema>>[0];
type TurnOptions = Parameters<typeof server.Claude.prototype.turn>[0];

/** How often Claude may correct an answer that nobody can read. */
const CORRECTIONS = 2;

/** Claude through the app that the page is opened in. */
export class Claude implements Pick<server.Claude, 'model' | 'check' | 'ask' | 'turn'> {
  readonly model: string;
  readonly #signal: AbortSignal;
  #requests = 0;

  constructor({ model, signal }: { model: string; signal: AbortSignal }) {
    this.model = model;
    this.#signal = signal;
  }

  /** The plan of the person pays for it, in a currency that nobody knows. */
  get cost(): { total: Cost } {
    return { total: { requests: this.#requests, input: 0, output: 0, dollars: null } };
  }

  async check(): Promise<void> {
    const problem = await problemHere();
    if (problem) throw problem;
  }

  async ask<Schema extends z.ZodType>({ system, content, schema, effort }: AskOptions<Schema>): Promise<z.infer<Schema>> {
    const question = questionOf(system, content, z.toJSONSchema(schema) as JsonSchema, await limitsHere());
    return this.#read(question, effort, (answer) => {
      const parsed = schema.safeParse(jsonIn(answer)?.value);
      if (parsed.success) return parsed.data;
      throw new JsonProblem(parsed.error.issues.slice(0, 5).map(({ path, message }) => `${path.join('.') || 'the answer'}: ${message}`).join('; '));
    });
  }

  async turn({ system, tools, messages, effort, onDraft }: TurnOptions): Promise<BetaMessage> {
    const talk = talkOf(instructionsFor(system, tools), messages, await limitsHere());
    const onText = (text: string) => {
      const draft = onDraft && draftIn(text);
      if (draft) onDraft(draft.tool, draft.json);
    };
    const { thoughts, calls } = await this.#read(talk, effort, callsIn, onText);
    const content = [
      ...(thoughts ? [{ type: 'text', text: thoughts, citations: null }] : []),
      ...calls.map(({ name, input }, index) => ({ type: 'tool_use', id: `call_${messages.length}_${index}`, name, input })),
    ];
    // What the director does not look at is missing.
    return { content, stop_reason: calls.length > 0 ? 'tool_use' : 'end_turn' } as unknown as BetaMessage;
  }

  /** Asks, and tells Claude what is wrong with an answer that `read` cannot make sense of. */
  async #read<Result>({ turns, pictures }: Talk, effort: Effort, read: (answer: string) => Result, onText?: (text: string) => void): Promise<Result> {
    const tier = effort === 'low' || effort === 'medium' ? 'default' : 'complex';
    const blobs = pictures.map(blobOf);
    const corrections: Turn[] = [];
    for (let attempt = 0; ; attempt += 1) {
      const question: Question = { turns: [...turns, ...corrections], pictures: blobs, tier };
      this.#requests += 1;
      const answer = await answerOnce(question, () => answerTo(question, { signal: this.#signal, onText }));
      try {
        return read(answer);
      } catch (error) {
        if (!(error instanceof JsonProblem)) throw error;
        if (attempt === CORRECTIONS) throw new ClaudeError('Claude beklenen biçimde yanıt vermedi.', error.message);
        corrections.push({ role: 'assistant', content: answer }, { role: 'user', content: `This could not be read. ${error.message}\n\nSend all of it again, corrected.` });
      }
    }
  }
}

function blobOf({ source }: Talk['pictures'][number]): Blob {
  if (source.type !== 'base64') throw new Error('Only pictures that are there can be shown');
  return new Blob([Buffer.from(source.data, 'base64') as Uint8Array<ArrayBuffer>], { type: source.media_type });
}

export const echoOf: typeof server.echoOf = ({ content }) => content as server.Content[];

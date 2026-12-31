import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { readJson, remove, writeJson } from '../../server/files.ts';
import { ClaudeError, Unreachable } from './errors.ts';
import type { Question } from './sample.ts';

/**
 * Answers are kept until the film is done. When the page is closed in the middle
 * of the work, or Claude cannot be asked for a while, the same questions come
 * again later. They are answered at once then, and cost nothing a second time.
 */

let folder: string | null = null;
let hasAsked = false;

/** Keeps the answers of this work in a folder, which is gone when it is done. */
export async function keepingAnswers<Result>(into: string, work: () => Promise<Result>): Promise<Result> {
  await mkdir(into, { recursive: true });
  [folder, hasAsked] = [into, false];
  try {
    const result = await work();
    await remove(into);
    return result;
  } catch (error) {
    // What fails with old answers alone would fail with them again and again.
    const isUseless = error instanceof ClaudeError ? !(error instanceof Unreachable) : !hasAsked;
    if (isUseless) await remove(into);
    throw error;
  } finally {
    folder = null;
  }
}

/** The answer to a question that was asked before, or a new one. */
export async function answerOnce(question: Pick<Question, 'turns' | 'tier'>, ask: () => Promise<string>): Promise<string> {
  if (!folder) return ask();
  const key = createHash('sha256').update(JSON.stringify([question.tier, question.turns])).digest('hex');
  const file = path.join(folder, `${key}.json`);
  const kept = await readJson<{ answer: string }>(file);
  if (kept) return kept.answer;
  const answer = await ask();
  hasAsked = true;
  // Without room for it the work goes on all the same.
  await writeJson(file, { answer }).catch((error: unknown) => console.warn('An answer could not be kept:', error));
  return answer;
}

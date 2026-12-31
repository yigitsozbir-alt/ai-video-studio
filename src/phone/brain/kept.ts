import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { readJson, remove, writeJson } from '../../server/files.ts';
import { hashOf } from '../../site/protocol.ts';
import { Unreachable } from './errors.ts';

/**
 * Answers are kept until the film is done. When the page is closed in the middle
 * of the work, or Claude cannot be asked for a while, the same questions come
 * again later. They are answered at once then, and cost nothing a second time.
 */

let folder: string | null = null;
/** Whether anything new was said in this work. */
let hasNews = false;
/** Questions of this work. */
const asked = new Set<string>();

/** Keeps the answers of this work in a folder, which is gone when it is done. */
export async function keepingAnswers<Result>(into: string, work: () => Promise<Result>): Promise<Result> {
  await mkdir(into, { recursive: true });
  [folder, hasNews] = [into, false];
  asked.clear();
  try {
    const result = await work();
    await remove(into);
    return result;
  } catch (error) {
    // What fails with old answers alone would fail with them again and again.
    if (!hasNews && !(error instanceof Unreachable)) await remove(into);
    throw error;
  } finally {
    folder = null;
  }
}

/** The answer to a question that was asked before. Null when it has to be asked. */
export async function keptAnswer<Answer>(question: string): Promise<Answer | null> {
  const key = hashOf(question);
  // Who asks the same twice could not use the answer.
  if (!folder || asked.has(key)) return null;
  asked.add(key);
  return (await readJson<{ answer: Answer }>(path.join(folder, `${key}.json`)))?.answer ?? null;
}

export async function keepAnswer(question: string, answer: unknown): Promise<void> {
  if (!folder) return;
  hasNews = true;
  // Without room for it the work goes on all the same.
  await writeJson(path.join(folder, `${hashOf(question)}.json`), { answer }).catch((error: unknown) => console.warn('An answer could not be kept:', error));
}

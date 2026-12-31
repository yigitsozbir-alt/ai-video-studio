import type * as server from '../../../server/claude.ts';
import { HttpError } from '../../../server/errors.ts';
import { ClaudeError } from '../../brain/errors.ts';
import { greet, problemHere } from '../../brain/sample.ts';
import { isInClaude } from '../../capability.ts';
import { problemOnSite } from '../../site/visit.ts';

export const claudeProblem: typeof server.claudeProblem = async () => {
  if (!isInClaude()) return problemOnSite();
  const problem = await problemHere();
  return problem && { message: problem.message, detail: problem.details };
};

const unavailable = (message: string, detail: string | null) => new HttpError(503, 'claude_unavailable', message, { detail });

let isWelcome = false;

/** Claude’s app asks the person whether this page may use it. That belongs to the moment at which they asked for a film. */
export const requireClaude: typeof server.requireClaude = async () => {
  if (!isInClaude()) {
    const problem = await problemOnSite();
    if (problem) throw unavailable(problem.message, problem.detail);
    return;
  }
  if (isWelcome) return;
  try {
    await greet(new AbortController().signal);
    isWelcome = true;
  } catch (error) {
    if (!(error instanceof ClaudeError)) throw error;
    throw unavailable(error.message, error.details);
  }
};

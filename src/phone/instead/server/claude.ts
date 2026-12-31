import type * as server from '../../../server/claude.ts';
import { HttpError } from '../../../server/errors.ts';
import { ClaudeError } from '../../brain/errors.ts';
import { greet, problemHere } from '../../brain/sample.ts';

export const claudeProblem: typeof server.claudeProblem = async () => {
  const problem = await problemHere();
  return problem && { message: problem.message, detail: problem.details };
};

let isWelcome = false;

/** The app asks the person whether this page may use Claude. That belongs to the moment at which they asked for a film. */
export const requireClaude: typeof server.requireClaude = async () => {
  if (isWelcome) return;
  try {
    await greet(new AbortController().signal);
    isWelcome = true;
  } catch (error) {
    if (!(error instanceof ClaudeError)) throw error;
    throw new HttpError(503, 'claude_unavailable', error.message, { detail: error.details });
  }
};

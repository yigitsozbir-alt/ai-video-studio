import type { AssetKind } from '../../../core/asset.ts';
import { formatDollars } from '../../../core/money.ts';
import type * as server from '../../../server/claude.ts';
import { HttpError } from '../../../server/errors.ts';
import { BEST, THRIFTY } from '../../../site/protocol.ts';
import { ClaudeError } from '../../brain/errors.ts';
import { greet, problemHere } from '../../brain/sample.ts';
import { isInClaude } from '../../capability.ts';
import { useModel, type Model } from '../../site/model.ts';
import { problemOnSite, useVisit } from '../../site/visit.ts';

export const claudeProblem: typeof server.claudeProblem = async () => {
  if (!isInClaude()) return problemOnSite();
  const problem = await problemHere();
  return problem && { message: problem.message, detail: problem.details };
};

const unavailable = (message: string, detail: string | null) => new HttpError(503, 'claude_unavailable', message, { detail });

/** Dollars for watching a file, about, and those that a cut takes at least. */
const COSTS: Record<Model, { watching: Record<AssetKind, number>; cutting: number }> = {
  [BEST]: { watching: { video: 0.02, image: 0.005, audio: 0 }, cutting: 0.3 },
  [THRIFTY]: { watching: { video: 0.0006, image: 0.0002, audio: 0 }, cutting: 0.05 },
};

/** Otherwise all that a site may spend in a month could be gone before there is a film. */
export const requireRoom: typeof server.requireRoom = async (unseen) => {
  const { visit } = useVisit.getState();
  if (isInClaude() || visit?.state !== 'open' || visit.site.limit === null) return;
  const left = visit.site.limit - visit.site.spent;
  const sumFor = (model: Model) => unseen.reduce((sum, kind) => sum + COSTS[model].watching[kind], COSTS[model].cutting);
  const { model } = useModel.getState();
  if (sumFor(model) <= left) return;
  const way = model === BEST && sumFor(THRIFTY) <= left ? 'Yapay zekâyı “Ekonomik” yapın ya da daha az dosya kullanın.' : 'Daha az dosya kullanın.';
  throw new HttpError(402, 'budget', `Aylık bütçede ${formatDollars(Math.max(0, left))} kaldı, bu film ise en az ${formatDollars(sumFor(model))} tutar. ${way}`);
};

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

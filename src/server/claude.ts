import type { AssetKind } from '../core/asset.ts';
import type { EditError } from '../core/edit.ts';
import { Claude, ClaudeError } from '../director/claude.ts';
import { config } from './config.ts';
import { HttpError } from './errors.ts';
import { singleton } from './singleton.ts';

/** Milliseconds for which an answer is good enough. After a problem somebody may just have fixed it. */
const FRESH = { fine: 60_000, problem: 2000 };
/** Milliseconds after which nobody wants to wait any longer. */
const PATIENCE = 20_000;

const last = singleton('claude-check', () => ({ until: 0, key: '', problem: null as EditError | null }));

/** Why this server cannot work with Claude, or null when it can. Finding out costs nothing. */
export async function claudeProblem(): Promise<EditError | null> {
  const key = [config.claudeModel, process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_BASE_URL].join('\n');
  if (last.key === key && Date.now() < last.until) return last.problem;
  let problem: EditError | null = null;
  try {
    await new Claude({ model: config.claudeModel, signal: AbortSignal.timeout(PATIENCE) }).check();
  } catch (error) {
    if (error instanceof ClaudeError) problem = { message: error.message, detail: error.details };
    else {
      console.error('Could not ask Claude whether it can work:', error);
      problem = { message: 'Claude’a ulaşılamadı. Sunucunun internet bağlantısını kontrol edin.', detail: String(error) };
    }
  }
  Object.assign(last, { key, problem, until: Date.now() + (problem ? FRESH.problem : FRESH.fine) });
  return problem;
}

/** Throws when watching these files would use up what may be spent. Here nobody has set a limit. */
export const requireRoom: (unseen: readonly AssetKind[]) => Promise<void> = async () => {};

/** Is called when somebody has just asked for a film. */
export async function requireClaude(): Promise<void> {
  const problem = await claudeProblem();
  if (problem) throw new HttpError(503, 'claude_unavailable', problem.message, { detail: problem.detail });
}

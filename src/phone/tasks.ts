import type { Composition } from '../music/compose.ts';
import type { Score } from '../music/score.ts';
import type { JobContext } from '../worker/host.ts';
import type { AnalysisJob, AnalysisReport } from '../worker/messages.ts';
import type { Mix, MixJob } from '../worker/mixdown.ts';
import { toolchains } from './instead/server/ffmpeg.ts';

/**
 * Work that would keep the page from answering. It is done in a thread of its
 * own, see in-worker.ts. What is imported here is never a stand-in, because
 * those hand the work over to this file.
 */
export const tasks = {
  async analyse(job: AnalysisJob, context: JobContext<AnalysisReport>): Promise<void> {
    const { run } = await import('../worker/analysis-worker.ts');
    await run(job, context);
  },

  async compose({ score, label, into }: { score: Score; label: string; into: string }, { signal }: JobContext<never>): Promise<Composition> {
    const { compose } = await import('../music/compose.ts');
    return compose(score, { label, into, signal });
  },

  async mix({ file, ...job }: Pick<MixJob, 'document' | 'sources'> & { file: string }, { signal, report }: JobContext<number>): Promise<Mix | null> {
    const { mixSound } = await import('../worker/mixdown.ts');
    const [tools] = await toolchains();
    return mixSound({ ...job, tools: tools!, signal }, file, report);
  },
};

export type Tasks = typeof tasks;

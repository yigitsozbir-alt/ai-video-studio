import type { JobContext } from '../worker/host.ts';
import type { AnalysisJob, AnalysisReport } from '../worker/messages.ts';

/** Work that would keep the page from answering. It is done in a thread of its own, see in-worker.ts. */
export const tasks = {
  async analyse(job: AnalysisJob, context: JobContext<AnalysisReport>): Promise<void> {
    const { run } = await import('../worker/analysis-worker.ts');
    await run(job, context);
  },
};

export type Tasks = typeof tasks;

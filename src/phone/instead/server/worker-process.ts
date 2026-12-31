import path from 'node:path';
import type { AnalysisJob, AnalysisReport, DirectJob } from '../../../worker/messages.ts';
import type { runInProcess as server } from '../../../server/worker-process.ts';
import type { Run } from '../../../worker/host.ts';
import { awake } from '../../awake.ts';
import { keepingAnswers } from '../../brain/kept.ts';
import { inWorker } from '../../in-worker.ts';

/** Milliseconds that stopped work has to clean up. */
const PATIENCE = 5000;

/** What the server does in a process of its own happens in the page here, or in a thread beside it. */
export const runInProcess: typeof server = (script, job, options) => awake(() => run(script, job, options));

async function run<Job, Report>(
  script: Parameters<typeof server>[0],
  job: Job,
  { signal, onReport }: { signal: AbortSignal; onReport: (report: Report) => void },
): Promise<void> {
  signal.throwIfAborted();
  if (script === 'analysis-worker') {
    return inWorker('analyse', job as AnalysisJob, { signal, onReport: onReport as (report: AnalysisReport) => void });
  }
  // Only the page can draw, and only the page can ask Claude.
  const start = async (): Promise<void> => {
    const worker = script === 'director-worker' ? import('../../../worker/director-worker.ts') : import('../../../worker/render-worker.ts');
    const work = (await worker).run as unknown as Run<Job, Report>;
    await work(structuredClone(job), { signal, report: onReport });
  };
  const work = script === 'director-worker' ? keepingAnswers(path.join((job as DirectJob).directory, 'answers'), start) : start();
  await Promise.race([work, afterAbort(signal)]);
  signal.throwIfAborted();
}

/** Never resolves. Rejects some time after somebody stopped the work, in case the work itself does not end. */
function afterAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => setTimeout(() => reject(signal.reason), PATIENCE), { once: true });
  });
}

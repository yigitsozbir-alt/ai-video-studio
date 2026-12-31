import type { FromWorker, ToWorker } from './messages.ts';

export interface JobContext<Report> {
  signal: AbortSignal;
  report: (report: Report) => void;
}

export type Run<Job, Report> = (job: Job, context: JobContext<Report>) => Promise<void>;

/** Milliseconds that a stopped job gets to close its browser. On a busy computer that can take very long. */
const PATIENCE = 3500;

/**
 * Runs a single job for the server and exits. A process of its own means that
 * a crash, a cancelled job or a busy encoder never reaches the people who are
 * using the app.
 */
export function hostJob<Job, Report>(run: Run<Job, Report>): void {
  const abort = new AbortController();
  const stop = () => {
    abort.abort();
    // The browser is killed on the way out.
    setTimeout(() => process.exit(1), PATIENCE).unref();
  };
  const send = (message: FromWorker<Report>) =>
    new Promise<void>((resolve) => {
      if (process.connected) process.send!(message, () => resolve());
      else resolve();
    });

  process.on('message', (message: ToWorker<Job>) => {
    if (message.type === 'cancel') {
      stop();
      return;
    }
    run(message.job, { signal: abort.signal, report: (report) => void send({ type: 'report', report }) })
      .then(() => send({ type: 'done' }))
      .catch((error: unknown) => {
        const reason = abort.signal.reason instanceof Error ? abort.signal.reason : error;
        return send({ type: 'failed', message: reason instanceof Error ? (reason.stack ?? reason.message) : String(reason) });
      })
      .finally(() => process.exit());
  });

  // The server is gone, so nobody is waiting for the result any more.
  process.on('disconnect', stop);
}

import { fork } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import path from 'node:path';
import type { FromWorker, ToWorker } from '../worker/messages.ts';

interface WorkerOptions<Report> {
  signal: AbortSignal;
  onReport: (report: Report) => void;
  /** Flags for Node itself. */
  execArgv?: string[];
}

/** Runs a job in a process of its own. `script` is a file in src/worker. Resolves when the job is done. */
export function runInProcess<Job, Report>(
  script: 'render-worker' | 'analysis-worker' | 'director-worker',
  job: Job,
  { signal, onReport, execArgv = [] }: WorkerOptions<Report>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' };
    // Flags meant for the web server, such as a debugger port.
    delete env.NODE_OPTIONS;
    const file = path.join(/* turbopackIgnore: true */ process.cwd(), 'src/worker', `${script}.ts`);
    const worker = fork(file, [], { env, execArgv, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    if (worker.pid !== undefined) {
      try {
        // The work uses every core it gets. The app must stay responsive.
        setPriority(worker.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Not permitted everywhere, and only an optimisation.
      }
    }

    let outcome: Exclude<FromWorker<Report>, { type: 'report' }> | null = null;
    let errors = '';
    worker.stderr?.on('data', (chunk: Buffer) => (errors = (errors + chunk.toString()).slice(-4000)));
    worker.on('message', (message: FromWorker<Report>) => {
      if (message.type === 'report') onReport(message.report);
      else outcome = message;
    });

    const timers: NodeJS.Timeout[] = [];
    const abort = () => {
      worker.send({ type: 'cancel' } satisfies ToWorker<Job>, () => {});
      // On SIGTERM Remotion still closes its browser. SIGKILL is the last resort.
      timers.push(setTimeout(() => worker.kill('SIGTERM'), 5000), setTimeout(() => worker.kill('SIGKILL'), 10_000));
    };
    signal.addEventListener('abort', abort, { once: true });

    worker.on('error', reject);
    worker.on('close', (code, exitSignal) => {
      signal.removeEventListener('abort', abort);
      timers.forEach(clearTimeout);
      if (signal.aborted) reject(signal.reason);
      else if (outcome?.type === 'done') resolve();
      else {
        const reason = outcome?.type === 'failed' ? outcome.message : `${script} exited with ${code ?? exitSignal}`;
        reject(new Error(errors ? `${reason}\n${errors.trim()}` : reason));
      }
    });
    worker.send({ type: 'start', job } satisfies ToWorker<Job>, (error) => {
      if (error) console.warn(`Could not start ${script}:`, error);
    });
  });
}

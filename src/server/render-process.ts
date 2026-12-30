import { fork } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import path from 'node:path';
import type { FromWorker, RenderJob, ToWorker } from '../worker/messages.ts';

interface RenderOptions {
  signal: AbortSignal;
  onProgress: (progress: Extract<FromWorker, { type: 'progress' }>) => void;
}

/** Renders a job in a process of its own. Resolves when the video is complete. */
export function renderInProcess(job: RenderJob, { signal, onProgress }: RenderOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' };
    // Flags meant for the web server, such as a debugger port.
    delete env.NODE_OPTIONS;
    const worker = fork(path.join(/* turbopackIgnore: true */ process.cwd(), 'src/worker/render-worker.ts'), [], {
      env,
      execArgv: [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    if (worker.pid !== undefined) {
      try {
        // Rendering uses every core it gets. The editor must stay responsive.
        setPriority(worker.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Not permitted everywhere, and only an optimisation.
      }
    }

    let outcome: FromWorker | null = null;
    let errors = '';
    worker.stderr?.on('data', (chunk: Buffer) => (errors = (errors + chunk.toString()).slice(-4000)));
    worker.on('message', (message: FromWorker) => {
      if (message.type === 'progress') onProgress(message);
      else outcome = message;
    });

    const timers: NodeJS.Timeout[] = [];
    const abort = () => {
      worker.send({ type: 'cancel' } satisfies ToWorker, () => {});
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
        const reason = outcome?.type === 'failed' ? outcome.message : `render process exited with ${code ?? exitSignal}`;
        reject(new Error(errors ? `${reason}\n${errors.trim()}` : reason));
      }
    });
    worker.send({ type: 'render', job } satisfies ToWorker, (error) => {
      if (error) console.warn('Could not start the render process:', error);
    });
  });
}

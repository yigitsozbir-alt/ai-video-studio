import { disk } from './disk/disk.ts';
import { answer, type DiskAnswer, type DiskRequest } from './disk/remote-disk.ts';
import type { Tasks } from './tasks.ts';

export type ToThread = DiskAnswer | { type: 'start'; name: keyof Tasks; input: unknown };

export type FromThread =
  | DiskRequest
  | { type: 'report'; report: unknown }
  | { type: 'done'; result: unknown }
  | { type: 'failed'; message: string };

type InputOf<Name extends keyof Tasks> = Parameters<Tasks[Name]>[0];
type ReportOf<Name extends keyof Tasks> = Parameters<Parameters<Tasks[Name]>[1]['report']>[0];
type ResultOf<Name extends keyof Tasks> = Awaited<ReturnType<Tasks[Name]>>;

interface ThreadOptions<Report> {
  signal: AbortSignal;
  onReport?: (report: Report) => void;
}

/** Does a task in a thread that ends with it. So nothing it used stays in memory, and stopping it always works. */
export function inWorker<Name extends keyof Tasks>(
  name: Name,
  input: InputOf<Name>,
  { signal, onReport }: ThreadOptions<ReportOf<Name>>,
): Promise<ResultOf<Name>> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const send = (message: ToThread) => worker.postMessage(message);
    const end = (finish: () => void) => {
      signal.removeEventListener('abort', stop);
      worker.terminate();
      finish();
    };
    const stop = () => end(() => reject(signal.reason));
    signal.addEventListener('abort', stop, { once: true });
    worker.addEventListener('message', ({ data }: MessageEvent<FromThread>) => {
      if (data.type === 'disk') void answer(disk(), data).then(send);
      else if (data.type === 'report') onReport?.(data.report as ReportOf<Name>);
      else if (data.type === 'done') end(() => resolve(data.result as ResultOf<Name>));
      else end(() => reject(new Error(data.message)));
    });
    worker.addEventListener('error', (event) => {
      event.preventDefault();
      end(() => reject(new Error(event.message || 'The browser could not start the thread')));
    });
    send({ type: 'start', name, input });
  });
}

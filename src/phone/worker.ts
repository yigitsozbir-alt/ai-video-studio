import './buffer.ts';
import { mountDisk } from './disk/disk.ts';
import { RemoteDisk } from './disk/remote-disk.ts';
import type { FromThread, ToThread } from './in-worker.ts';
import { tasks } from './tasks.ts';

/** The other side of in-worker.ts. */

const send = (message: FromThread) => postMessage(message);
const disk = new RemoteDisk(send);
mountDisk(disk);

addEventListener('message', ({ data }: MessageEvent<ToThread>) => {
  if (data.type === 'disk') {
    disk.receive(data);
    return;
  }
  const work = tasks[data.name] as (input: unknown, context: { signal: AbortSignal; report: (report: unknown) => void }) => Promise<unknown>;
  // Whoever wants it to stop ends the whole thread.
  work(data.input, { signal: new AbortController().signal, report: (report) => send({ type: 'report', report }) }).then(
    (result) => send({ type: 'done', result }),
    (error: unknown) => send({ type: 'failed', message: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
  );
});

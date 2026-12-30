import { rename, rm } from 'node:fs/promises';
import type { ExportStage } from '../core/export.ts';
import { toolchains } from '../server/ffmpeg.ts';
import type { FromWorker, RenderJob, ToWorker } from './messages.ts';
import { joinSound, mixSound } from './mixdown.ts';
import { openStudio } from './studio.ts';

/**
 * Renders one video and exits. It runs outside of the web server, so a crash,
 * a cancelled job or a busy encoder never reaches the people who are editing.
 */

const abort = new AbortController();

function send(message: FromWorker): Promise<void> {
  return new Promise((resolve) => {
    if (process.connected) process.send!(message, () => resolve());
    else resolve();
  });
}

let lastReport = '';
function report(stage: ExportStage, fraction: number): void {
  const message = { type: 'progress', stage, fraction: Math.floor(fraction * 1000) / 1000 } as const;
  const key = `${stage}/${message.fraction}`;
  if (key !== lastReport) void send(message);
  lastReport = key;
}

async function render(job: RenderJob): Promise<void> {
  report('preparing', 0);
  const [tools] = await toolchains();
  if (!tools) throw new Error('No usable FFmpeg was found');
  const [picture, sound] = [`${job.output}.picture.mp4`, `${job.output}.sound.raw`];
  const { signal } = abort;
  try {
    // The sound takes a fraction of the time of the picture. A problem in one stops the other.
    const [mix] = await Promise.all(
      [
        mixSound({ document: job.document, sources: job.files, tools, signal }, sound),
        renderPicture(job, picture, signal).then(() => null),
      ].map((task) =>
        task.catch((error: unknown) => {
          abort.abort(error);
          throw error;
        }),
      ),
    );
    signal.throwIfAborted();
    report('finishing', 1);
    if (mix) await joinSound(picture, mix, job.output, { tools, signal, loudness: job.document.settings.loudness });
    else await rename(picture, job.output);
  } finally {
    await Promise.all([picture, sound].map((file) => rm(file, { force: true })));
  }
}

async function renderPicture(job: RenderJob, output: string, signal: AbortSignal): Promise<void> {
  const { files, browserExecutable } = job;
  const studio = await openStudio({
    files,
    browserExecutable,
    signal,
    onProgress: (fraction) => report('preparing', fraction),
  });
  try {
    await studio.renderVideo(job.document, { ...job, output, onProgress: (fraction) => report('rendering', fraction) });
  } finally {
    await studio.close();
  }
}

process.on('message', (message: ToWorker) => {
  if (message.type === 'cancel') abort.abort();
  else {
    render(message.job)
      .then(() => send({ type: 'done' }))
      .catch((error: unknown) => {
        const reason = abort.signal.reason instanceof Error ? abort.signal.reason : error;
        return send({ type: 'failed', message: reason instanceof Error ? (reason.stack ?? reason.message) : String(reason) });
      })
      .finally(() => process.exit());
  }
});

// The server is gone, so nobody is waiting for this video any more.
process.on('disconnect', () => {
  abort.abort();
  // The browser gets a moment to close.
  setTimeout(() => process.exit(1), 5000).unref();
});

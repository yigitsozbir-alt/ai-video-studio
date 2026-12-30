import { rename, rm } from 'node:fs/promises';
import type { ExportStage } from '../core/export.ts';
import { toolchains } from '../server/ffmpeg.ts';
import { hostJob } from './host.ts';
import type { RenderJob, RenderReport } from './messages.ts';
import { joinSound, mixSound } from './mixdown.ts';
import { openStudio } from './studio.ts';

/** Renders one video. */

type Report = (stage: ExportStage, fraction: number) => void;

hostJob<RenderJob, RenderReport>(async (job, context) => {
  let last = '';
  const report: Report = (stage, value) => {
    const fraction = Math.floor(value * 1000) / 1000;
    const key = `${stage}/${fraction}`;
    if (key !== last) context.report({ stage, fraction });
    last = key;
  };
  await render(job, context.signal, report);
});

async function render(job: RenderJob, cancelled: AbortSignal, report: Report): Promise<void> {
  report('preparing', 0);
  const [tools] = await toolchains();
  if (!tools) throw new Error('No usable FFmpeg was found');
  const [picture, sound] = [`${job.output}.picture.mp4`, `${job.output}.sound.raw`];
  const failed = new AbortController();
  const signal = AbortSignal.any([cancelled, failed.signal]);
  try {
    // The sound takes a fraction of the time of the picture. A problem in one stops the other.
    const [mix] = await Promise.all(
      [
        mixSound({ document: job.document, sources: job.files, tools, signal }, sound),
        renderPicture(job, picture, signal, report).then(() => null),
      ].map((task) =>
        task.catch((error: unknown) => {
          failed.abort(error);
          throw failed.signal.reason;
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

async function renderPicture(job: RenderJob, output: string, signal: AbortSignal, report: Report): Promise<void> {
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

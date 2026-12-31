import path from 'node:path';
import type { ExportStage } from '../core/export.ts';
import { toolchains } from '../server/ffmpeg.ts';
import { remove, writeJson } from '../server/files.ts';
import { faultOf } from './check.ts';
import { hostJob, type Run } from './host.ts';
import { joinVideo } from './join.ts';
import type { RenderJob, RenderReport } from './messages.ts';
import { mixSound } from './mixdown.ts';
import { drawParts, PARTS_FILE, type NamedPart } from './parts.ts';

/** Renders one video. */

type Report = (stage: ExportStage, fraction: number) => void;

export const run: Run<RenderJob, RenderReport> = async (job, context) => {
  let last = '';
  const report: Report = (stage, value) => {
    const fraction = Math.floor(value * 1000) / 1000;
    const key = `${stage}/${fraction}`;
    if (key !== last) context.report({ stage, fraction });
    last = key;
  };
  await render(job, context.signal, report);
};
hostJob(run);

async function render(job: RenderJob, cancelled: AbortSignal, report: Report): Promise<void> {
  report('preparing', 0);
  const [tools] = await toolchains();
  if (!tools) throw new Error('No usable FFmpeg was found');
  const sound = `${job.output}.sound.raw`;
  const failed = new AbortController();
  const signal = AbortSignal.any([cancelled, failed.signal]);
  // A problem in one stops the other.
  const together = <Result>(task: Promise<Result>) =>
    task.catch((error: unknown) => {
      failed.abort(error);
      throw failed.signal.reason;
    });
  try {
    // The sound takes a fraction of the time of the picture.
    const [mix, parts] = await Promise.all([
      together(mixSound({ document: job.document, sources: job.files, tools, signal }, sound)),
      together(
        drawParts(job, {
          ...{ tools, signal },
          onPreparing: (fraction) => report('preparing', fraction),
          onProgress: (fraction) => report('rendering', fraction),
        }),
      ),
    ]);
    signal.throwIfAborted();
    report('finishing', 1);
    const { fps, loudness } = job.document.settings;
    await joinVideo(parts.map(({ file }) => file), mix, job.output, { tools, signal, fps, loudness });
    const fault = await faultOf(job.output, { frames: parts.at(-1)!.until, fps, tools, signal });
    if (fault) throw new Error(`The finished video is not what was planned: ${fault}`);
    const made: NamedPart[] = parts.map(({ name, from, until }) => ({ name, from, until }));
    await writeJson(path.join(path.dirname(job.output), PARTS_FILE), made);
  } finally {
    await remove(sound);
  }
}

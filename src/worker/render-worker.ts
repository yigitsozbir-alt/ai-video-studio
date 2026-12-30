import { ensureBrowser, makeCancelSignal, openBrowser, renderMedia, selectComposition } from '@remotion/renderer';
import type { ExportStage } from '../core/export.ts';
import { COMPOSITION_ID, type ClipSource, type StudioProps } from '../remotion/props.ts';
import { ensureBundle } from './bundle.ts';
import { startMediaServer } from './media-server.ts';
import type { FromWorker, RenderJob, ToWorker } from './messages.ts';

/**
 * Renders one video and exits. Runs as its own process, because rendering is
 * heavy and must never slow down or take down the web server.
 */

const { cancel, cancelSignal } = makeCancelSignal();
let cancelled = false;

function stop(): void {
  cancelled = true;
  cancel();
}

/** Resolves once the message has left this process, so exiting cannot drop it. */
function send(message: FromWorker): Promise<void> {
  return new Promise((resolve) => {
    if (process.connected) process.send?.(message, () => resolve());
    else resolve();
  });
}

function report(stage: ExportStage, fraction: number): void {
  if (!cancelled) void send({ type: 'progress', stage, fraction });
}

async function render(job: RenderJob): Promise<void> {
  report('preparing', 0);
  const serveUrl = await ensureBundle((percent) => report('preparing', percent / 100));
  // Downloads Chrome Headless Shell the first time, unless another one is configured.
  await ensureBrowser({
    browserExecutable: job.browserExecutable,
    logLevel: 'warn',
    onBrowserDownload: () => ({
      version: null,
      onProgress: ({ percent }) => report('preparing', percent),
    }),
  });
  if (cancelled) return;

  const paths = Object.values(job.files).flatMap(({ picture, audio }) => [picture, audio]);
  const media = await startMediaServer(paths.filter((file) => file !== null));
  const browser = await openBrowser('chrome', {
    browserExecutable: job.browserExecutable,
    chromeMode: 'headless-shell',
    logLevel: 'warn',
  });
  try {
    const address = (file: string | null) => (file === null ? null : media.url(file));
    const sources = Object.fromEntries(
      Object.entries(job.files).map(([assetId, { picture, audio }]): [string, ClipSource] => [
        assetId,
        { picture: address(picture), audio: address(audio) },
      ]),
    );
    const inputProps: StudioProps = { document: job.document, sources, shortSide: job.shortSide };
    const shared = {
      serveUrl,
      inputProps,
      puppeteerInstance: browser,
      logLevel: 'warn',
      // Decoding a large original on a busy machine can take a while.
      timeoutInMilliseconds: 120_000,
    } as const;
    const composition = await selectComposition({ ...shared, id: COMPOSITION_ID });
    if (cancelled) return;
    await renderMedia({
      ...shared,
      composition,
      codec: 'h264',
      crf: job.crf,
      x264Preset: 'veryfast',
      pixelFormat: 'yuv420p',
      colorSpace: 'bt709',
      jpegQuality: 95,
      audioCodec: 'aac',
      audioBitrate: '192k',
      outputLocation: job.output,
      concurrency: job.concurrency,
      cancelSignal,
      // Null sends no usage data. A key is only needed by companies, see the README.
      licenseKey: job.licenseKey,
      onProgress: ({ progress, stitchStage }) =>
        report(stitchStage === 'muxing' ? 'finishing' : 'rendering', progress),
    });
  } finally {
    await Promise.allSettled([browser.close({ silent: true }), media.close()]);
  }
}

process.on('message', async (message: ToWorker) => {
  if (message.type === 'cancel') return stop();
  try {
    await render(message.job);
    if (!cancelled) await send({ type: 'done' });
  } catch (error) {
    if (!cancelled) {
      console.error(error);
      await send({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
  }
  process.exit();
});

// The server is gone, so nobody is waiting for this video any more.
process.on('disconnect', () => {
  stop();
  setTimeout(() => process.exit(1), 5000).unref();
});

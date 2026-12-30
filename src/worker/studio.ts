import { ensureBrowser, makeCancelSignal, openBrowser, renderFrames, renderMedia, selectComposition } from '@remotion/renderer';
import type { MediaInfo } from '../core/asset.ts';
import type { ProjectDocument } from '../core/document.ts';
import { COMPOSITION_ID, EFFECT_BACKEND, type ClipSource, type StudioProps } from '../remotion/props.ts';
import { ensureBundle } from './bundle.ts';
import { startMediaServer } from './media-server.ts';

/** Files on disk, by asset. */
export type PictureFiles = Record<string, { picture: string | null; media: MediaInfo }>;

interface Setup {
  files: PictureFiles;
  browserExecutable: string | null;
  signal: AbortSignal;
  /** Bundling and the first download of the browser, from 0 to 1. */
  onProgress?: (fraction: number) => void;
}

interface VideoOptions {
  shortSide: number;
  /** x264 quality: lower is better and larger. */
  crf: number;
  concurrency: number | null;
  licenseKey: string | null;
  output: string;
  onProgress?: (fraction: number) => void;
}

/**
 * A browser that can draw documents. Opening it takes a moment, so whoever
 * draws several times keeps it open.
 */
export interface Studio {
  /** Writes the picture of the whole document, without sound. */
  renderVideo: (document: ProjectDocument, options: VideoOptions) => Promise<void>;
  /** JPEG pictures of single frames, in the order they were asked for. */
  renderStills: (document: ProjectDocument, frames: number[], shortSide: number) => Promise<Buffer[]>;
  close: () => Promise<void>;
}

export async function openStudio({ files, browserExecutable, signal, onProgress }: Setup): Promise<Studio> {
  const serveUrl = await ensureBundle((percent) => onProgress?.(percent / 100));
  // Downloads Chrome Headless Shell the first time, unless another one is configured.
  await ensureBrowser({
    browserExecutable,
    logLevel: 'warn',
    onBrowserDownload: () => ({ version: null, onProgress: ({ percent }) => onProgress?.(percent) }),
  });
  signal.throwIfAborted();

  const pictures = Object.values(files).map(({ picture }) => picture);
  const server = await startMediaServer(pictures.filter((file) => file !== null));
  const browser = await openBrowser('chrome', { browserExecutable, chromeMode: 'headless-shell', logLevel: 'warn' }).catch(
    async (error: unknown) => {
      await server.close();
      throw error;
    },
  );
  const { cancel, cancelSignal } = makeCancelSignal();
  signal.addEventListener('abort', cancel, { once: true });

  const sources = Object.fromEntries(
    Object.entries(files).map(([assetId, { picture, media }]): [string, ClipSource] => [
      assetId,
      { picture: picture === null ? null : server.url(picture), audio: null, media, speech: null },
    ]),
  );
  const prepare = async (document: ProjectDocument, shortSide: number) => {
    const inputProps: StudioProps = { document, sources, shortSide, silent: true };
    const shared = {
      serveUrl,
      inputProps,
      puppeteerInstance: browser,
      preferredEffectBackend: EFFECT_BACKEND,
      logLevel: 'warn',
      // Decoding a large original on a busy machine can take a while.
      timeoutInMilliseconds: 120_000,
    } as const;
    const composition = await selectComposition({ ...shared, id: COMPOSITION_ID });
    signal.throwIfAborted();
    return { ...shared, composition, cancelSignal, muted: true };
  };

  return {
    async renderVideo(document, { shortSide, crf, concurrency, licenseKey, output, onProgress }) {
      await renderMedia({
        ...(await prepare(document, shortSide)),
        codec: 'h264',
        crf,
        x264Preset: 'veryfast',
        pixelFormat: 'yuv420p',
        colorSpace: 'bt709',
        jpegQuality: 95,
        outputLocation: output,
        concurrency,
        // Null sends no usage data. A key is only needed by companies, see the README.
        licenseKey,
        onProgress: ({ progress }) => onProgress?.(progress),
      });
    },

    async renderStills(document, frames, shortSide) {
      const wanted = Array.from(new Set(frames)).toSorted((a, b) => a - b);
      if (wanted.length === 0) return [];
      const pictures = new Map<number, Buffer>();
      await renderFrames({
        ...(await prepare(document, shortSide)),
        frames: wanted,
        outputDir: null,
        imageFormat: 'jpeg',
        jpegQuality: 88,
        onStart: () => {},
        onFrameUpdate: () => {},
        onFrameBuffer: (buffer, frame) => {
          pictures.set(frame, buffer);
        },
      });
      return frames.map((frame) => pictures.get(frame)!);
    },

    async close() {
      signal.removeEventListener('abort', cancel);
      await Promise.allSettled([browser.close({ silent: true }), server.close()]);
    },
  };
}

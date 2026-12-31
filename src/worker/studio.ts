import { setTimeout as pause } from 'node:timers/promises';
import { ensureBrowser, makeCancelSignal, openBrowser, renderFrames, renderMedia, selectComposition } from '@remotion/renderer';
import type { MediaInfo } from '../core/asset.ts';
import { assetOf, type ProjectDocument } from '../core/document.ts';
import { sceneOf, type Scene } from '../core/scene.ts';
import { EFFECT_BACKEND, SCENE_ID, type PictureSource, type SceneProps } from '../remotion/props.ts';
import { ensureBundle } from './bundle.ts';
import { guardLocalServers } from './local-servers.ts';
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

/** How videos are written. Only what was written alike can be joined without being written again. */
export const VIDEO_FORMAT = {
  codec: 'h264',
  x264Preset: 'veryfast',
  pixelFormat: 'yuv420p',
  colorSpace: 'bt709',
  jpegQuality: 95,
} as const;

/**
 * How often something is drawn before it counts as failed. All of it lies on
 * this computer, so what goes wrong often does so only for a moment, like a
 * connection to one of the servers here that breaks.
 */
const ATTEMPTS = 3;

interface VideoOptions {
  shortSide: number;
  /** x264 quality: lower is better and larger. */
  crf: number;
  licenseKey: string | null;
  output: string;
  onProgress?: (fraction: number) => void;
}

/**
 * Draws in browsers without a window. Opening one takes a moment, so whoever
 * draws several times keeps the studio open.
 */
export interface Studio {
  /**
   * Writes the picture of a scene, without sound. What is written at the same
   * time gets a browser of its own, because the pages of one browser wait for
   * each other.
   */
  renderVideo: (scene: Scene, options: VideoOptions) => Promise<void>;
  /** JPEG pictures of single frames, in the order they were asked for. */
  renderStills: (document: ProjectDocument, frames: number[], shortSide: number) => Promise<Buffer[]>;
  close: () => Promise<void>;
}

export async function openStudio({ files, browserExecutable, signal, onProgress }: Setup): Promise<Studio> {
  guardLocalServers();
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
  const sources = Object.fromEntries(
    Object.entries(files).map(([assetId, { picture, media }]): [string, PictureSource] => [
      assetId,
      { picture: picture === null ? null : server.url(picture), media },
    ]),
  );
  const closed = new AbortController();
  const over = AbortSignal.any([signal, closed.signal]);
  const { cancel, cancelSignal } = makeCancelSignal();
  over.addEventListener('abort', cancel, { once: true });

  const chrome = { browserExecutable, chromeMode: 'headless-shell', logLevel: 'warn' } as const;
  const browsers = new Set<Browser>();
  const crashed = new Set<Browser>();
  const idle: Browser[] = [];
  const open = async (): Promise<Browser> => {
    const browser = await openBrowser('chrome', chrome);
    browsers.add(browser);
    browser.connection.transport.websocket.addEventListener('close', () => crashed.add(browser));
    return browser;
  };
  const close = async () => {
    // What is still being drawn would take this for a crash, and open another browser.
    closed.abort();
    await Promise.allSettled([...Array.from(browsers, (browser) => browser.close({ silent: true })), server.close()]);
  };
  try {
    // Shows whether it works at all.
    idle.push(await open());
  } catch (error) {
    await close();
    throw error;
  }

  /** Everything both ways of drawing need. */
  const prepare = async (browser: Browser, scene: Scene, shortSide: number) => {
    const used = new Set(scene.pieces.map(({ clip }) => assetOf(clip)));
    const inputProps: SceneProps = {
      ...{ scene, shortSide },
      sources: Object.fromEntries(Object.entries(sources).filter(([assetId]) => used.has(assetId))),
    };
    const shared = {
      ...chrome,
      serveUrl,
      inputProps,
      puppeteerInstance: browser,
      preferredEffectBackend: EFFECT_BACKEND,
      // Decoding a large original on a busy machine can take a while.
      timeoutInMilliseconds: 120_000,
    } as const;
    const composition = await selectComposition({ ...shared, id: SCENE_ID });
    over.throwIfAborted();
    return { ...shared, composition, cancelSignal, muted: true };
  };
  const takeIdle = (): Browser | undefined => {
    let browser = idle.pop();
    while (browser && crashed.has(browser)) browser = idle.pop();
    return browser;
  };
  const draw = async (
    scene: Scene,
    shortSide: number,
    write: (prepared: Awaited<ReturnType<typeof prepare>>) => Promise<unknown>,
  ): Promise<void> => {
    for (let attempt = 1; ; attempt += 1) {
      let browser = attempt === 1 ? takeIdle() : undefined;
      try {
        browser ??= await open();
        // When it crashes, Remotion goes on in another one. That one is gone afterwards.
        await write(await prepare(browser, scene, shortSide));
        idle.push(browser);
        return;
      } catch (error) {
        await browser?.close({ silent: true }).catch(() => {});
        if (attempt < ATTEMPTS && !over.aborted) {
          console.warn('Could not draw, trying again in another browser:', error);
          await pause(attempt * 1000, null, { signal: over }).catch(() => {});
        }
        if (attempt === ATTEMPTS || over.aborted) throw error;
      }
    }
  };

  return {
    renderVideo: (scene, { shortSide, crf, licenseKey, output, onProgress }) =>
      draw(scene, shortSide, (prepared) =>
        renderMedia({
          ...prepared,
          ...VIDEO_FORMAT,
          crf,
          outputLocation: output,
          concurrency: 1,
          // Null sends no usage data. A key is only needed by companies, see the README.
          licenseKey,
          onProgress: ({ progress }) => onProgress?.(progress),
        }),
      ),

    async renderStills(document, frames, shortSide) {
      const wanted = Array.from(new Set(frames)).toSorted((a, b) => a - b);
      if (wanted.length === 0) return [];
      const media = Object.fromEntries(Object.entries(files).map(([assetId, file]) => [assetId, file.media]));
      const pictures = new Map<number, Buffer>();
      await draw(sceneOf(document, media), shortSide, (prepared) =>
        renderFrames({
          ...prepared,
          frames: wanted,
          outputDir: null,
          imageFormat: 'jpeg',
          jpegQuality: 88,
          onStart: () => {},
          onFrameUpdate: () => {},
          onFrameBuffer: (buffer, frame) => {
            pictures.set(frame, buffer);
          },
        }),
      );
      return frames.map((frame) => pictures.get(frame)!);
    },

    close,
  };
}

type Browser = Awaited<ReturnType<typeof openBrowser>>;

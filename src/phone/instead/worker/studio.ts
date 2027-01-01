import { Buffer } from 'buffer';
import { renderFramesOnWeb, renderMediaOnWeb } from '@remotion/web-renderer';
import type { ComponentType } from 'react';
import { assetOf } from '../../../core/document.ts';
import { sceneOf, type Scene } from '../../../core/scene.ts';
import { EFFECT_BACKEND, outputSize, SCENE_ID, type PictureSource, type SceneProps } from '../../../remotion/props.ts';
import { SceneView } from '../../../remotion/SceneView.tsx';
import type * as server from '../../../worker/studio.ts';
import { addressOf } from '../../addresses.ts';
import { disk, toBytes } from '../../disk/disk.ts';
import { inForeground } from '../../foreground.ts';
import { setTimeout as sleep } from '../../node/timers.ts';

export type { PictureFiles, Studio } from '../../../worker/studio.ts';

/** How videos are written. What another browser wrote, or another version of it, may not fit onto the rest of a film. */
export const VIDEO_FORMAT = { codec: 'h264', keyframes: 2, browser: typeof navigator === 'undefined' ? '' : navigator.userAgent } as const;

/** Bits for a pixel at 30 pictures a second, for the quality that x264 calls 23. Six steps less need twice as many. */
const BITS = 0.16;
const STANDARD = 23;
/** Memory for pictures of the footage that were decoded. The engine takes no less than this. */
const CACHE = 256 * 2 ** 20;
/** Stills that are drawn before the first of them is given back. */
const STILLS = 12;
/** How often something is drawn before it counts as failed, and milliseconds before the next time. */
const ATTEMPTS = 3;
const PAUSE = 1000;

const View: ComponentType<SceneProps> = SceneView;

function bitrateFor({ width, height }: { width: number; height: number }, fps: number, crf: number): number {
  // Twice as many pictures are more alike, so they do not need twice the space.
  return Math.round(BITS * width * height * 30 * Math.sqrt(fps / 30) * 2 ** ((STANDARD - crf) / 6));
}

/** Draws in the page itself. The engine does so out of sight and one thing after the other. */
export const openStudio: typeof server.openStudio = async ({ files, signal, onProgress }) => {
  onProgress?.(1);

  /** Everything both ways of drawing need. */
  const prepare = async (scene: Scene, shortSide: number) => {
    const used = new Set(scene.pieces.map(({ clip }) => assetOf(clip)));
    const sources: Record<string, PictureSource> = {};
    for (const [assetId, { picture, media }] of Object.entries(files)) {
      if (!used.has(assetId)) continue;
      const type = media.kind === 'image' ? 'image/jpeg' : 'video/mp4';
      sources[assetId] = { picture: picture === null ? null : await addressOf(picture, type), media };
    }
    const inputProps = { scene, sources, shortSide } satisfies SceneProps;
    const composition = {
      id: SCENE_ID,
      component: View,
      ...outputSize(scene.aspect, shortSide),
      fps: scene.fps,
      durationInFrames: Math.max(1, scene.length),
      defaultProps: inputProps,
    };
    return {
      composition,
      inputProps,
      signal,
      preferredEffectBackend: EFFECT_BACKEND,
      mediaCacheSizeInBytes: CACHE,
      logLevel: 'warn',
      delayRenderTimeoutInMilliseconds: 120_000,
    } as const;
  };
  const draw = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await inForeground(signal, work);
      } catch (error) {
        signal.throwIfAborted();
        if (attempt === ATTEMPTS) throw error;
        console.warn('Could not draw, trying again:', error);
        await sleep(attempt * PAUSE, undefined, { signal });
      }
    }
  };

  return {
    async renderVideo(scene, { shortSide, crf, licenseKey, output, onProgress }) {
      const prepared = await prepare(scene, shortSide);
      const video = await draw(async () => {
        const { getBlob } = await renderMediaOnWeb({
          ...prepared,
          muted: true,
          container: 'mp4',
          videoCodec: VIDEO_FORMAT.codec,
          videoBitrate: bitrateFor(prepared.composition, scene.fps, crf),
          keyframeIntervalInSeconds: VIDEO_FORMAT.keyframes,
          // Everything else on the page can wait a little.
          pageResponsiveness: 'low',
          licenseKey,
          onProgress: ({ progress }) => onProgress?.(progress),
        });
        return getBlob();
      });
      await disk().write(output, await toBytes(video));
    },

    async renderStills(document, frames, shortSide) {
      const wanted = Array.from(new Set(frames)).toSorted((a, b) => a - b);
      const media = Object.fromEntries(Object.entries(files).map(([assetId, file]) => [assetId, file.media]));
      const pictures = new Map<number, Buffer>();
      const prepared = await prepare(sceneOf(document, media), shortSide);
      while (wanted.length > 0) {
        const batch = wanted.splice(0, STILLS);
        const stills = await draw(() => renderFramesOnWeb({ ...prepared, frames: batch, transparent: false }));
        for (const [index, still] of stills.entries()) {
          const picture = await still.blob({ format: 'jpeg', quality: 0.88 });
          pictures.set(batch[index]!, Buffer.from(await picture.arrayBuffer()));
          // Safari only gives the memory back then.
          Object.assign(await still.canvas(), { width: 0, height: 0 });
        }
      }
      return frames.map((frame) => pictures.get(frame)!);
    },

    async close() {},
  };
};

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import type { MediaInfo } from '../../src/core/asset.ts';
import { createDocument, createTrack, DEFAULT_LAYOUT, NEUTRAL_LOOK, type ImageClip, type ProjectDocument } from '../../src/core/document.ts';
import { sceneOf } from '../../src/core/scene.ts';
import { createClip } from '../../src/core/timeline.ts';
import { toolchains } from '../../src/server/ffmpeg.ts';
import { sharp } from '../../src/server/sharp.ts';
import { drawParts } from '../../src/worker/parts.ts';
import { reducePhotos } from '../../src/worker/photos.ts';
import type { PictureFiles } from '../../src/worker/studio.ts';
import { ffmpegBundled, temporaryDirectory } from '../support/media.ts';

const { signal } = new AbortController();
const PHOTO: MediaInfo = { kind: 'image', duration: 0, hasAudio: false, width: 2880, height: 1620, fps: 0 };

let directory: string;
let remove: () => Promise<void>;
beforeEach(async () => {
  ({ directory, remove } = await temporaryDirectory('photos'));
});
afterEach(() => remove());

const photo = (assetId: string, change: Partial<ImageClip> = {}): ImageClip => ({
  ...(createClip(assetId, PHOTO, 30) as ImageClip),
  ...{ duration: 12, ...change },
});

function documentOf(...clips: ImageClip[]): ProjectDocument {
  return { ...createDocument('Deneme'), tracks: clips.map((clip) => ({ ...createTrack('video'), clips: [clip] })) };
}

/** Every third column is white. A film that shows it smaller can only show how bright it is. */
async function fineLines(file: string, { width, height }: { width: number; height: number }): Promise<string> {
  const pixels = Buffer.from(Array.from({ length: width * height }, (_, index) => ((index % width) % 3 === 0 ? 255 : 0)));
  await sharp(pixels, { raw: { width, height, channels: 1 } }).png().toFile(file);
  return file;
}

const sizeOf = async (file: string) => {
  const { width, height, hasAlpha } = await sharp(file).metadata();
  return { width, height, hasAlpha };
};

describe('photos in the export', () => {
  it('get as many pixels as the film shows of them', async () => {
    const flat = (name: string, width: number, height: number, alpha: number) =>
      sharp({ create: { width, height, channels: 4, background: { r: 90, g: 120, b: 60, alpha } } }).png().toFile(path.join(directory, name));
    await Promise.all([flat('large.png', 2880, 1620, 0.5), flat('small.png', 300, 168, 1), flat('unused.png', 2880, 1620, 1)]);
    const files: PictureFiles = {
      large: { picture: path.join(directory, 'large.png'), media: PHOTO },
      small: { picture: path.join(directory, 'small.png'), media: { ...PHOTO, width: 300, height: 168 } },
      unused: { picture: path.join(directory, 'unused.png'), media: PHOTO },
    };
    const original = await readFile(files.large!.picture!);
    const pane = { x: 0, y: 0, width: 0.25, height: 0.25, radius: 0 };
    const motion = { easing: 'linear' as const, keys: [{ at: 0, x: 0, y: 0, scale: 1 }, { at: 12, x: 0, y: 0, scale: 1.5 }] };
    // Once in a corner, once in full, while the camera comes closer.
    const scenes = [documentOf(photo('large', { pane }), photo('small')), documentOf(photo('large', { motion }))].map((document) =>
      sceneOf(document, Object.fromEntries(Object.entries(files).map(([id, { media }]) => [id, media]))),
    );
    const reduced = await reducePhotos(files, scenes, { shortSide: 360, signal });

    expect(await sizeOf(reduced.large!.picture!)).toEqual({ width: 960, height: 540, hasAlpha: true });
    // What is known about it stays the same, because that decides where it is on the screen.
    expect(reduced.large!.media).toBe(PHOTO);
    expect(reduced.small).toEqual(files.small);
    expect(reduced.unused).toEqual(files.unused);
    expect(await readFile(files.large!.picture!)).toEqual(original);
    expect(await readdir(directory)).toHaveLength(4);
  });

  it('keep the brightness of detail that is too fine to be seen', async () => {
    const [tools] = await toolchains();
    const picture = await fineLines(path.join(directory, 'fine.png'), PHOTO);
    const look = { ...NEUTRAL_LOOK, saturation: -0.1 };
    const [part] = await drawParts(
      {
        document: { ...documentOf(photo('fine', { layout: DEFAULT_LAYOUT })), look },
        files: { fine: { picture, media: PHOTO, audio: null, speech: null, turn: 0 } },
        ...{ output: path.join(directory, 'video.mp4'), parts: path.join(directory, 'parts'), earlier: [] },
        ...{ shortSide: 360, crf: 17, concurrency: 1, browserExecutable: installedHeadlessShell() ?? null, licenseKey: null },
      },
      { tools: tools!, signal, onPreparing: () => {}, onProgress: () => {} },
    );
    const png = await ffmpegBundled(['-i', part!.file, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
    const { channels } = await sharp(png).greyscale().stats();
    // An even grey. The browser alone leaves stripes, which move when the camera does.
    expect(channels[0]!.mean).toBeGreaterThan(75);
    expect(channels[0]!.mean).toBeLessThan(95);
    expect(channels[0]!.stdev).toBeLessThan(4);
  }, 60_000);
});

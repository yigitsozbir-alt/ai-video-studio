import { neededSize, type Size } from '../core/framing.ts';
import type { Scene } from '../core/scene.ts';
import { outputSize } from '../remotion/props.ts';
import { mapLimited } from '../server/parallel.ts';
import { sharp } from '../server/sharp.ts';
import type { PictureFiles } from './studio.ts';

/**
 * A photo has many times the pixels that a film shows of it. The browser would
 * work through all of them for every frame, and it reduces pictures so roughly
 * that fine detail flickers while the camera moves. So they are reduced before
 * it gets them, once and carefully. The copies are written next to the photos.
 */
export async function reducePhotos(
  files: PictureFiles,
  scenes: Scene[],
  { shortSide, signal }: { shortSide: number; signal: AbortSignal },
): Promise<PictureFiles> {
  const needed = new Map<string, Size>();
  for (const { aspect, pieces } of scenes) {
    for (const { clip } of pieces) {
      const media = clip.kind === 'image' ? files[clip.assetId]?.media : undefined;
      if (clip.kind !== 'image' || !media) continue;
      const size = neededSize(clip, media, outputSize(aspect, shortSide));
      if (size.width > (needed.get(clip.assetId)?.width ?? 0)) needed.set(clip.assetId, size);
    }
  }
  const reduced = await mapLimited(Array.from(needed), 4, async ([assetId, size]) => {
    signal.throwIfAborted();
    const file = files[assetId]!;
    if (!file.picture || size.width >= (await sharp(file.picture).metadata()).width) return [assetId, file] as const;
    const picture = `${file.picture}.${size.width}.webp`;
    await sharp(file.picture).resize({ ...size, fit: 'fill' }).webp({ quality: 95 }).toFile(picture);
    return [assetId, { ...file, picture }] as const;
  });
  return { ...files, ...Object.fromEntries(reduced) };
}

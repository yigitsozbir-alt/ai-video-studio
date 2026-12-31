import type { Size } from '../core/framing.ts';
import { sharp } from '../server/sharp.ts';

/** Writes a copy of this size next to a photo and returns its path. A photo that is no larger stays as it is. */
export async function smallerCopy(photo: string, size: Size): Promise<string> {
  if (size.width >= (await sharp(photo).metadata()).width) return photo;
  const copy = `${photo}.${size.width}.webp`;
  await sharp(photo).resize({ ...size, fit: 'fill' }).webp({ quality: 95 }).toFile(copy);
  return copy;
}

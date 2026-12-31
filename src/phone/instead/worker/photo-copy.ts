import type * as server from '../../../worker/photo-copy.ts';
import { disk, toBlob, toBytes } from '../../disk/disk.ts';
import { onCanvas } from '../../media/canvas.ts';
import { isSeeThrough, openPhoto, photoType } from '../../media/photo.ts';

export const smallerCopy: typeof server.smallerCopy = async (photo, size) => {
  const contents = toBlob(await disk().read(photo));
  const type = await photoType(contents);
  if (!type) throw new Error(`${photo} is not a picture`);
  const picture = await openPhoto(contents, type);
  try {
    if (size.width >= picture.width) return photo;
    const isTransparent = await isSeeThrough(picture, type);
    const smaller = await onCanvas(size, (context, canvas) => {
      context.drawImage(picture, 0, 0, size.width, size.height);
      return canvas.convertToBlob(isTransparent ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.95 });
    });
    const copy = `${photo}.${size.width}.webp`;
    await disk().write(copy, await toBytes(smaller));
    return copy;
  } finally {
    picture.close();
  }
};

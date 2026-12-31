import type { Size } from './canvas.ts';
import { onCanvas, within } from './canvas.ts';

/** How many bytes tell what kind of file it is. */
const START = 16;
const HEIF = new Set(['heic', 'heix', 'heim', 'heis', 'mif1', 'avif']);

/** What kind of picture a file is. Null when it is none. Videos must not be tried as pictures, because browsers read all of them first. */
export async function photoType(contents: Blob): Promise<string | null> {
  const start = new TextDecoder('latin1').decode(await contents.slice(0, START).arrayBuffer());
  if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (start.startsWith('\x89PNG')) return 'image/png';
  if (start.startsWith('GIF8')) return 'image/gif';
  if (start.startsWith('RIFF') && start.slice(8, 12) === 'WEBP') return 'image/webp';
  if (start.startsWith('II*\0') || start.startsWith('MM\0*')) return 'image/tiff';
  if (start.slice(4, 8) === 'ftyp' && HEIF.has(start.slice(8, 12))) return start.slice(8, 12) === 'avif' ? 'image/avif' : 'image/heic';
  return null;
}

/** Opens a picture the right way up. Whoever does that has to close it. */
export async function openPhoto(contents: Blob, type: string): Promise<ImageBitmap> {
  const typed = contents.slice(0, contents.size, type);
  try {
    return await createImageBitmap(typed, { imageOrientation: 'from-image' });
  } catch (error) {
    // Safari shows the photos of iPhones, but may not open them in this way.
    if (typeof Image === 'undefined') throw error;
    const url = URL.createObjectURL(typed);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return await createImageBitmap(image);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Whether something shines through. Many files could be transparent and are not. */
export function isSeeThrough(photo: ImageBitmap, type: string): Promise<boolean> {
  if (type === 'image/jpeg' || type === 'image/heic') return Promise.resolve(false);
  const size: Size = within(photo, 256);
  return onCanvas(size, (context) => {
    context.drawImage(photo, 0, 0, size.width, size.height);
    const { data } = context.getImageData(0, 0, size.width, size.height);
    for (let at = 3; at < data.length; at += 4) if (data[at]! < 255) return true;
    return false;
  });
}

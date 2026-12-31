import { readFrame } from '../director/frames.ts';
import { toolchains } from './ffmpeg.ts';
import { writeInPlace } from './files.ts';
import { mapLimited } from './parallel.ts';
import { sharp } from './sharp.ts';

/** A picture is good enough when it shows nearly as much as the best one. */
const ENOUGH = 0.92;
/** Pixels of the long side. */
const LONGEST = 1280;

interface Film {
  file: string;
  /** Seconds. */
  duration: number;
  width: number;
  height: number;
}

/**
 * Makes the picture that a finished film shows before it plays: the first of
 * the given moments with light and detail. The first frame would not do,
 * because many films open on black.
 */
export async function makeFilmCover(film: Film, moments: readonly number[], target: string): Promise<void> {
  const [tools] = await toolchains();
  if (!tools) throw new Error('There is no FFmpeg');
  const side = Math.min(LONGEST, Math.max(film.width, film.height));
  const signal = AbortSignal.timeout(60_000);
  const pictures = await mapLimited(moments, 3, async (second) => {
    const { data, ...size } = await readFrame({ kind: 'video', ...film }, second, { width: side, height: side }, { tools, signal });
    const picture = sharp(data, { raw: { ...size, channels: 3 } });
    // Low for dark, empty and blurred pictures.
    return { picture, detail: (await picture.stats()).entropy };
  });
  const best = Math.max(...pictures.map(({ detail }) => detail));
  const { picture } = pictures.find(({ detail }) => detail >= best * ENOUGH)!;
  await writeInPlace(target, await picture.webp({ quality: 82 }).toBuffer());
}

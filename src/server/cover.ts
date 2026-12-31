import { readFrame } from '../director/frames.ts';
import { toCover, type RawPicture } from '../director/pictures.ts';
import { toolchains } from './ffmpeg.ts';
import { writeInPlace } from './files.ts';
import { mapLimited } from './parallel.ts';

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
    const picture = await readFrame({ kind: 'video', ...film }, second, { width: side, height: side }, { tools, signal });
    return { picture, detail: detailOf(picture) };
  });
  const best = Math.max(...pictures.map(({ detail }) => detail));
  const { picture } = pictures.find(({ detail }) => detail >= best * ENOUGH)!;
  await writeInPlace(target, await toCover(picture));
}

/** Bits that the light of a pixel tells on average. Low for dark, empty and blurred pictures. */
function detailOf({ data }: RawPicture): number {
  const counts = new Uint32Array(256);
  for (let at = 0; at < data.length; at += 3) counts[Math.round(0.2126 * data[at]! + 0.7152 * data[at + 1]! + 0.0722 * data[at + 2]!)]! += 1;
  const shares = Array.from(counts, (count) => (count * 3) / data.length).filter((share) => share > 0);
  return shares.reduce((sum, share) => sum - share * Math.log2(share), 0);
}

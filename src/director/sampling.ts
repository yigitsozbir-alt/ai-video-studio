import type { PictureMeasures } from '../core/analysis.ts';

/** Chooses the seconds of a video that somebody has to see to know what happens in it. */

/** Pictures per second of a scene in which nothing moves, and the most that are ever useful. */
const CALM = 0.3;
const BUSY = 2.5;
/** Long videos are seen at least this often, in seconds, unless there is a budget. */
const LEAST_PER_VIDEO = 3;

export interface Watching {
  id: string;
  duration: number;
  picture: PictureMeasures | null;
}

/** How many pictures each moment deserves, in pictures per second. */
function interestOf({ duration, picture }: Watching): { step: number; rates: number[] } {
  if (!picture || picture.action.length === 0) return { step: duration || 1, rates: [CALM * 2] };
  const { step, action, panX, panY, zoom } = picture;
  const rates = action.map((value, index) => {
    const camera = Math.hypot(panX[index] ?? 0, panY[index] ?? 0) / 30 + Math.abs(zoom[index] ?? 0) / 25;
    return Math.min(BUSY, CALM + value / 8 + camera);
  });
  return { step, rates };
}

/** Seconds to look at, by video. Calm stretches get few of them, and everything together stays within the budget. */
export function chooseSeconds(videos: readonly Watching[], budget: number): Map<string, number[]> {
  const interests = videos.map((video) => ({ video, ...interestOf(video) }));
  const wanted = interests.reduce((sum, { step, rates }) => sum + rates.reduce((total, rate) => total + rate * step, 0), 0);
  const least = videos.length * LEAST_PER_VIDEO;
  const share = Math.min(1, Math.max(0, budget - least) / Math.max(1, wanted));
  return new Map(interests.map(({ video, step, rates }) => [video.id, secondsOf(video, step, rates, share)]));
}

function secondsOf({ duration, picture }: Watching, step: number, rates: number[], share: number): number[] {
  const edge = Math.min(0.2, duration / 4);
  const last = Math.max(0, duration - edge);
  const chosen = [edge];
  let owed = 0;
  for (const [index, rate] of rates.entries()) {
    owed += rate * step * share;
    if (owed < 1) continue;
    owed -= Math.floor(owed);
    chosen.push((index + 0.5) * step);
  }
  // Where the source is edited already, every shot is seen at least once.
  for (const cut of picture?.cuts ?? []) chosen.push(cut + 0.2);
  if (duration > 1) chosen.push(last);
  while (chosen.length < LEAST_PER_VIDEO && duration > 1.5) chosen.push(duration / 2);

  const sorted = chosen.filter((second) => second <= last).toSorted((a, b) => a - b);
  const apart = Math.min(0.3, duration / 6);
  return sorted.filter((second, index) => index === 0 || second - sorted[index - 1]! >= apart).map((second) => Math.round(second * 10) / 10);
}

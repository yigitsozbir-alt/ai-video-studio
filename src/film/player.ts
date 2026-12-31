import { useEffect, useState, type RefObject } from 'react';
import type { EditShot } from '@/core/edit';

export type PlayerRef = RefObject<HTMLVideoElement | null>;

/** Moves the video, whether it plays or not. */
export function showMoment(video: PlayerRef, second: number): void {
  if (video.current) video.current.currentTime = second;
}

/** Index of the shot that the video shows, -1 before it was played. */
export function usePlayingShot(shots: readonly EditShot[], video: PlayerRef): number {
  const [index, setIndex] = useState(-1);
  useEffect(() => {
    const player = video.current;
    if (!player) return;
    const look = () => setIndex(player.played.length === 0 ? -1 : shots.findLastIndex(({ start }) => start <= player.currentTime));
    player.addEventListener('timeupdate', look);
    return () => player.removeEventListener('timeupdate', look);
  }, [shots, video]);
  return index;
}

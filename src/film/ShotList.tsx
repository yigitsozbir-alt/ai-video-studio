import type { Asset } from '@/core/asset';
import type { EditShot } from '@/core/edit';
import { formatDuration } from '@/core/time';
import { cx } from '@/ui/cx';
import { showMoment, usePlayingShot, type PlayerRef } from './player';
import { SourceFrame } from './SourceFrame';

interface ShotListProps {
  shots: readonly EditShot[];
  assets: readonly Asset[];
  video: PlayerRef;
}

/** Every shot with the reason for it. A click shows it in the video. */
export function ShotList({ shots, assets, video }: ShotListProps) {
  const playing = usePlayingShot(shots, video);
  return (
    <ol className="-mx-2">
      {shots.map((shot, index) => {
        const asset = assets.find(({ id }) => id === shot.assetId);
        return (
          <li key={shot.id}>
            <button
              type="button"
              onClick={() => {
                // A little later than the cut, where the picture before may still show.
                showMoment(video, shot.start + 0.02);
                video.current?.scrollIntoView({ block: 'nearest' });
              }}
              className={cx(
                'flex w-full gap-3 rounded-lg p-2 text-left text-sm transition-colors hover:bg-raised',
                index === playing && 'bg-raised',
              )}
            >
              <SourceFrame asset={asset} second={(shot.from + shot.to) / 2} className="h-12 w-16 shrink-0 rounded-sm" />
              <span className="min-w-0 flex-1">
                <span className="block break-words">{shot.why}</span>
                <span className="mt-0.5 flex gap-2 text-xs text-faint tabular-nums">
                  <span className="shrink-0">{formatDuration(shot.start)}</span>
                  <span className="truncate">{asset?.name}</span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

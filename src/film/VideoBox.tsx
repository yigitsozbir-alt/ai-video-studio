import type { ReactNode } from 'react';
import { formatPercent } from '@/client/files';
import type { Asset } from '@/core/asset';
import type { DraftShot, EditList } from '@/core/edit';
import { isRunning, type ExportJob } from '@/core/export';
import { Button } from '@/ui/Button';
import { Notice } from '@/ui/Notice';
import { Progress } from '@/ui/Progress';
import { FilmStrip } from './FilmStrip';
import type { PlayerRef } from './player';

interface VideoBoxProps {
  player: PlayerRef;
  /** The newest video of this film, possibly from before somebody changed it by hand. */
  video: ExportJob | null;
  /** The timeline, when this film is on it. */
  current: EditList['current'] | null;
  shots: readonly DraftShot[];
  assets: readonly Asset[];
  /** Shape of the film while there is no video. */
  ratio: number;
  isBusy: boolean;
  onRender: () => void;
  /** Goes next to an upright film on wide screens. */
  children: ReactNode;
}

/** The finished video with its strip, or what keeps it from being there. */
export function VideoBox({ player, video, current, shots, assets, ratio, isBusy, onRender, children }: VideoBoxProps) {
  const update = current?.video && isRunning(current.video) ? current.video : null;
  const failed = current?.video?.status === 'failed' ? current.video : null;
  const isOutdated = current !== null && video !== null && video.id !== current.video?.id;
  const isUpright = (video ? video.width / video.height : ratio) < 1;
  const shape = video ? video.width / video.height : ratio;
  return (
    <div className={isUpright ? 'grid gap-x-8 md:grid-cols-[auto_minmax(0,1fr)]' : ''}>
      <div className={isUpright ? 'min-w-0 justify-self-center' : ''} style={{ width: `min(100%, calc(68dvh * ${shape}))` }}>
        {video?.url ? (
          <video
            key={video.id}
            ref={player}
            src={video.url}
            // Phones show nothing else until it plays, and many films open on black.
            poster={video.coverUrl ?? undefined}
            controls
            playsInline
            preload="metadata"
            aria-label={video.name}
            className="block w-full rounded-xl bg-black"
            style={{ aspectRatio: `${video.width} / ${video.height}` }}
          />
        ) : (
          <div
            className="grid place-content-center justify-items-center gap-3 rounded-xl bg-panel p-4 text-center text-sm text-soft ring-1 ring-line ring-inset"
            style={{ aspectRatio: shape }}
          >
            {update ? null : 'Bu kurgunun videosu yok'}
            {current && !update && (
              <Button disabled={isBusy} onClick={onRender}>
                Videoyu oluştur
              </Button>
            )}
          </div>
        )}
      </div>
      <div className={isUpright ? 'order-last col-span-full mt-3 min-w-0' : 'mt-3'}>
        {update && (
          <div className="mb-3 rounded-lg bg-raised px-3.5 py-3 text-sm">
            <p className="mb-2 flex justify-between gap-4">
              <span role="status">Video güncelleniyor</span>
              <span className="text-soft tabular-nums">{formatPercent(update.progress)}</span>
            </p>
            <Progress value={update.progress} label="Video güncelleniyor" />
          </div>
        )}
        {isOutdated && !update && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-raised py-2 pr-2 pl-3.5 text-sm">
            <p className="min-w-0">
              {current.isByHand
                ? 'Timeline’da elle yaptığınız değişiklikler bu videoda yok'
                : 'Döndürdüğünüz çekimler bu videoda eski yönünde duruyor'}
            </p>
            <Button disabled={isBusy} onClick={onRender} className="bg-lifted!">
              Videoyu güncelle
            </Button>
          </div>
        )}
        {failed && <Notice message={failed.error ?? 'Video oluşturulamadı.'} className="mb-3" />}
        {shots.length > 0 && <FilmStrip shots={shots} assets={assets} video={video?.url && !isOutdated ? player : undefined} />}
      </div>
      <div className={isUpright ? 'mt-6 min-w-0 md:mt-0' : 'mt-6'}>{children}</div>
    </div>
  );
}

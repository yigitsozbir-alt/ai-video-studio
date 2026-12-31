import { useEffect, useRef, type PointerEvent } from 'react';
import type { Asset } from '@/core/asset';
import type { DraftShot } from '@/core/edit';
import { clamp } from '@/core/time';
import { useWidth } from '@/ui/useWidth';
import { showMoment, type PlayerRef } from './player';
import { SourceFrame } from './SourceFrame';

interface FilmStripProps {
  shots: readonly DraftShot[];
  assets: readonly Asset[];
  /** Makes the strip follow a video, and move it. */
  video?: PlayerRef;
  /** In pixels. */
  height?: number;
}

/** Shape of the pictures on the strip. */
const FRAME_RATIO = 4 / 3;

/** A film as one strip: every shot as long as it lasts, with a cut between them. */
export function FilmStrip({ shots, assets, video, height = 56 }: FilmStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  const width = useWidth(strip);
  const total = shots.reduce((sum, { seconds }) => sum + seconds, 0);

  const seek = (event: PointerEvent<HTMLDivElement>) => {
    if (!video || event.buttons !== 1) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { left, width: size } = event.currentTarget.getBoundingClientRect();
    showMoment(video, clamp((event.clientX - left) / size, 0, 0.999) * total);
  };

  return (
    <div
      ref={strip}
      aria-hidden
      onPointerDown={seek}
      onPointerMove={seek}
      className={`relative flex touch-pan-y gap-0.5 overflow-hidden rounded-lg select-none ${video ? 'cursor-pointer' : ''}`}
      style={{ height }}
    >
      {shots.map((shot, index) => (
        <ShotFrames
          key={index}
          shot={shot}
          asset={assets.find(({ id }) => id === shot.assetId)}
          count={Math.max(1, Math.ceil((width * shot.seconds) / total / (height * FRAME_RATIO)))}
        />
      ))}
      {video && <Playhead video={video} total={total} />}
    </div>
  );
}

function ShotFrames({ shot, asset, count }: { shot: DraftShot; asset: Asset | undefined; count: number }) {
  const { from, to, seconds } = shot;
  return (
    <div className="flex min-w-0.5 basis-0 overflow-hidden" style={{ flexGrow: seconds }}>
      {Array.from({ length: count }, (_, index) => (
        <SourceFrame
          key={index}
          asset={asset}
          second={from + ((index + 0.5) / count) * (to - from)}
          className="h-full min-w-0 flex-1"
        />
      ))}
    </div>
  );
}

function Playhead({ video, total }: { video: PlayerRef; total: number }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const player = video.current;
    if (!player) return;
    let request = 0;
    const draw = () => {
      const strip = line.current?.parentElement;
      if (line.current && strip) {
        const x = (player.currentTime / (player.duration || total)) * strip.clientWidth;
        line.current.style.transform = `translateX(${clamp(x, 0, strip.clientWidth - 2)}px)`;
      }
      if (!player.paused) request = requestAnimationFrame(draw);
    };
    const start = () => {
      cancelAnimationFrame(request);
      draw();
    };
    const events = ['play', 'pause', 'seeking', 'timeupdate', 'loadedmetadata'] as const;
    for (const event of events) player.addEventListener(event, start);
    start();
    return () => {
      cancelAnimationFrame(request);
      for (const event of events) player.removeEventListener(event, start);
    };
  }, [video, total]);
  return <div ref={line} className="pointer-events-none absolute inset-y-0 left-0 w-0.5 bg-mark" />;
}

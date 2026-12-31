import { CircleAlert, EyeOff, Type, VolumeX } from 'lucide-react';
import { memo } from 'react';
import type { Asset } from '@/core/asset';
import { isMediaClip, isPlayingClip, isVisualClip, type Clip, type MediaClip } from '@/core/document';
import { speedOf } from '@/core/source-time';
import { formatDuration } from '@/core/time';
import { cx } from '@/ui/cx';
import { times } from '../panels/formats';
import { thumbnailTiles } from './geometry';
import { Waveform } from './Waveform';

export interface ClipViewProps {
  clip: Clip;
  asset: Asset | undefined;
  fps: number;
  /** Pixels per frame. */
  scale: number;
  height: number;
  /** Visible part of the timeline, in pixels from its beginning. */
  viewFrom: number;
  viewTo: number;
  isSelected?: boolean;
  isTrackMuted?: boolean;
  isTrackHidden?: boolean;
  /** The clip is being dragged and this is the place it came from. */
  isLifted?: boolean;
  onSelect?: (clipId: string) => void;
}

/** Height of the loudness strip below the pictures of a video clip. */
const soundHeight = (height: number) => (height >= 52 ? 18 : 0);

export const ClipView = memo(function ClipView({
  clip,
  asset,
  fps,
  scale,
  height,
  viewFrom,
  viewTo,
  isSelected = false,
  isTrackMuted = false,
  isTrackHidden = false,
  isLifted = false,
  onSelect,
}: ClipViewProps) {
  const left = clip.start * scale;
  const width = Math.max(3, clip.duration * scale);
  // Only the part on screen is drawn. Clips can be thousands of pixels wide.
  const from = Math.max(0, viewFrom - left);
  const to = Math.min(width, viewTo - left);
  const name = clip.kind === 'text' ? clip.text : (asset?.name ?? 'Medya bulunamadı');
  const seconds = clip.duration / fps;
  const isSilent = isTrackMuted || (isMediaClip(clip) && (clip.muted || clip.volume === 0));
  const isVisual = isVisualClip(clip);
  const waveform = isPlayingClip(clip) ? asset?.waveform : null;
  const waveHeight = isVisual ? soundHeight(height) : height;
  const pictureHeight = isVisual && waveform ? height - waveHeight : height;

  return (
    <div
      role="button"
      tabIndex={0}
      data-clip={clip.id}
      data-kind={clip.kind}
      aria-pressed={isSelected}
      aria-label={`${name}, ${formatDuration(seconds)}`}
      onClick={() => onSelect?.(clip.id)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        onSelect?.(clip.id);
      }}
      className={cx(
        'group absolute top-0 cursor-pointer rounded-md select-none [-webkit-touch-callout:none]',
        isSelected ? 'z-10' : 'z-0',
        isLifted && 'opacity-35',
      )}
      style={{ left, width, height }}
    >
      <div
        className={cx(
          'absolute inset-y-0 right-px left-0 overflow-hidden rounded-md',
          isVisual ? 'bg-raised' : 'bg-sound-deep',
          isTrackHidden && 'opacity-40',
        )}
      >
        {to > from && (
          <>
            {isMediaClip(clip) && isVisual && asset?.strip && (
              <Filmstrip clip={clip} asset={asset} fps={fps} scale={scale} from={from} to={to} height={pictureHeight} />
            )}
            {isPlayingClip(clip) && waveform && waveHeight > 0 && (
              <div className={cx('absolute inset-x-0 bottom-0', isVisual && 'bg-sound-deep')} style={{ height: waveHeight }}>
                <Waveform
                  clip={clip}
                  source={waveform}
                  fps={fps}
                  scale={scale}
                  from={from}
                  to={to}
                  height={waveHeight}
                  isSilent={isSilent}
                />
              </div>
            )}
          </>
        )}
        {isVisual && clip.transition && <TransitionMark width={Math.min(width, clip.transition.duration * scale * 0.5)} height={height} />}
        <Fade width={clip.fadeIn * scale} height={height} side="left" />
        <Fade width={clip.fadeOut * scale} height={height} side="right" />
        {to > from && width > 40 && (
          // Stays in view while a long clip is scrolled, and beside the handle of a selected one.
          <div
            className="pointer-events-none absolute top-1"
            style={{ left: Math.max(from + 4, isSelected ? 11 : 0), maxWidth: Math.max(0, to - from - (isSelected ? 22 : 10)) }}
          >
            <span className="flex w-fit max-w-full items-center gap-1 rounded-sm bg-black/65 px-1 text-[11px] leading-4 text-ink">
              {clip.kind === 'text' && <Type size={11} className="shrink-0" aria-hidden />}
              {isMediaClip(clip) && !asset && <CircleAlert size={11} className="shrink-0 text-bad" aria-hidden />}
              {isTrackHidden && <EyeOff size={11} className="shrink-0" aria-hidden />}
              {isSilent && waveform && <VolumeX size={11} className="shrink-0" aria-hidden />}
              <span className="truncate">{name}</span>
              {isPlayingClip(clip) && clip.speed !== 1 && (
                <span className="shrink-0 text-mark tabular-nums">{times(clip.speed)}</span>
              )}
              {isSelected && <span className="shrink-0 text-soft tabular-nums">{formatDuration(seconds)}</span>}
            </span>
          </div>
        )}
      </div>
      {isSelected && (
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-px left-0 rounded-md ring-2 ring-mark ring-inset" />
      )}
      <Handle side="start" isSelected={isSelected} width={width} />
      <Handle side="end" isSelected={isSelected} width={width} />
    </div>
  );
});

/**
 * With a mouse the handles are inside the edges. For fingers they sit outside
 * the selected clip, so even a very short clip can still be tapped and dragged.
 */
function Handle({ side, isSelected, width }: { side: 'start' | 'end'; isSelected: boolean; width: number }) {
  return (
    <div
      data-handle={side}
      className={cx(
        'absolute inset-y-0 z-10 cursor-ew-resize touch-none',
        side === 'start' ? 'left-0 rounded-l-md' : 'right-px rounded-r-md',
        isSelected ? 'bg-mark' : 'bg-mark/0 pointer-coarse:hidden',
        side === 'start' ? 'pointer-coarse:-left-5' : 'pointer-coarse:-right-5',
        'pointer-coarse:w-5!',
        // A larger target than what is drawn.
        'pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1',
        side === 'start'
          ? 'pointer-coarse:before:-left-3 pointer-coarse:before:right-0'
          : 'pointer-coarse:before:left-0 pointer-coarse:before:-right-3',
      )}
      style={{ width: Math.max(3, Math.min(8, width / 4)) }}
    >
      {isSelected && (
        <span aria-hidden className="absolute top-1/2 left-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-mark-ink" />
      )}
    </div>
  );
}

function Filmstrip({
  clip,
  asset,
  fps,
  scale,
  from,
  to,
  height,
}: {
  clip: MediaClip;
  asset: Asset;
  fps: number;
  scale: number;
  from: number;
  to: number;
  height: number;
}) {
  const strip = asset.strip!;
  const tileWidth = Math.max(8, (height * strip.width) / strip.height);
  const rows = Math.ceil(strip.count / strip.columns);
  const tiles = thumbnailTiles({
    from,
    to,
    // Thumbnails keep their width, so a sped-up clip simply shows fewer of them.
    sourceOffset: (clip.sourceStart / speedOf(clip)) * scale,
    sourceWidth: (((asset.media?.duration ?? 0) * fps) / speedOf(clip)) * scale,
    tileWidth,
    count: strip.count,
  });
  return tiles.map((tile) => (
    <div
      key={tile.left}
      aria-hidden
      className="absolute top-0"
      style={{
        left: tile.left,
        // Covers the hairline that rounding could leave between two pictures.
        width: tileWidth + 0.5,
        height,
        backgroundImage: `url(${strip.url})`,
        backgroundSize: `${strip.columns * tileWidth}px ${rows * height}px`,
        backgroundPosition: `${-(tile.index % strip.columns) * tileWidth}px ${-Math.floor(tile.index / strip.columns) * height}px`,
      }}
    />
  ));
}

/** A cross at the cut, the way editors marked a dissolve on film. */
function TransitionMark({ width, height }: { width: number; height: number }) {
  const size = Math.max(6, width);
  return (
    <svg aria-hidden width={size} height={height} className="pointer-events-none absolute top-0 left-0">
      <path d={`M0 0H${size}L0 ${height}Z`} className="fill-black/45" />
      <path d={`M${size} 0L0 ${height}M0 0L${size} ${height}`} className="stroke-mark" strokeWidth={1.25} />
    </svg>
  );
}

/** A grease-pencil line across the frames, the way editors marked fades on film. */
function Fade({ width, height, side }: { width: number; height: number; side: 'left' | 'right' }) {
  if (width < 1) return null;
  const outer = side === 'left' ? 0 : width;
  const inner = width - outer;
  return (
    <svg
      aria-hidden
      width={width}
      height={height}
      className={cx('pointer-events-none absolute top-0', side === 'left' ? 'left-0' : 'right-0')}
    >
      <path d={`M${outer} ${height}L${inner} 0H${outer}Z`} className="fill-black/55" />
      <path d={`M${outer} ${height}L${inner} 0`} className="stroke-mark" strokeWidth={1.5} />
    </svg>
  );
}

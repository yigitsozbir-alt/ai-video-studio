import type { Asset } from '@/core/asset';
import { clamp } from '@/core/time';
import { cx } from '@/ui/cx';

interface SourceFrameProps {
  asset: Asset | undefined;
  /** Moment in the source. */
  second: number;
  className?: string;
}

/** A picture out of a source, cut to the shape that it is given. Empty for a screen without a source. */
export function SourceFrame({ asset, second, className }: SourceFrameProps) {
  const look = cx('block bg-raised', className);
  if (!asset?.strip) {
    // A photo has one picture, whatever the moment is.
    const cover = asset?.kind === 'image' ? asset.coverUrl : null;
    return (
      <svg aria-hidden className={look}>
        {cover && <image href={cover} width="100%" height="100%" preserveAspectRatio="xMidYMid slice" />}
      </svg>
    );
  }
  const { url, count, columns, width, height } = asset.strip;
  const duration = asset.media?.duration || 1;
  const index = clamp(Math.floor((second / duration) * count), 0, count - 1);
  // Half a pixel less, so that the neighbours do not shine through.
  const cell = [(index % columns) * width + 0.5, Math.floor(index / columns) * height + 0.5, width - 1, height - 1];
  return (
    <svg viewBox={cell.join(' ')} preserveAspectRatio="xMidYMid slice" aria-hidden className={look}>
      <image href={url} width={columns * width} height={Math.ceil(count / columns) * height} />
    </svg>
  );
}

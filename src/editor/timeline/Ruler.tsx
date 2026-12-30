import { memo } from 'react';
import { formatDuration } from '@/core/time';
import { cx } from '@/ui/cx';
import { rulerSteps } from './geometry';

interface RulerProps {
  fps: number;
  scale: number;
  viewFrom: number;
  viewTo: number;
  /** A finger on the ruler scrolls instead of moving the playhead. */
  isCompact: boolean;
}

/** 0:05 on whole seconds, "5 k" (kare) for the frames in between. */
function labelOf(frame: number, fps: number): string {
  return frame % fps === 0 ? formatDuration(frame / fps) : `${frame % fps} k`;
}

export const Ruler = memo(function Ruler({ fps, scale, viewFrom, viewTo, isCompact }: RulerProps) {
  const { label, tick } = rulerSteps(scale, fps);
  const first = Math.max(0, Math.floor(viewFrom / scale / tick));
  const last = Math.ceil(viewTo / scale / tick);
  const ticks = Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => (first + index) * tick);
  return (
    <div
      data-testid="ruler"
      className={cx(
        'sticky top-0 z-20 h-7 shrink-0 border-b border-line bg-panel text-[11px] text-faint tabular-nums select-none',
        !isCompact && 'cursor-ew-resize touch-none',
      )}
    >
      <div className="absolute inset-y-0" style={{ left: 'var(--inset)' }} aria-hidden>
        {ticks.map((frame) => (
          <div key={frame} className="absolute bottom-0" style={{ left: frame * scale }}>
            {frame % label === 0 ? (
              <>
                <span className="absolute bottom-0 h-3 w-px bg-faint/60" />
                <span className="absolute bottom-1.5 left-1.5 whitespace-nowrap">{labelOf(frame, fps)}</span>
              </>
            ) : (
              <span className="absolute bottom-0 h-1.5 w-px bg-faint/40" />
            )}
          </div>
        ))}
      </div>
    </div>
  );
});

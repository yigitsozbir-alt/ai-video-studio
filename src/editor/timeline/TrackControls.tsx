import { Eye, EyeOff, Volume2, VolumeX } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Track } from '@/core/document';
import { updateTrack } from '@/core/timeline';
import { cx } from '@/ui/cx';
import { useEditor } from '../context';

/** Switches for the sound and the picture of one track. */
export function TrackControls({ track, name, isCompact }: { track: Track; name: string; isCompact: boolean }) {
  const editor = useEditor();
  const change = (patch: Partial<Pick<Track, 'muted' | 'hidden'>>) =>
    editor.edit((document) => updateTrack(document, track.id, patch));
  return (
    <div data-no-gesture className={cx('flex items-center', isCompact ? 'gap-0' : 'gap-0.5')}>
      {track.kind === 'video' && (
        <Switch
          label={track.hidden ? `${name}: görüntüyü göster` : `${name}: görüntüyü gizle`}
          isOff={track.hidden}
          isCompact={isCompact}
          onClick={() => change({ hidden: !track.hidden })}
        >
          {track.hidden ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
        </Switch>
      )}
      <Switch
        label={track.muted ? `${name}: sesi aç` : `${name}: sesi kapat`}
        isOff={track.muted}
        isCompact={isCompact}
        onClick={() => change({ muted: !track.muted })}
      >
        {track.muted ? <VolumeX size={16} strokeWidth={1.75} /> : <Volume2 size={16} strokeWidth={1.75} />}
      </Switch>
    </div>
  );
}

function Switch({
  label,
  isOff,
  isCompact,
  onClick,
  children,
}: {
  label: string;
  isOff: boolean;
  isCompact: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={isOff}
      title={label}
      onClick={onClick}
      className={cx(
        'grid place-items-center rounded-md transition-colors hover:bg-raised',
        isCompact ? 'h-11 w-10' : 'size-7',
        isOff ? 'text-mark' : 'text-faint hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

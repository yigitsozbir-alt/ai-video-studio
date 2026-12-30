import { Check, ChevronRight, Film, Folder, Image as ImageIcon, Minus, Music2 } from 'lucide-react';
import { useState } from 'react';
import type { DriveItem } from '@/core/drive';
import { formatBytes } from '@/core/size';
import { formatDuration } from '@/core/time';
import { cx } from '@/ui/cx';

export interface Selection {
  has: (id: string) => boolean;
  change: (items: DriveItem[], isChosen: boolean) => void;
}

const ICONS = { folder: Folder, video: Film, audio: Music2, image: ImageIcon };

interface ItemListProps {
  items: DriveItem[];
  selection: Selection;
  /** Opens a folder. Missing where there is nothing to open. */
  onOpen?: (folder: DriveItem) => void;
}

export function ItemList({ items, selection, onOpen }: ItemListProps) {
  const usable = items.filter(({ problem, kind }) => problem === null && kind !== 'folder');
  const count = usable.filter(({ id }) => selection.has(id)).length;
  const isAll = usable.length > 0 && count === usable.length;
  return (
    <>
      {usable.length > 1 && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-line text-sm text-soft md:min-h-9">
          <Checkbox
            state={isAll ? 'on' : count > 0 ? 'some' : 'off'}
            label="Bu listedeki tüm dosyaları seç"
            onChange={(isChosen) => selection.change(usable, isChosen)}
          />
          {usable.length} dosyanın tümü
        </label>
      )}
      <ul>
        {items.map((item) => (
          <Row key={item.id} item={item} selection={selection} onOpen={onOpen} />
        ))}
      </ul>
    </>
  );
}

function Row({ item, selection, onOpen }: { item: DriveItem; selection: Selection; onOpen?: (folder: DriveItem) => void }) {
  const canOpen = item.kind === 'folder' && onOpen !== undefined;
  const meta = [
    item.folder,
    item.duration !== null && formatDuration(item.duration),
    item.size !== null && formatBytes(item.size),
  ].filter(Boolean);
  const content = (
    <>
      <Thumbnail item={item} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm" title={item.name}>
          {item.name}
        </span>
        <span className="block truncate text-xs text-faint tabular-nums">
          {item.problem ?? (meta.join(' / ') || (item.kind === 'folder' ? 'Klasör' : ' '))}
        </span>
      </span>
    </>
  );
  const isDisabled = item.problem !== null;
  return (
    <li className={cx('flex min-h-14 items-center gap-3 border-b border-line last:border-0', isDisabled && 'opacity-50')}>
      {canOpen ? (
        <>
          <Checkbox
            state={selection.has(item.id) ? 'on' : 'off'}
            label={`${item.name}: klasörün tamamını seç`}
            isDisabled={isDisabled}
            onChange={(isChosen) => selection.change([item], isChosen)}
          />
          <button
            type="button"
            onClick={() => onOpen(item)}
            className="flex min-w-0 flex-1 items-center gap-3 self-stretch text-left"
          >
            {content}
            <ChevronRight size={16} strokeWidth={1.75} className="shrink-0 text-faint" aria-hidden />
          </button>
        </>
      ) : (
        <label className={cx('flex min-w-0 flex-1 items-center gap-3 self-stretch', !isDisabled && 'cursor-pointer')}>
          <Checkbox
            state={selection.has(item.id) ? 'on' : 'off'}
            label={item.name}
            isDisabled={isDisabled}
            onChange={(isChosen) => selection.change([item], isChosen)}
          />
          {content}
        </label>
      )}
    </li>
  );
}

function Checkbox({
  state,
  label,
  isDisabled,
  onChange,
}: {
  state: 'on' | 'some' | 'off';
  label: string;
  isDisabled?: boolean;
  onChange: (isChosen: boolean) => void;
}) {
  const Icon = state === 'some' ? Minus : Check;
  return (
    // The padding makes it easy to hit with a finger.
    <span className="relative -m-3 grid shrink-0 place-items-center p-3 has-focus-visible:rounded-md has-focus-visible:outline-2 has-focus-visible:-outline-offset-8 has-focus-visible:outline-mark">
      <input
        type="checkbox"
        aria-label={label}
        checked={state === 'on'}
        disabled={isDisabled}
        onChange={(event) => onChange(event.target.checked)}
        className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
      />
      <span
        aria-hidden
        className={cx(
          'grid size-5 place-items-center rounded-md border transition-colors',
          state === 'off' ? 'border-faint text-transparent' : 'border-mark bg-mark text-mark-ink',
        )}
      >
        <Icon size={14} strokeWidth={2.5} />
      </span>
    </span>
  );
}

function Thumbnail({ item }: { item: DriveItem }) {
  const [isMissing, setIsMissing] = useState(false);
  const Icon = ICONS[item.kind];
  return (
    <span
      className={cx(
        'grid h-9 w-16 shrink-0 place-items-center overflow-hidden rounded-md',
        item.kind === 'folder' ? 'text-soft' : 'bg-bench text-faint ring-1 ring-line ring-inset',
      )}
    >
      {item.thumbnailUrl && !isMissing ? (
        // eslint-disable-next-line @next/next/no-img-element -- a small picture that expires within hours
        <img
          src={item.thumbnailUrl}
          alt=""
          loading="lazy"
          onError={() => setIsMissing(true)}
          className="size-full object-cover"
        />
      ) : (
        <Icon size={18} strokeWidth={1.5} aria-hidden />
      )}
    </span>
  );
}

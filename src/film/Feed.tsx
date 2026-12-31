import { useState } from 'react';
import type { Asset } from '@/core/asset';
import type { EditEvent } from '@/core/edit';
import { formatDuration } from '@/core/time';
import { When } from '@/ui/When';
import { FilmStrip } from './FilmStrip';
import { SourceFrame } from './SourceFrame';

const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });

/** Entries that are shown before somebody asks for the rest. */
const FEW = 6;

/** What happened while the film was made, the newest first. */
export function Feed({ events, assets }: { events: readonly EditEvent[]; assets: readonly Asset[] }) {
  const [isWhole, setIsWhole] = useState(false);
  const versions = events.filter(({ kind }) => kind === 'version');
  const entries = events.map((event, index) => ({ event, index })).toReversed();
  const shown = isWhole ? entries : entries.slice(0, FEW);
  return (
    <>
      <ol className="divide-y divide-line">
        {shown.map(({ event, index }) => (
          <li key={index} className="flex gap-4 py-3 text-sm">
            <span className="w-10 shrink-0 text-xs leading-5 text-faint tabular-nums">
              <When at={event.at} format={clock} />
            </span>
            <div className="min-w-0 flex-1">
              <Entry event={event} version={versions.indexOf(event) + 1} assets={assets} />
            </div>
          </li>
        ))}
      </ol>
      {entries.length > FEW && !isWhole && (
        <button
          type="button"
          onClick={() => setIsWhole(true)}
          className="h-11 text-sm text-soft transition-colors hover:text-ink md:h-9"
        >
          Önceki {entries.length - FEW} adımı göster
        </button>
      )}
    </>
  );
}

function Entry({ event, version, assets }: { event: EditEvent; version: number; assets: readonly Asset[] }) {
  switch (event.kind) {
    case 'turned': {
      const [first] = event.assetIds;
      const name = event.assetIds.length === 1 ? assets.find(({ id }) => id === first)?.name : undefined;
      return (
        <p className="break-words text-soft">
          {name ? `“${name}”` : `${event.assetIds.length} çekim`} yanlış yönde duruyordu, doğrultuldu
        </p>
      );
    }
    case 'watched': {
      const asset = assets.find(({ id }) => id === event.assetId);
      return (
        <div className="flex gap-3">
          <SourceFrame asset={asset} second={(asset?.media?.duration ?? 0) / 2} className="h-12 w-16 shrink-0 rounded-sm" />
          <div className="min-w-0">
            <p className="truncate text-xs leading-5 text-faint">{event.name}</p>
            <p className="break-words text-soft">{event.summary}</p>
          </div>
        </div>
      );
    }
    case 'note':
      return <p className="break-words">{event.text}</p>;
    case 'version':
      return (
        <>
          <p className="mb-2 text-soft tabular-nums">
            {version}. taslak, {event.shots.length} sahne, {formatDuration(event.seconds)}
          </p>
          <FilmStrip shots={event.shots} assets={assets} height={32} />
        </>
      );
    case 'review':
      return <p className="text-soft">Kurgu baştan sona izlendi</p>;
  }
}

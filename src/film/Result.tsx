import { Download, SquarePen } from 'lucide-react';
import Link from 'next/link';
import type { Asset } from '@/core/asset';
import type { EditJob, EditList } from '@/core/edit';
import type { ExportJob } from '@/core/export';
import { formatBytes } from '@/core/size';
import { formatDuration } from '@/core/time';
import { buttonClass } from '@/ui/Button';
import { Disclosure } from '@/ui/Disclosure';
import { useIsCompact } from '@/ui/useMediaQuery';
import { Warnings } from './EditProgress';
import { Feed } from './Feed';
import type { PlayerRef } from './player';
import { ShotList } from './ShotList';

interface ActionsProps {
  projectId: string;
  video: ExportJob | null;
  /** The timeline can only show the film that is on it. */
  canOpen: boolean;
}

export function Actions({ projectId, video, canOpen }: ActionsProps) {
  return (
    <div className="mt-5 flex flex-wrap gap-2">
      {video?.url && (
        <a href={`${video.url}?download`} download className={buttonClass('primary', 'h-11! md:h-9!')}>
          <Download size={16} strokeWidth={1.75} aria-hidden />
          İndir
        </a>
      )}
      {canOpen && (
        <Link href={`/projects/${projectId}/edit`} className={buttonClass('secondary', 'h-11! md:h-9!')}>
          <SquarePen size={16} strokeWidth={1.75} aria-hidden />
          Timeline’da aç
        </Link>
      )}
    </div>
  );
}

/** Length and shape of a film in a few words. */
export function filmFacts(seconds: number, shots: number, video: ExportJob | null): string {
  return [
    formatDuration(seconds),
    shots > 0 && `${shots} sahne`,
    video && `${video.width}×${video.height}`,
    video?.size && formatBytes(video.size),
  ]
    .filter(Boolean)
    .join(', ');
}

interface ResultProps {
  edit: EditJob;
  video: ExportJob | null;
  current: EditList['current'] | null;
  projectId: string;
}

/** The film in words, next to its video. */
export function Result({ edit, video, current, projectId }: ResultProps) {
  const result = edit.result!;
  const isByHand = current?.isByHand ?? false;
  return (
    <>
      <h1 className="text-2xl font-medium text-balance break-words">{result.title}</h1>
      <p className="mt-1 text-sm text-faint tabular-nums">
        {isByHand && video && video.id === current?.video?.id
          ? filmFacts(video.duration, current.shots.length, video)
          : filmFacts(result.seconds, result.shots.length, video)}
      </p>
      <p className="mt-4 max-w-prose text-[15px] leading-6 break-words text-soft">{result.summary}</p>
      <Actions projectId={projectId} video={video} canOpen={current !== null} />
    </>
  );
}

interface DetailsProps {
  edit: EditJob;
  assets: readonly Asset[];
  player: PlayerRef;
  /** Without them the shots of the edit are not what the video shows. */
  hasShots: boolean;
}

/** Why the film is the way it is. */
export function ResultDetails({ edit, assets, player, hasShots }: DetailsProps) {
  const isCompact = useIsCompact();
  const { result, cost, events, warnings } = edit;
  if (!result) return null;
  return (
    <>
      {result.missing && (
        <div className="mb-6 rounded-lg bg-raised px-3.5 py-3 text-sm">
          <h2 className="font-medium">Yapılamayanlar</h2>
          <p className="mt-1 break-words text-soft">{result.missing}</p>
        </div>
      )}
      <Warnings warnings={warnings} />
      <div className="border-b border-line">
        {result.decisions.length > 0 && (
          <Disclosure title="Kurgu kararları" isOpen={!isCompact}>
            <ul className="max-w-prose space-y-2.5 text-sm leading-6 text-soft">
              {result.decisions.map((decision) => (
                <li key={decision} className="flex gap-3">
                  <span className="mt-3 h-px w-3 shrink-0 bg-mark" aria-hidden />
                  <span className="min-w-0 break-words">{decision}</span>
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
        {hasShots && (
          <Disclosure title="Sahneler" count={result.shots.length} isOpen={!isCompact}>
            <ShotList shots={result.shots} assets={assets} video={player} />
          </Disclosure>
        )}
        <Disclosure title="Nasıl yapıldı">
          {cost && (
            <p className="mb-2 text-sm text-soft tabular-nums">
              Claude’a {cost.requests.toLocaleString('tr-TR')} istek gönderildi
              {cost.dollars !== null &&
                `, yaklaşık maliyeti ${cost.dollars.toLocaleString('tr-TR', { style: 'currency', currency: 'USD' })}`}
            </p>
          )}
          <Feed events={events} assets={assets} />
        </Disclosure>
      </div>
    </>
  );
}

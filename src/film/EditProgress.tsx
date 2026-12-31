import { Square } from 'lucide-react';
import { useState } from 'react';
import { formatPercent } from '@/client/files';
import type { Asset } from '@/core/asset';
import { EDIT_STAGES, type EditError, type EditJob } from '@/core/edit';
import { formatDuration } from '@/core/time';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Dialog, DialogActions } from '@/ui/Dialog';
import { Notice } from '@/ui/Notice';
import { useNow } from '@/ui/useNow';
import { Feed } from './Feed';
import { FilmStrip } from './FilmStrip';
import { momentText, STAGE_NAMES } from './words';

interface EditProgressProps {
  edit: EditJob;
  assets: readonly Asset[];
  /** Why it could not be stopped. */
  failure: EditError | null;
  onStop: () => void;
}

/** The AI at work, step by step. */
export function EditProgress({ edit, assets, failure, onStop }: EditProgressProps) {
  const [isAsking, setIsAsking] = useState(false);
  const { moment, events, warnings } = edit;
  const drafts = events.filter((event) => event.kind === 'version');
  const draft = drafts.at(-1);
  return (
    <>
      <section aria-label="İlerleme" className="rounded-2xl bg-panel p-4 ring-1 ring-line ring-inset sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 role="status" className="text-xl font-medium text-balance sm:text-2xl">
              {momentText(edit)}
            </h1>
            <p className="mt-1 text-sm text-soft tabular-nums">
              {moment?.fraction != null && <span className="text-mark">{formatPercent(moment.fraction)} </span>}
              <Elapsed since={edit.startedAt} />
            </p>
          </div>
          <Button icon={Square} onClick={() => setIsAsking(true)}>
            Durdur
          </Button>
        </div>
        <Stages edit={edit} />
        {failure && <Notice message={failure.message} detail={failure.detail} className="mt-6" />}
        {draft && (
          <div className="mt-6">
            <p className="mb-2 text-sm text-soft tabular-nums">
              {drafts.length}. taslak, {draft.shots.length} sahne, {formatDuration(draft.seconds)}
            </p>
            <FilmStrip shots={draft.shots} assets={assets} />
          </div>
        )}
        <p className="mt-6 text-sm text-faint">Bu sayfayı kapatabilirsiniz, kurgu sunucuda devam eder</p>
      </section>
      <Warnings warnings={warnings} />
      {events.length > 0 && (
        <section aria-labelledby="feed" className="mt-8">
          <h2 id="feed" className="mb-1 text-base font-medium">
            Şimdiye kadar
          </h2>
          <Feed events={events} assets={assets} />
        </section>
      )}
      {isAsking && (
        <Dialog title="Kurguyu durdur" onClose={() => setIsAsking(false)}>
          <p className="text-sm text-soft">
            Şimdiye kadar yapılanlar silinir. İsteğiniz kalır, değiştirip yeniden başlatabilirsiniz.
          </p>
          <DialogActions>
            <Button
              tone="danger"
              onClick={() => {
                setIsAsking(false);
                onStop();
              }}
            >
              Durdur
            </Button>
            <Button onClick={() => setIsAsking(false)}>Devam etsin</Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}

function Elapsed({ since }: { since: string | null }) {
  const now = useNow();
  if (!since || now === null) return null;
  // The clocks of the server and of this device may differ a little.
  return <>{formatDuration(Math.max(0, now - Date.parse(since)) / 1000)} geçti</>;
}

/** One bar for every stage. Where nobody can know how far it is, the bar only shows that something happens. */
function Stages({ edit: { status, moment } }: { edit: EditJob }) {
  const current = status === 'queued' || !moment ? -1 : EDIT_STAGES.indexOf(moment.stage);
  return (
    <ol className="mt-6 grid grid-cols-5 gap-1.5 sm:gap-2">
      {EDIT_STAGES.map((stage, index) => (
        <li key={stage} aria-current={index === current ? 'step' : undefined} className="min-w-0">
          <div className="h-1 overflow-hidden rounded-full bg-lifted">
            {index < current && <div className="h-full bg-soft" />}
            {index === current &&
              (moment?.fraction != null ? (
                <div
                  className="h-full origin-left bg-mark transition-transform duration-300"
                  style={{ transform: `scaleX(${moment.fraction})` }}
                />
              ) : (
                <div className="h-full w-1/3 animate-search rounded-full bg-mark" />
              ))}
          </div>
          <span
            className={cx(
              'mt-2 block truncate text-xs',
              index === current ? 'text-ink' : index < current ? 'text-soft' : 'text-faint',
            )}
          >
            {STAGE_NAMES[stage]}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** What could not be used or kept. */
export function Warnings({ warnings }: { warnings: readonly string[] }) {
  if (warnings.length === 0) return null;
  return (
    <ul className="mt-4 space-y-1 rounded-lg bg-raised px-3.5 py-3 text-sm text-soft">
      {warnings.map((warning) => (
        <li key={warning} className="break-words">
          {warning}
        </li>
      ))}
    </ul>
  );
}

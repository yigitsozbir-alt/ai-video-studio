import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Asset } from '@/core/asset';
import type { EditJob, KeptTimeline } from '@/core/edit';
import { formatDuration } from '@/core/time';
import { Button, IconButton } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Dialog, DialogActions } from '@/ui/Dialog';
import { When } from '@/ui/When';
import { isOpen } from './production';
import { SourceFrame } from './SourceFrame';

const moment = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

interface VersionsProps {
  edits: readonly EditJob[];
  kept: readonly KeptTimeline[];
  assets: readonly Asset[];
  shownId: string | null;
  /** The edit whose film is on the timeline. */
  currentId: string | null;
  isBusy: boolean;
  onShow: (editId: string) => void;
  onRemove: (edit: EditJob) => void;
  onRestoreKept: (id: string) => void;
}

/** Every film of the project, and timelines that somebody changed by hand and then replaced. */
export function Versions(props: VersionsProps) {
  const { edits, kept, assets, shownId, currentId, isBusy, onShow, onRemove, onRestoreKept } = props;
  const [doomed, setDoomed] = useState<EditJob | null>(null);
  return (
    <section aria-labelledby="versions">
      <h2 id="versions" className="text-sm font-medium">
        Sürümler
      </h2>
      <ul className="-mx-2 mt-2">
        {edits.map((edit) => {
          const isShown = edit.id === shownId;
          const shot = edit.result?.shots.find(({ assetId }) => assetId !== null);
          return (
            <li key={edit.id} className={cx('group relative rounded-lg transition-colors hover:bg-raised', isShown && 'bg-raised')}>
              <button
                type="button"
                aria-current={isShown}
                onClick={() => onShow(edit.id)}
                className="flex w-full gap-3 rounded-lg p-2 pr-11 text-left"
              >
                <SourceFrame
                  asset={assets.find(({ id }) => id === shot?.assetId)}
                  second={shot ? (shot.from + shot.to) / 2 : 0}
                  className="h-12 w-16 shrink-0 rounded-sm bg-lifted"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex gap-2 text-sm">
                    <span className="shrink-0 font-medium">{edit.number}. sürüm</span>
                    <span className={cx('truncate', edit.id === currentId ? 'text-mark' : 'text-faint')}>
                      {stateOf(edit, currentId)}
                    </span>
                  </span>
                  <span className="block truncate text-xs leading-5 text-soft">{edit.brief.request}</span>
                  <span className="block text-xs text-faint tabular-nums">
                    <When at={edit.createdAt} format={moment} />
                    {edit.result && `, ${formatDuration(edit.result.seconds)}`}
                  </span>
                </span>
              </button>
              {!isOpen(edit) && (
                <IconButton
                  icon={Trash2}
                  label={`${edit.number}. sürümü sil`}
                  onClick={() => setDoomed(edit)}
                  className="absolute top-1 right-1 size-9! transition-opacity group-hover:opacity-100 hover:bg-lifted! focus-visible:opacity-100 md:pointer-fine:opacity-0"
                />
              )}
            </li>
          );
        })}
      </ul>
      {kept.length > 0 && (
        <>
          <h3 className="mt-5 text-sm text-soft">Elle düzenlenenler</h3>
          <ul className="mt-1 divide-y divide-line">
            {kept.map(({ id, at, seconds }) => (
              <li key={id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 text-xs text-faint tabular-nums">
                  <When at={at} format={moment} />, {formatDuration(seconds)}
                </span>
                <Button disabled={isBusy} onClick={() => onRestoreKept(id)}>
                  Geri getir
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {doomed && (
        <Dialog title={`${doomed.number}. sürümü sil`} onClose={() => setDoomed(null)}>
          <p className="text-sm text-soft">
            Videosu ve kurgu kararları silinir. Çekimleriniz ve timeline’daki kurgu olduğu gibi kalır.
          </p>
          <DialogActions>
            <Button
              tone="danger"
              onClick={() => {
                onRemove(doomed);
                setDoomed(null);
              }}
            >
              Sürümü sil
            </Button>
            <Button onClick={() => setDoomed(null)}>Vazgeç</Button>
          </DialogActions>
        </Dialog>
      )}
    </section>
  );
}

function stateOf({ id, status }: EditJob, currentId: string | null): string {
  if (status === 'failed') return 'Tamamlanamadı';
  if (status !== 'done') return 'Hazırlanıyor';
  return id === currentId ? 'Timeline’da' : '';
}

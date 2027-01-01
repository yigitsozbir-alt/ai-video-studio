'use client';

import { LoaderCircle } from 'lucide-react';
import { useCallback, useState } from 'react';
import { detailOf, messageOf } from '@/client/api';
import { useGoogle } from '@/client/google';
import type { DriveItem, ImportItem, ImportResult } from '@/core/drive';
import { HOST } from '@/core/host';
import { formatBytes } from '@/core/size';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Dialog } from '@/ui/Dialog';
import { Notice } from '@/ui/Notice';
import { Segmented } from '@/ui/Segmented';
import { AccountTab } from './AccountTab';
import type { Selection } from './ItemList';
import { LinkTab } from './LinkTab';

type Tab = 'link' | 'account';

interface DriveDialogProps {
  /** Starts the transfer of the chosen files. It goes on without this window. */
  onImport: (items: ImportItem[]) => Promise<ImportResult>;
  /** `isDone` says whether the chosen files are on their way, or somebody only closed the window. */
  onClose: (isDone: boolean) => void;
  /** Links that are looked up right away. */
  links?: string;
  /** For the button, where the transfer is not all that it starts. */
  submit?: string;
}

/** Brings files in from Google Drive: behind shared links, or from a connected account. */
export function DriveDialog({ onImport, onClose, links, submit = 'Seçilenleri aktar' }: DriveDialogProps) {
  const google = useGoogle();
  const [tab, setTab] = useState<Tab>('link');
  const [chosen, setChosen] = useState<ReadonlyMap<string, DriveItem>>(new Map());
  const [isImporting, setIsImporting] = useState(false);
  const [failure, setFailure] = useState<{ message: string; detail: string | null } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const change = useCallback((items: DriveItem[], isChosen: boolean) => {
    setChosen((current) => {
      const next = new Map(current);
      for (const item of items) {
        if (isChosen && item.problem === null) next.set(item.id, item);
        else next.delete(item.id);
      }
      return next;
    });
  }, []);
  const selection: Selection = { has: (id) => chosen.has(id), change };
  const items = [...chosen.values()];
  const mostBytes = google.status?.mostBytes ?? Number.POSITIVE_INFINITY;
  const isTooLarge = bytesOf(items) > mostBytes;

  const start = async () => {
    setIsImporting(true);
    setFailure(null);
    try {
      const answer = await onImport(items.map(({ id, resourceKey, access }) => ({ id, resourceKey, access })));
      if (answer.skipped.length === 0 && !answer.isTruncated) return onClose(true);
      setResult(answer);
    } catch (error) {
      setFailure({ message: messageOf(error), detail: detailOf(error) });
      google.refresh();
    }
    setIsImporting(false);
  };

  if (result) return <ImportSummary result={result} chosen={chosen} onClose={() => onClose(true)} />;

  return (
    <Dialog
      title="Google Drive"
      isLarge
      onClose={() => onClose(false)}
      footer={
        <>
          {failure && <Notice message={failure.message} detail={failure.detail} className="mb-3" />}
          <div className="flex items-center justify-between gap-4">
            <p className="min-w-0 text-sm text-soft tabular-nums">
              {describe(items)}
              {mostBytes < Number.POSITIVE_INFINITY && (
                <span className={cx('block', isTooLarge && 'text-bad')}>
                  {mostBytes > 0 ? `Aylık bütçe ${formatBytes(mostBytes)} daha almaya yeter` : 'Aylık bütçede Drive için yer kalmadı'}
                </span>
              )}
            </p>
            <Button
              tone="primary"
              className="h-11 md:h-9"
              disabled={chosen.size === 0 || isTooLarge || isImporting}
              onClick={() => void start()}
            >
              {isImporting && <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin" aria-hidden />}
              {submit}
            </Button>
          </div>
        </>
      }
    >
      {HOST.hasGoogleAccounts && (
        <div className="mb-5">
          <Segmented
            label="Erişim yöntemi"
            isLabelHidden
            value={tab}
            options={[
              { value: 'link', label: 'Paylaşım bağlantısı' },
              { value: 'account', label: 'Google hesabım' },
            ]}
            onChange={setTab}
          />
        </div>
      )}
      {google.error && <Notice message={google.error} className="mb-5" />}
      {/* Both stay mounted, so switching between them loses nothing. */}
      <div className={cx(tab !== 'link' && 'hidden')}>
        <LinkTab google={google.status} selection={selection} links={links} />
      </div>
      {HOST.hasGoogleAccounts && (
        <div className={cx(tab !== 'account' && 'hidden')}>
          <AccountTab google={google.status} onChanged={google.refresh} selection={selection} />
        </div>
      )}
    </Dialog>
  );
}

const bytesOf = (items: DriveItem[]) => items.reduce((sum, { size }) => sum + (size ?? 0), 0);

function describe(items: DriveItem[]): string {
  if (items.length === 0) return 'Henüz dosya seçilmedi';
  const folders = items.filter(({ kind }) => kind === 'folder').length;
  const files = items.length - folders;
  const bytes = bytesOf(items);
  return [folders > 0 && `${folders} klasör`, files > 0 && `${files} dosya`, bytes > 0 && formatBytes(bytes)]
    .filter(Boolean)
    .join(', ');
}

function ImportSummary({
  result,
  chosen,
  onClose,
}: {
  result: ImportResult;
  chosen: ReadonlyMap<string, DriveItem>;
  onClose: () => void;
}) {
  return (
    <Dialog title="Google Drive" onClose={onClose}>
      <p className="text-sm">
        {result.assets.length > 0 ? `${result.assets.length} dosya aktarılıyor` : 'Aktarılacak yeni dosya yok'}
        {result.isTruncated && <span className="text-soft">. Bir seferde en fazla 300 dosya alınabilir</span>}
      </p>
      {result.skipped.length > 0 && (
        <>
          <h3 className="mt-5 text-sm text-soft">Alınmayanlar</h3>
          <ul className="mt-1 divide-y divide-line">
            {result.skipped.map(({ id, name, reason }) => (
              <li key={id} className="py-2.5 text-sm">
                <p className="break-words">{name ?? chosen.get(id)?.name ?? 'Adı okunamayan dosya'}</p>
                <p className="text-faint">{reason}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      <Button className="mt-6 h-11 w-full sm:h-9" onClick={onClose}>
        Tamam
      </Button>
    </Dialog>
  );
}

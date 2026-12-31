import { ChevronRight, LoaderCircle, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError, detailOf, messageOf } from '@/client/api';
import { announceGoogleChange, openGoogleSignIn } from '@/client/google';
import type { DriveItem, DriveSection, GoogleStatus } from '@/core/drive';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Notice } from '@/ui/Notice';
import { ItemList, type Selection } from './ItemList';

const SECTIONS: Array<{ value: DriveSection; label: string }> = [
  { value: 'recent', label: 'Son videolar' },
  { value: 'mine', label: 'Drive’ım' },
  { value: 'shared', label: 'Paylaşılanlar' },
  { value: 'drives', label: 'Ortak Drive’lar' },
];

interface AccountTabProps {
  google: GoogleStatus | null;
  /** Asks the server again which account is connected. */
  onChanged: () => void;
  selection: Selection;
}

/** Shows the Drive of the connected account, or how to connect one. */
export function AccountTab({ google, onChanged, selection }: AccountTabProps) {
  const [isWaiting, setIsWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (google === null) return <p className="text-sm text-soft">Bağlantı denetleniyor</p>;
  if (!google.canSignIn) {
    return (
      <p className="text-sm text-soft">
        Google hesabı bağlayabilmek için sunucuda GOOGLE_CLIENT_ID ve GOOGLE_CLIENT_SECRET tanımlanmalı. Adımlar README’deki
        “Google Drive” bölümünde.
      </p>
    );
  }
  if (!google.account) {
    return (
      <div className="grid justify-items-center gap-1 px-2 py-8 text-center">
        <p className="font-medium">Google hesabınızı bağlayın</p>
        <p className="max-w-sm text-sm text-soft">
          Klasör ve videolarınızı buradan seçersiniz. Yalnızca okuma izni istenir, dosyalarınız değiştirilemez veya silinemez
        </p>
        <Button
          tone="primary"
          className="mt-5 h-11 md:h-9"
          onClick={() => {
            setIsWaiting(true);
            openGoogleSignIn();
          }}
        >
          Google hesabını bağla
        </Button>
        {isWaiting && <p className="mt-3 text-sm text-faint">Açılan Google penceresinde devam edin</p>}
      </div>
    );
  }

  const { name, email } = google.account;
  const disconnect = async () => {
    try {
      await api.disconnectGoogle();
      setIsWaiting(false);
      setError(null);
    } catch (failure) {
      setError(messageOf(failure));
    }
    announceGoogleChange();
    onChanged();
  };
  return (
    <>
      <div className="mb-3 flex min-w-0 items-center justify-between gap-3 text-sm">
        <p className="min-w-0 truncate text-soft" title={email}>
          {name || email}
          {name && <span className="text-faint"> {email}</span>}
        </p>
        <button
          type="button"
          onClick={() => void disconnect()}
          className="flex h-11 shrink-0 items-center rounded-md text-soft transition-colors hover:text-ink md:h-7"
        >
          Bağlantıyı kes
        </button>
      </div>
      {error && <Notice message={error} className="mb-3" />}
      {/* Another account starts from the beginning. */}
      <Browser key={email} selection={selection} onDisconnected={onChanged} />
    </>
  );
}

interface Listing {
  /** Place and search this belongs to. */
  key: string;
  items: DriveItem[];
  nextPage: string | null;
}

function Browser({ selection, onDisconnected }: { selection: Selection; onDisconnected: () => void }) {
  const [section, setSection] = useState<DriveSection>('recent');
  const [path, setPath] = useState<DriveItem[]>([]);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState<string | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string; detail: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const folder = path.at(-1) ?? null;
  const key = search ? `search:${search}` : `${section}:${folder?.id ?? ''}`;

  useEffect(() => {
    const abort = new AbortController();
    const place = {
      section,
      folder: folder && !search ? { id: folder.id, resourceKey: folder.resourceKey } : null,
      search,
      page,
    };
    api.browseDrive(place, abort.signal).then(
      ({ items, nextPage }) => {
        setFailure(null);
        setListing((current) => ({
          key,
          items: page !== null && current?.key === key ? merge(current.items, items) : items,
          nextPage,
        }));
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        setFailure({ key, message: messageOf(error), detail: detailOf(error) });
        if (error instanceof ApiError && error.code === 'google_reconnect') onDisconnected();
      },
    );
    return () => abort.abort();
  }, [section, folder, search, page, key, attempt, onDisconnected]);

  const go = (next: { section?: DriveSection; path?: DriveItem[]; search?: string }) => {
    setSection(next.section ?? section);
    setPath(next.path ?? path);
    setSearch(next.search ?? '');
    if (next.search === undefined) setQuery('');
    setPage(null);
    setFailure(null);
  };

  const isCurrent = listing?.key === key;
  const isLoading = failure === null && (!isCurrent || (page !== null && listing.nextPage === page));
  return (
    <>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          go({ search: query.trim() });
        }}
        className="relative"
      >
        <Search size={16} strokeWidth={1.75} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" aria-hidden />
        <input
          type="search"
          value={query}
          aria-label="Drive’da ara"
          placeholder="Drive’da ara"
          enterKeyHint="search"
          onChange={(event) => {
            setQuery(event.target.value);
            // The browser's own clear button ends the search.
            if (event.target.value === '' && search) go({});
          }}
          className="h-11 w-full rounded-lg bg-raised pr-3 pl-9 text-base outline-offset-0 placeholder:text-faint md:h-9 md:text-sm"
        />
      </form>
      <div className="scrollbar-none -mx-5 mt-3 flex gap-1 overflow-x-auto px-5">
        {SECTIONS.map(({ value, label }) => {
          const isActive = !search && value === section;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={isActive}
              onClick={() => go({ section: value, path: [] })}
              className={cx(
                'h-10 shrink-0 rounded-lg px-3 text-sm transition-colors md:h-8',
                isActive ? 'bg-raised text-ink' : 'text-soft hover:text-ink',
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
      {path.length > 0 && !search && (
        <nav aria-label="Klasör yolu" className="mt-2 flex flex-wrap items-center gap-x-1 text-sm">
          <Crumb label={SECTIONS.find(({ value }) => value === section)!.label} onClick={() => go({ path: [] })} />
          {path.map((item, index) => (
            <span key={item.id} className="flex min-w-0 items-center gap-1">
              <ChevronRight size={14} strokeWidth={1.75} className="shrink-0 text-faint" aria-hidden />
              <Crumb
                label={item.name}
                isCurrent={index === path.length - 1}
                onClick={() => go({ path: path.slice(0, index + 1) })}
              />
            </span>
          ))}
        </nav>
      )}
      <div className="mt-2" aria-busy={isLoading}>
        {failure?.key === key && (
          <div className="grid justify-items-start gap-2 pt-2">
            <Notice message={failure.message} detail={failure.detail} className="w-full" />
            <Button
              onClick={() => {
                setFailure(null);
                setAttempt(attempt + 1);
              }}
            >
              Yeniden dene
            </Button>
          </div>
        )}
        {isCurrent && (
          <ItemList
            items={listing.items}
            selection={selection}
            onOpen={(item) => go({ path: search ? [item] : [...path, item] })}
          />
        )}
        {isCurrent && listing.items.length === 0 && listing.nextPage === null && (
          <p className="py-10 text-center text-sm text-faint">
            {search ? 'Bu aramayla eşleşen dosya yok' : 'Burada video, ses veya fotoğraf yok'}
          </p>
        )}
        {isLoading && (
          <p className="flex items-center justify-center gap-2 py-6 text-sm text-faint">
            <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin" aria-hidden />
            Dosyalar listeleniyor
          </p>
        )}
        {isCurrent && !isLoading && !failure && listing.nextPage !== null && (
          <Button className="mt-3 h-11 w-full md:h-9" onClick={() => setPage(listing.nextPage)}>
            Daha fazla göster
          </Button>
        )}
      </div>
    </>
  );
}

/** Drive can repeat an entry on the next page when files change meanwhile. */
function merge(current: DriveItem[], more: DriveItem[]): DriveItem[] {
  const known = new Set(current.map(({ id }) => id));
  return [...current, ...more.filter(({ id }) => !known.has(id))];
}

function Crumb({ label, isCurrent, onClick }: { label: string; isCurrent?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={isCurrent ? 'page' : undefined}
      className={cx('flex h-10 max-w-48 items-center rounded-md md:h-7', isCurrent ? 'text-ink' : 'text-soft hover:text-ink')}
    >
      <span className="truncate">{label}</span>
    </button>
  );
}
